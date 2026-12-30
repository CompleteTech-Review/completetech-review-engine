import { describe, expect, it } from 'vitest';
import { evaluateCostWiseProfilerComparison } from '../src/costwise-profiler-comparison.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const base = {
  id: 'confirmed',
  workload: 'checkout',
  scenario: 'warm',
  metric: 'elapsed-time',
  units: 'ms',
  baselineRevision: 'b'.repeat(40),
  currentRevision: scope.headSha,
  baselineValue: 100,
  currentValue: 125,
  baselineWorkloadSize: 20,
  currentWorkloadSize: 20,
  sampleIds: ['baseline opaque / 1', 'current opaque / 1'],
  tier: 2 as const,
  source: 'runtime' as const,
};
type AssociationComparison = Omit<typeof base, 'baselineRevision' | 'baselineValue'> & {
  baselineRevision: string | null;
  baselineValue: number | null;
};
const association = (
  findingId: string,
  comparisonId: string,
  comparison: AssociationComparison = base,
) => ({
  reviewId: 'review-1',
  findingId,
  comparisonId,
  workload: comparison.workload,
  scenario: comparison.scenario,
  metric: comparison.metric,
  units: comparison.units,
  baselineRevision: comparison.baselineRevision ?? 'c'.repeat(40),
  currentRevision: comparison.currentRevision,
  verified: true,
  outcome: 'confirmed' as const,
});
const input = {
  scope,
  review: {
    id: 'review-1',
    repositoryId: scope.repositoryId,
    headSha: scope.headSha,
    trusted: true,
    complete: true,
  },
  findings: [
    { id: 'finding-confirmed', evidenceLevel: 'test_reproduced' as const },
    { id: 'finding-baseline', evidenceLevel: 'static_tool' as const },
    { id: 'finding-unrelated', evidenceLevel: 'model_inferred' as const },
  ],
  comparisons: [
    base,
    {
      ...base,
      id: 'missing-baseline',
      baselineRevision: null,
      baselineValue: null,
      sampleIds: ['missing baseline sample', 'missing current sample'],
    },
    {
      ...base,
      id: 'unequal-size',
      baselineWorkloadSize: 10,
      sampleIds: ['unequal base', 'unequal current'],
    },
  ],
  associations: [
    association('finding-confirmed', base.id),
    association('finding-baseline', 'missing-baseline', {
      ...base,
      id: 'missing-baseline',
      baselineRevision: null,
      baselineValue: null,
      sampleIds: ['missing baseline sample', 'missing current sample'],
    }),
    association('some-other-finding', 'unequal-size', {
      ...base,
      id: 'unequal-size',
      baselineWorkloadSize: 10,
      sampleIds: ['unequal base', 'unequal current'],
    }),
  ],
};

describe('CostWise profiler coverage status', () => {
  it('retains per-finding comparison inventory status alongside a confirmed finding', () => {
    const result = evaluateCostWiseProfilerComparison(input);
    expect(result.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'runtime_verified',
      'static_tool',
      'model_inferred',
    ]);
    expect(result.findings[0]?.card).toContain('Matching CI evidence');
    expect(result.findings[1]?.card).toContain('baseline is absent');
    expect(result.findings[2]?.card).toContain('no verified comparison');
    expect(result.summary).toContain('baseline is absent');
    expect(result.summary).toContain('no verified comparison');
  });

  it('distinguishes absent input, unequal sizes, no verified match, and incomplete review', () => {
    const absent = evaluateCostWiseProfilerComparison({
      ...input,
      comparisons: [],
      associations: [],
    });
    expect(absent.findings[0]?.card).toContain('No CI evidence');
    expect(absent.summary).toContain('No CI evidence');

    const unequal = evaluateCostWiseProfilerComparison({
      ...input,
      findings: [input.findings[0]],
      comparisons: [{ ...base, id: 'unequal', currentWorkloadSize: 21 }],
      associations: [
        association(input.findings[0]!.id, 'unequal', {
          ...base,
          id: 'unequal',
          currentWorkloadSize: 21,
        }),
      ],
    });
    expect(unequal.findings[0]?.card).toContain('workload sizes differ');
    expect(unequal.summary).toContain('workload sizes differ');

    const unverified = evaluateCostWiseProfilerComparison({
      ...input,
      findings: [input.findings[0]],
      associations: [{ ...association(input.findings[0]!.id, base.id), verified: false }],
      comparisons: [base],
    });
    expect(unverified.findings[0]?.card).toContain('no verified comparison');
    expect(unverified.summary).toContain('no verified comparison');

    const incomplete = evaluateCostWiseProfilerComparison({
      ...input,
      review: { ...input.review, complete: false },
    });
    expect(incomplete.findings[1]?.card).toContain('incomplete');
    expect(incomplete.summary).toContain('incomplete');
  });
});
