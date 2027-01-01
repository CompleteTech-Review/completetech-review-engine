import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartialIndexPredicates,
  type MigrationPartialIndexPredicateDiagnostic as Diagnostic,
  type MigrationPartialIndexPredicateInput,
  type PartialIndexInventory,
} from '../src/migration-partial-index-predicate.js';

interface Comparison {
  id: string;
  base: string;
  head: string;
  sources: MigrationPartialIndexPredicateInput['sources'];
  labels: {
    outcome: 'regression' | 'clean' | 'uncertain';
    diagnostics: Diagnostic[];
  };
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/partial-index-filter-changes-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; revisions: Record<string, PartialIndexInventory>; cases: Comparison[] };

function replay({ base, head, sources }: Comparison) {
  return compareMigrationPartialIndexPredicates({
    before: corpus.revisions[base]!,
    after: corpus.revisions[head]!,
    sources,
  });
}

function score(expected: readonly Diagnostic[], observed: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of observed) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: observed.length - truePositives, misses: remaining.length };
}

describe('DataGuard partial index filter changes corpus v1', () => {
  it('pins the revision sequence, the direct comparison and the controls', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, base, head, labels }) => [
        id,
        base,
        head,
        labels.outcome,
        labels.diagnostics.map(({ code }) => code),
      ]),
    ).toStrictEqual([
      ['add', 'r0', 'r1', 'regression', ['index-filter-added']],
      ['replace', 'r1', 'r2', 'regression', ['index-filter-replaced']],
      ['remove', 'r2', 'r3', 'regression', ['index-filter-removed']],
      ['round-trip', 'r0', 'r3', 'clean', []],
      ['equivalent', 'r1', 'r1-reordered', 'clean', []],
      ['unknown', 'r1', 'unknown', 'uncertain', ['partial-index-inconclusive']],
      ['incomplete', 'r0', 'partial', 'uncertain', ['partial-index-inventory-incomplete']],
    ]);

    const sibling = {
      schema: 'sales',
      table: 'orders',
      name: 'orders_by_customer',
      unique: false,
      predicate: { kind: 'filtered', predicateId: 'open' },
    };
    const sameName = {
      schema: 'archive',
      table: 'orders',
      name: 'orders_reference',
      unique: false,
      predicate: { kind: 'filtered', predicateId: 'fulfilled' },
    };
    for (const revision of ['r0', 'r1', 'r2', 'r3', 'r1-reordered']) {
      const { indexes } = corpus.revisions[revision]!;
      expect(indexes, revision).toContainEqual(sibling);
      expect(indexes, revision).toContainEqual(sameName);
    }
    expect(corpus.revisions.r3).toStrictEqual(corpus.revisions.r0);
    expect(corpus.revisions['r1-reordered']!.indexes).toStrictEqual(
      corpus.revisions.r1!.indexes.toReversed(),
    );
  });

  it.each(corpus.cases)('checks the exact evidence for $id', (item) => {
    expect(replay(item)).toStrictEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: item.labels.diagnostics,
    });
  });

  it('scores transitions within each comparison and separates uncertain evidence', () => {
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    const uncertain: string[] = [];
    for (const item of corpus.cases) {
      if (item.labels.outcome === 'uncertain') {
        uncertain.push(item.id);
        continue;
      }
      const counts = score(item.labels.diagnostics, replay(item).diagnostics);
      truePositives += counts.truePositives;
      extras += counts.extras;
      misses += counts.misses;
    }
    const metrics = {
      comparisons: corpus.cases.length - uncertain.length,
      truePositives,
      extras,
      misses,
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
      uncertain,
    };
    console.info('Partial index filter changes, local corpus v1', metrics);
    expect(metrics).toStrictEqual({
      comparisons: 5,
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      uncertain: ['unknown', 'incomplete'],
    });
  });

  it('counts a replacement attributed to the same-named archive index as a miss and an extra', () => {
    const item = corpus.cases.find(({ id }) => id === 'replace')!;
    const observed = replay(item).diagnostics;
    const wrong = item.labels.diagnostics.map((label) => ({ ...label, schema: 'archive' }));
    expect(score(wrong, observed)).toStrictEqual({ truePositives: 0, extras: 1, misses: 1 });
    expect(score(item.labels.diagnostics, [...observed, ...observed])).toStrictEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
  });
});
