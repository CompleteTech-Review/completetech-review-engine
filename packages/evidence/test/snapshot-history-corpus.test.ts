import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  reviewDbtSnapshotDeletionCoverage,
  type DbtSnapshotDeletionCoverageInput,
  type DbtSnapshotDeletionStatus,
} from '../src/dbt-snapshot-deletion-coverage.js';

type Label = { unique_id: string; status: DbtSnapshotDeletionStatus };
type CorpusCase = DbtSnapshotDeletionCoverageInput & {
  id: string;
  description: string;
  labels: Label[];
  expectedSources?: { file: string; line: number }[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/snapshot-history-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const key = ({ unique_id, status }: Label): string => JSON.stringify([unique_id, status]);
function oneToOneMatch(expected: readonly Label[], observed: readonly Label[]): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const label of expected) remaining.set(key(label), (remaining.get(key(label)) ?? 0) + 1);
  for (const label of observed) {
    const labelKey = key(label);
    const count = remaining.get(labelKey) ?? 0;
    if (!count) return false;
    if (count === 1) remaining.delete(labelKey);
    else remaining.set(labelKey, count - 1);
  }
  return remaining.size === 0;
}

const expectedIds = [
  'missing-deletion-path',
  'current-only-cleanup',
  'full-history-coverage',
  'conflicting-path-records',
  'equivalent-observations-distinct-coordinates',
  'same-short-name-qualified-packages',
  'no-current-coverage',
  'history-not-established',
  'incomplete-evidence',
];
const definiteGapStatuses = new Set<DbtSnapshotDeletionStatus>([
  'missing-path',
  'current-only',
  'no-current-coverage',
]);
const unavailableStatuses = new Set<DbtSnapshotDeletionStatus>([
  'unknown-history',
  'unknown-evidence',
]);

describe('dbt snapshot deletion history corpus v1', () => {
  it('replays every versioned case and matches each exact labeled result once', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    for (const example of corpus.cases) {
      const result = reviewDbtSnapshotDeletionCoverage(example);
      const observed = result.assessments.map(({ unique_id, status }) => ({ unique_id, status }));
      expect(oneToOneMatch(example.labels, observed), example.id).toBe(true);
      expect(result.assessments).toHaveLength(example.requirements.length);
      if (example.expectedSources) {
        expect(result.assessments[0]?.sources).toEqual(example.expectedSources);
      }
    }
  });

  it('measures exact labels one to one, separates gaps, conflicts and unavailable evidence, and rejects a wrong label', () => {
    const measured = corpus.cases.filter(
      ({ labels }) => !labels.some(({ status }) => unavailableStatuses.has(status)),
    );
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    const categories = { definiteGaps: 0, conflicts: 0, unavailable: 0 };
    for (const example of corpus.cases) {
      const result = reviewDbtSnapshotDeletionCoverage(example);
      for (const assessment of result.assessments) {
        if (definiteGapStatuses.has(assessment.status)) categories.definiteGaps++;
        if (assessment.status === 'conflicting-records') categories.conflicts++;
        if (unavailableStatuses.has(assessment.status)) categories.unavailable++;
      }
    }
    for (const example of measured) {
      const observed = reviewDbtSnapshotDeletionCoverage(example).assessments.map(
        ({ unique_id, status }) => ({ unique_id, status }),
      );
      const remaining = new Map<string, number>();
      for (const label of example.labels)
        remaining.set(key(label), (remaining.get(key(label)) ?? 0) + 1);
      for (const label of observed) {
        const labelKey = key(label);
        const count = remaining.get(labelKey) ?? 0;
        if (count) {
          truePositives++;
          if (count === 1) remaining.delete(labelKey);
          else remaining.set(labelKey, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
    }
    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      categories,
    }).toEqual({
      precision: 1,
      recall: 1,
      categories: { definiteGaps: 4, conflicts: 1, unavailable: 2 },
    });
    expect(
      oneToOneMatch(
        [{ unique_id: 'snapshot.analytics.daily', status: 'current-only' }],
        [{ unique_id: 'snapshot.analytics.daily', status: 'missing-path' }],
      ),
    ).toBe(false);
  });

  it('keeps result and source ordering stable when requirements and observations are reversed', () => {
    const example = corpus.cases.find(({ id }) => id === 'same-short-name-qualified-packages')!;
    const forward = reviewDbtSnapshotDeletionCoverage(example);
    const reversed = reviewDbtSnapshotDeletionCoverage({
      ...example,
      requirements: [...example.requirements].reverse(),
      observations: [...example.observations].reverse(),
    });
    expect(reversed).toEqual(forward);
    const repeated = corpus.cases.find(
      ({ id }) => id === 'equivalent-observations-distinct-coordinates',
    )!;
    const assessment = reviewDbtSnapshotDeletionCoverage(repeated).assessments[0]!;
    expect(assessment.sources).toEqual(repeated.expectedSources);
  });
});
