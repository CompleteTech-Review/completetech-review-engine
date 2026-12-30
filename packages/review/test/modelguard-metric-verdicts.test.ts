import { describe, expect, it } from 'vitest';
import { assessModelGuardDeepEvalMetrics } from '../src/modelguard-metric-verdicts.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const baseResult = {
  caseId: 'case-1',
  evaluatorRevision: 'eval-rev-1',
  metricId: 'answer-relevance',
  direction: 'higher_is_better' as const,
  threshold: 0.8,
  score: 0.7,
  status: 'completed' as const,
};
const baseBinding = {
  ...scope,
  caseId: baseResult.caseId,
  evaluatorRevision: baseResult.evaluatorRevision,
  metricId: baseResult.metricId,
  direction: baseResult.direction,
  threshold: baseResult.threshold,
  findingId: finding.id,
  source: 'test' as const,
  evidenceRef: 'opaque-run-ref-1',
};
const input = () => ({
  scope,
  finding,
  complete: true,
  results: [baseResult],
  associations: [baseBinding],
});

describe('DeepEval metric verdict adapter', () => {
  it('binds a failing metric to a finding and passes only opaque normalized evidence', () => {
    const result = assessModelGuardDeepEvalMetrics(input());
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['opaque-run-ref-1'],
    });
    expect(result.card).toBe(result.summary);
  });

  it('applies both threshold directions and treats equality as passing', () => {
    const cases = [
      ['higher_is_better', 0.79, 'test_reproduced'],
      ['higher_is_better', 0.8, 'model_inferred'],
      ['higher_is_better', 0.81, 'model_inferred'],
      ['lower_is_better', 0.81, 'test_reproduced'],
      ['lower_is_better', 0.8, 'model_inferred'],
      ['lower_is_better', 0.79, 'model_inferred'],
    ] as const;
    for (const [direction, score, expected] of cases) {
      const threshold = 0.8;
      const result = assessModelGuardDeepEvalMetrics({
        ...input(),
        results: [{ ...baseResult, direction, threshold, score }],
        associations: [{ ...baseBinding, direction, threshold }],
      });
      expect(result.evidenceLevel).toBe(expected);
    }
  });

  it('does not collide metric names across cases or evaluator revisions', () => {
    const otherCase = { ...baseResult, caseId: 'case-2', score: 0.1 };
    const otherRevision = { ...baseResult, evaluatorRevision: 'eval-rev-2', score: 0.1 };
    for (const result of [otherCase, otherRevision]) {
      expect(assessModelGuardDeepEvalMetrics({ ...input(), results: [result] }).evidenceLevel).toBe(
        'model_inferred',
      );
    }
    const staleAssociation = { ...baseBinding, evaluatorRevision: 'eval-rev-2' };
    expect(
      assessModelGuardDeepEvalMetrics({ ...input(), associations: [staleAssociation] })
        .evidenceLevel,
    ).toBe('model_inferred');
  });

  it('keeps errors and missing scores inconclusive, distinct from failures', () => {
    for (const result of [
      { ...baseResult, status: 'error' as const },
      { ...baseResult, score: undefined },
    ]) {
      const assessed = assessModelGuardDeepEvalMetrics({ ...input(), results: [result] });
      expect(assessed.evidenceLevel).toBe('model_inferred');
      expect(assessed.evidenceRefs).toEqual([]);
    }
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        ...input(),
        results: [{ ...baseResult, score: Infinity }],
      }),
    ).toThrow();
  });

  it('quarantines duplicate conflicting observations for the same bound metric', () => {
    const passed = { ...baseResult, score: 0.9 };
    const result = assessModelGuardDeepEvalMetrics({
      ...input(),
      results: [baseResult, passed],
      associations: [baseBinding],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('preserves an independently failed case alongside a passed case', () => {
    const passed = { ...baseResult, caseId: 'case-2', score: 0.95 };
    const passedBinding = { ...baseBinding, caseId: 'case-2', evidenceRef: 'opaque-run-ref-2' };
    const result = assessModelGuardDeepEvalMetrics({
      ...input(),
      results: [baseResult, passed],
      associations: [baseBinding, passedBinding],
    });
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['opaque-run-ref-1']);
  });

  it('rejects wrong repository and stale head scope', () => {
    for (const change of [{ repositoryId: 23 }, { headSha: 'b'.repeat(40) }]) {
      expect(() =>
        assessModelGuardDeepEvalMetrics({
          ...input(),
          associations: [{ ...baseBinding, ...change }],
        }),
      ).toThrow();
    }
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        ...input(),
        finding: { ...finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
  });

  it('reports empty evidence in card and summary and rejects extra sensitive fields', () => {
    const empty = assessModelGuardDeepEvalMetrics({ ...input(), results: [], associations: [] });
    expect(empty.card).toMatch(/No CI evidence/);
    expect(empty.summary).toBe(empty.card);
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        ...input(),
        results: [{ ...baseResult, prompt: 'synthetic prompt text' }],
      }),
    ).toThrow();
  });
});
