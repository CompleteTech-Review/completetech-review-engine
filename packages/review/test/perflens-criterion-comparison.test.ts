import { describe, expect, it } from 'vitest';
import { assessPerfLensCriterionComparison } from '../src/perflens-criterion-comparison.js';

const scope = { tenantId: 'tenant-a', installationId: 4, repositoryId: 9, headSha: 'a'.repeat(40) };
const baselineRevision = 'b'.repeat(40);
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const base = {
  group: 'decode',
  function: 'parse',
  inputIdentity: 'payload-small',
  statistic: 'median',
  unit: 'ns',
};
const observations = [
  { ...base, revision: baselineRevision, estimate: 100, attempt: 'completed' as const },
  { ...base, revision: scope.headSha, estimate: 140, attempt: 'completed' as const },
];
const binding = {
  ...scope,
  reviewId: 'review-a',
  findingId: finding.id,
  baselineRevision,
  ...base,
  outcome: 'regression' as const,
  evidenceRef: 'criterion-result-1',
};
const input = {
  scope,
  finding,
  reviewId: 'review-a',
  complete: true,
  observations,
  binding,
};

describe('PerfLens Criterion comparison', () => {
  it('admits a caller-verified pair only when independently bound to this finding', () => {
    const result = assessPerfLensCriterionComparison(input);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['criterion-result-1']);
    expect(result.card).toContain('Caller-verified regression');
    expect(result.summary).toBe(result.card);
    expect(
      assessPerfLensCriterionComparison({
        ...input,
        binding: { ...binding, findingId: 'another-finding' },
      }).evidenceRefs,
    ).toEqual([]);
  });

  it('matches repeated function names by input identity and the full Criterion key', () => {
    const otherInput = { ...base, inputIdentity: 'payload-large' };
    const result = assessPerfLensCriterionComparison({
      ...input,
      observations: [
        ...observations,
        { ...otherInput, revision: baselineRevision, estimate: 100, attempt: 'completed' },
        { ...otherInput, revision: scope.headSha, estimate: 200, attempt: 'completed' },
      ],
      binding: { ...binding, inputIdentity: 'payload-large' },
    });
    expect(result.evidenceRefs).toEqual(['criterion-result-1']);
  });

  it('rejects mismatched statistics and units as noncomparable', () => {
    for (const changed of [{ statistic: 'mean' }, { unit: 's' }]) {
      const result = assessPerfLensCriterionComparison({
        ...input,
        observations: [observations[0], { ...observations[1], ...changed }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toContain('noncomparable');
    }
  });

  it('does not derive a regression from estimates, and distinguishes noise and no regression', () => {
    for (const outcome of ['noise', 'no-regression'] as const) {
      const result = assessPerfLensCriterionComparison({
        ...input,
        binding: { ...binding, outcome },
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card.toLowerCase()).toContain(outcome === 'noise' ? 'noise' : 'no regression');
    }
  });

  it('rejects failed attempts and missing pairs without evidence', () => {
    const failed = assessPerfLensCriterionComparison({
      ...input,
      observations: [observations[0], { ...observations[1], attempt: 'failed' }],
    });
    expect(failed.evidenceRefs).toEqual([]);
    expect(failed.card).toContain('no regression was verified');
    const missing = assessPerfLensCriterionComparison({
      ...input,
      observations: [observations[0]],
    });
    expect(missing.evidenceRefs).toEqual([]);
  });

  it('rejects nonfinite estimates and stale heads or wrong repository bindings', () => {
    expect(() =>
      assessPerfLensCriterionComparison({
        ...input,
        observations: [{ ...observations[0], estimate: Number.NaN }, observations[1]],
      }),
    ).toThrow();
    expect(() =>
      assessPerfLensCriterionComparison({
        ...input,
        observations: [{ ...observations[0], revision: 'c'.repeat(40) }, observations[1]],
      }),
    ).toThrow(/revision mismatch/);
    expect(() =>
      assessPerfLensCriterionComparison({
        ...input,
        binding: { ...binding, repositoryId: 10 },
      }),
    ).toThrow(/binding scope mismatch/);
    expect(() =>
      assessPerfLensCriterionComparison({
        ...input,
        binding: { ...binding, headSha: 'c'.repeat(40) },
      }),
    ).toThrow(/binding scope mismatch/);
    expect(() =>
      assessPerfLensCriterionComparison({
        ...input,
        finding: { ...finding, headSha: 'c'.repeat(40) },
      }),
    ).toThrow(/head mismatch/);
  });

  it('states when the snapshot contains no evidence in both card and summary', () => {
    const result = assessPerfLensCriterionComparison({
      ...input,
      observations: [],
      binding: undefined,
    });
    expect(result.card).toBe('No CI evidence is available for this review.');
    expect(result.summary).toBe(result.card);
    const incomplete = assessPerfLensCriterionComparison({
      ...input,
      complete: false,
      observations: [],
      binding: undefined,
    });
    expect(incomplete.summary).toContain('availability is unknown');
  });
});
