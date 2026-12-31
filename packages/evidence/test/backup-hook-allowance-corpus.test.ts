import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  reviewVeleroBackupHookBudget,
  VELERO_BACKUP_HOOK_BUDGET_VERSION,
  type VeleroBackupHookBudgetInput,
  type VeleroHookBudgetAssessment,
} from '../src/velero-backup-hook-budget.js';

type CorpusCase = {
  id: string;
  category: 'scored' | 'unavailable';
  input: VeleroBackupHookBudgetInput;
  expected: VeleroHookBudgetAssessment[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/backup-hook-allowance-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const scoredIds = [
  'combined-pre-post-overrun',
  'exact-allowance',
  'same-name-across-namespaces-and-revisions',
  'unrelated-and-parallel-hooks',
];
const unavailableIds = ['missing-duration', 'unknown-selection', 'both-uncertainties'];

// Match within a case so even identical assessments cannot cross case boundaries.
function score(
  expected: readonly VeleroHookBudgetAssessment[],
  actual: readonly VeleroHookBudgetAssessment[],
) {
  const remaining = [...expected];
  for (const assessment of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, assessment));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('RecoveryGuard backup hook allowance corpus v1', () => {
  it('requires every case exactly once in its declared category', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...scoredIds, ...unavailableIds].sort());
    for (const item of corpus.cases) {
      const unavailable = unavailableIds.includes(item.id);
      expect(item.category, item.id).toBe(unavailable ? 'unavailable' : 'scored');
      expect(item.expected.length, item.id).toBeGreaterThan(0);
      expect(item.expected, item.id).toHaveLength(item.input.targets.length);
      for (const label of item.expected) {
        expect(label.status === 'unknown', item.id).toBe(unavailable);
      }
    }
  });

  it('matches full assessments one to one and measures only conclusive cases', () => {
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unavailable = 0;
    for (const { id, category, input, expected } of corpus.cases) {
      const snapshot = structuredClone(input);
      const report = reviewVeleroBackupHookBudget(input);
      expect(input, id).toStrictEqual(snapshot);
      expect(report.checkerVersion, id).toBe(VELERO_BACKUP_HOOK_BUDGET_VERSION);
      expect(report.evidenceLevel, id).toBe('model_inferred');
      const result = score(expected, report.assessments);
      expect(result, id).toMatchObject({ extras: 0, misses: 0 });
      if (category === 'unavailable') {
        unavailable += result.truePositives;
        continue;
      }
      truePositives += result.truePositives;
      extras += result.extras;
      misses += result.misses;
    }

    expect(unavailable).toBe(3);
    expect({
      truePositives,
      extras,
      misses,
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
    }).toEqual({ truePositives: 6, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it.each(corpus.cases)('keeps assessments stable when reordering $id', ({ input }) => {
    const baseline = reviewVeleroBackupHookBudget(input);
    const reordered = reviewVeleroBackupHookBudget({
      targets: [...input.targets].reverse(),
      hooks: [...input.hooks].reverse(),
    });
    expect(reordered.assessments).toStrictEqual(baseline.assessments);
  });

  it('counts a wrong attribution as a miss and an extra and never reuses a label', () => {
    const item = corpus.cases.find(({ id }) => id === 'combined-pre-post-overrun')!;
    const actual = reviewVeleroBackupHookBudget(item.input).assessments;
    const label = item.expected[0]!;
    for (const changed of [
      { ...label, revision: 'other-revision' },
      { ...label, evidence: { ...label.evidence, attribution: 'Unrelated declarations' } },
      {
        ...label,
        contributingHooks: label.contributingHooks.map((hook, index) =>
          index === 0 ? { ...hook, hookId: 'unrelated-hook' } : hook,
        ),
      },
    ]) {
      expect(score([changed], actual)).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
    expect(score(item.expected, [...actual, ...actual])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
