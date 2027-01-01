import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareDbtSnapshotKeyClassification } from '../src/dbt-snapshot-key-classification.js';

type Exposure = {
  snapshotId: string;
  sourceModelId: string;
  sourceColumnName: string;
  classificationIds: readonly string[];
  causes: readonly ('key_changed' | 'classification_changed')[];
  evidenceLevel: 'model_inferred';
};
type CorpusCase = {
  id: string;
  base: Parameters<typeof compareDbtSnapshotKeyClassification>[0]['base'];
  head: Parameters<typeof compareDbtSnapshotKeyClassification>[0]['head'];
  expected: Exposure[];
  unavailable?: { unresolvedLineageComponents: number; reason: string };
};
const corpus = JSON.parse(
  readFileSync(
    resolve(
      import.meta.dirname,
      '../../../fixtures/evaluation/snapshot-key-exposure-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const identity = (caseId: string, exposure: Exposure) => JSON.stringify([caseId, exposure]);

function score(
  actual: readonly { caseId: string; exposure: Exposure }[],
  expected: readonly { caseId: string; exposure: Exposure }[],
) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = identity(item.caseId, item.exposure);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const key = identity(item.caseId, item.exposure);
    const count = remaining.get(key) ?? 0;
    if (count === 0) falsePositives++;
    else {
      truePositives++;
      remaining.set(key, count - 1);
    }
  }
  return {
    truePositives,
    falsePositives,
    misses: [...remaining.values()].reduce((sum, count) => sum + count, 0),
  };
}

describe('dbt snapshot key exposure corpus', () => {
  it('replays independently labeled retained snapshot and source-column identities', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'reordered-key-is-clean',
      'partial-composite-key-addition',
      'new-classification-on-existing-component',
      'same-column-name-distinct-package-identities',
      'shared-source-distinct-retained-snapshots',
      'removed-key-component',
      'unresolved-expression-lineage',
    ]);

    const actual: { caseId: string; exposure: Exposure }[] = [];
    const expected: { caseId: string; exposure: Exposure }[] = [];
    const unavailable: { caseId: string; detail: NonNullable<CorpusCase['unavailable']> }[] = [];
    for (const item of corpus.cases) {
      const result = compareDbtSnapshotKeyClassification({ base: item.base, head: item.head });
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (item.unavailable) {
        expect(item.unavailable.unresolvedLineageComponents).toBeGreaterThan(0);
        expect(item.unavailable.reason).toMatch(/no clean comparison claim/);
        expect(result.exposures, item.id).toEqual([]);
        unavailable.push({ caseId: item.id, detail: item.unavailable });
        continue;
      }
      expect(result.uncomparable, item.id).toEqual([]);
      actual.push(...result.exposures.map((exposure) => ({ caseId: item.id, exposure })));
      expected.push(...item.expected.map((exposure) => ({ caseId: item.id, exposure })));
      expect(
        score(
          result.exposures.map((exposure) => ({ caseId: item.id, exposure })),
          item.expected.map((exposure) => ({ caseId: item.id, exposure })),
        ),
        item.id,
      ).toEqual({ truePositives: item.expected.length, falsePositives: 0, misses: 0 });
    }

    expect(unavailable.map(({ caseId }) => caseId)).toEqual(['unresolved-expression-lineage']);
    expect(score(actual, expected)).toEqual({ truePositives: 5, falsePositives: 0, misses: 0 });
  });

  it('counts a corrupted full-identity label as one extra and one miss', () => {
    const expected = corpus.cases.flatMap(
      ({ id, expected: labels, unavailable: unavailableCase }) =>
        unavailableCase ? [] : labels.map((exposure) => ({ caseId: id, exposure })),
    );
    const changed = expected.map((item, index) =>
      index === 0
        ? { ...item, exposure: { ...item.exposure, sourceColumnName: 'wrong_column' } }
        : item,
    );
    expect(score(changed, expected)).toEqual({ truePositives: 4, falsePositives: 1, misses: 1 });
  });
});
