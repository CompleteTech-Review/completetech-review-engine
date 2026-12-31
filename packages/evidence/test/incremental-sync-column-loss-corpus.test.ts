import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDbtIncrementalSchemaSync,
  type DbtDestinationColumnInventory,
  type DbtIncrementalSchemaManifest,
  type DbtIncrementalSchemaSyncFinding,
} from '../src/dbt-incremental-schema-sync.js';

type Transition = {
  id: string;
  before: string;
  after: string;
  inventory: string;
  label: 'regression' | 'clean' | 'uncertain';
  expected: ReturnType<typeof compareDbtIncrementalSchemaSync>;
};

const path = new URL(
  '../../../fixtures/evaluation/incremental-sync-column-loss-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  revisions: Record<string, DbtIncrementalSchemaManifest>;
  inventories: Record<string, DbtDestinationColumnInventory>;
  cases: Transition[];
};

function replay(item: Transition) {
  return compareDbtIncrementalSchemaSync({
    before: corpus.revisions[item.before]!,
    after: corpus.revisions[item.after]!,
    destinations: corpus.inventories[item.inventory]!,
  });
}

// Match within one transition. A duplicate cannot consume the same label twice.
function score(
  expected: readonly DbtIncrementalSchemaSyncFinding[],
  actual: readonly DbtIncrementalSchemaSyncFinding[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('dbt incremental sync column loss corpus v1', () => {
  it('pins the history, comparison controls and inventory for each label', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, before, after, inventory, label }) => [
        id,
        before,
        after,
        inventory,
        label,
      ]),
    ).toEqual([
      ['switch-and-drop', 'r1', 'r2', 'retained', 'regression'],
      ['restore', 'r2', 'r3', 'retained', 'clean'],
      ['net-change', 'r1', 'r3', 'retained', 'clean'],
      ['already-sync', 'sync-base', 'r2', 'retained', 'regression'],
      ['append-only', 'r1', 'append-drop', 'retained', 'clean'],
      ['absent-from-both', 'append-drop', 'r2', 'retained', 'clean'],
      ['other-target-only', 'r1', 'r2', 'other-only', 'clean'],
      ['partial-inventory', 'r1', 'r2', 'partial', 'uncertain'],
      ['ambiguous-column', 'r1', 'r2', 'ambiguous', 'uncertain'],
    ]);

    const retail = 'model.retail.orders';
    const wholesale = 'model.wholesale.orders';
    const sibling = [wholesale, 'sync_all_columns', ['id', 'email']];
    const projection = (id: string) =>
      corpus.revisions[id]!.models.map(({ uniqueId, onSchemaChange, outputColumns }) => [
        uniqueId,
        onSchemaChange,
        outputColumns,
      ]);
    expect(projection('r1')).toEqual([[retail, 'append_new_columns', ['id', 'email']], sibling]);
    expect(projection('r2')).toEqual([[retail, 'sync_all_columns', ['id']], sibling]);
    expect(projection('r3')).toEqual([[retail, 'sync_all_columns', ['id', 'email']], sibling]);
    expect(projection('sync-base')).toEqual(projection('r3'));
    expect(projection('append-drop')).toEqual([[retail, 'append_new_columns', ['id']], sibling]);

    const otherTarget = { uniqueId: wholesale, columns: ['id', 'email'] };
    expect(corpus.inventories.retained?.models).toEqual([
      { uniqueId: retail, columns: ['id', 'Email', 'legacy_code'] },
      otherTarget,
    ]);
    expect(corpus.inventories['other-only']?.models).toEqual([
      { uniqueId: retail, columns: ['id', 'legacy_code'] },
      otherTarget,
    ]);
  });

  it('checks exact evidence for every transition and scores only conclusive cases', () => {
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let scored = 0;
    let uncertain = 0;
    for (const item of corpus.cases) {
      const actual = replay(item);
      expect(actual, item.id).toStrictEqual(item.expected);
      expect(actual.evidenceLevel, item.id).toBe('model_inferred');
      if (item.label === 'uncertain') {
        expect(actual.uncomparable.length, item.id).toBeGreaterThan(0);
        uncertain++;
        continue;
      }

      expect(actual.destinationInventoryComplete, item.id).toBe(true);
      expect(actual.uncomparable, item.id).toEqual([]);
      expect(item.expected.findings, item.id).toHaveLength(item.label === 'regression' ? 1 : 0);
      const counts = score(item.expected.findings, actual.findings);
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
      scored++;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    const report = { scored, uncertain, ...totals, precision, recall };
    console.info('Local incremental sync finding scores', report);
    expect(report).toEqual({
      scored: 7,
      uncertain: 2,
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a wrong model or prior mode as one miss and one extra', () => {
    const item = corpus.cases.find(({ id }) => id === 'switch-and-drop')!;
    const wrongModel = item.expected.findings.map((finding) => ({
      ...finding,
      modelId: 'model.wholesale.orders',
    }));
    const alreadySync = corpus.cases.find(({ id }) => id === 'already-sync')!;
    const actual = replay(item).findings;
    expect(score(alreadySync.expected.findings, actual)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
    });
    expect(score(wrongModel, actual)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });

  it('counts duplicate findings as extras', () => {
    const item = corpus.cases.find(({ id }) => id === 'switch-and-drop')!;
    const actual = replay(item).findings;
    expect(score(item.expected.findings, [...actual, ...actual])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
  });
});
