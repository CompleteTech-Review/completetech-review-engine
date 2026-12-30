import { describe, expect, it } from 'vitest';
import { evaluateCostWiseProfilerComparison } from '../src/costwise-profiler-comparison.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const comparison = {
  id: 'comparison-1',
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
  sampleIds: ['baseline-1', 'current-1'],
  tier: 2 as const,
  source: 'runtime' as const,
};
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
    { id: 'finding-1', evidenceLevel: 'static_tool' as const },
    { id: 'finding-2', evidenceLevel: 'static_tool' as const },
  ],
  comparisons: [comparison],
  associations: [
    {
      reviewId: 'review-1',
      findingId: 'finding-1',
      comparisonId: comparison.id,
      workload: comparison.workload,
      scenario: comparison.scenario,
      metric: comparison.metric,
      units: comparison.units,
      baselineRevision: comparison.baselineRevision,
      currentRevision: comparison.currentRevision,
      verified: true,
      outcome: 'confirmed' as const,
    },
  ],
};

describe('CostWise profiler comparison adapter', () => {
  it('converts a verified same-workload comparison into a runtime observation and promotes only its finding', () => {
    const result = evaluateCostWiseProfilerComparison(input);
    expect(result.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'runtime_verified',
      'static_tool',
    ]);
  });

  it('accepts maximum-length comparison and finding IDs without collisions', () => {
    const comparisonId = 'c'.repeat(200);
    const findingId = 'f'.repeat(200);
    const result = evaluateCostWiseProfilerComparison({
      ...input,
      findings: [{ id: findingId, evidenceLevel: 'static_tool' }],
      comparisons: [{ ...comparison, id: comparisonId }],
      associations: [{ ...input.associations[0]!, comparisonId, findingId }],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('runtime_verified');
  });

  it('does not confuse elapsed time with CPU time', () => {
    const result = evaluateCostWiseProfilerComparison({
      ...input,
      associations: [{ ...input.associations[0]!, metric: 'cpu-time' }],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('keeps changed workload sizes and mismatched scenario out of evidence', () => {
    for (const changed of [
      { ...comparison, currentWorkloadSize: 21 },
      { ...comparison, scenario: 'cold' },
    ]) {
      const result = evaluateCostWiseProfilerComparison({ ...input, comparisons: [changed] });
      expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    }
  });

  it('rejects duplicate sample identities', () => {
    expect(() =>
      evaluateCostWiseProfilerComparison({
        ...input,
        comparisons: [{ ...comparison, sampleIds: ['same', 'same'] }],
      }),
    ).toThrow(/Duplicate sample/u);
  });

  it('keeps missing baselines and incomplete reviews out of complete evaluation', () => {
    const missing = evaluateCostWiseProfilerComparison({
      ...input,
      comparisons: [{ ...comparison, baselineRevision: null }],
    });
    expect(missing.findings[0]?.evidenceLevel).toBe('static_tool');
    const partial = evaluateCostWiseProfilerComparison({
      ...input,
      review: { ...input.review, complete: false },
    });
    expect(partial.summary).toMatch(/incomplete/u);
  });

  it('requires explicit verification and preserves source tier without treating sample count as confirmation', () => {
    for (const association of [
      { ...input.associations[0]!, verified: false },
      { ...input.associations[0]!, outcome: 'inconclusive' as const },
    ]) {
      const result = evaluateCostWiseProfilerComparison({ ...input, associations: [association] });
      expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    }
    expect(
      evaluateCostWiseProfilerComparison({
        ...input,
        comparisons: [{ ...comparison, sampleIds: ['a', 'b', 'c', 'd', 'e'] }],
        associations: [],
      }).findings[0]?.evidenceLevel,
    ).toBe('static_tool');
    expect(evaluateCostWiseProfilerComparison(input).findings[0]?.evidenceLevel).toBe(
      'runtime_verified',
    );
  });

  it('rejects stale heads and wrong repositories', () => {
    for (const bad of [
      { ...input, scope: { ...scope, headSha: 'c'.repeat(40) } },
      { ...input, scope: { ...scope, repositoryId: 3 } },
    ])
      expect(() => evaluateCostWiseProfilerComparison(bad)).toThrow();
  });

  it('keeps empty evidence messaging on the card and summary', () => {
    const result = evaluateCostWiseProfilerComparison({
      ...input,
      comparisons: [],
      associations: [],
    });
    expect(result.findings[0]?.card).toContain('No CI evidence');
    expect(result.summary).toContain('No CI evidence');
  });
});
