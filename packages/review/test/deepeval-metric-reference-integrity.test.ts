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

describe('DeepEval metric evidence reference integrity', () => {
  it('rejects two different metrics sharing one evidence reference', () => {
    const otherResult = { ...baseResult, metricId: 'faithfulness', score: 0.6 };
    const otherBinding = { ...baseBinding, metricId: 'faithfulness' };
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        scope,
        finding,
        complete: true,
        results: [baseResult, otherResult],
        associations: [baseBinding, otherBinding],
      }),
    ).toThrow(/reference/i);
  });

  it('rejects a passing and failing metric pair sharing one evidence reference', () => {
    const passingResult = { ...baseResult, metricId: 'faithfulness', score: 0.95 };
    const passingBinding = { ...baseBinding, metricId: 'faithfulness' };
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        scope,
        finding,
        complete: true,
        results: [baseResult, passingResult],
        associations: [baseBinding, passingBinding],
      }),
    ).toThrow(/reference/i);
  });

  it('rejects an unrelated finding sharing the same evidence reference', () => {
    const unrelatedBinding = { ...baseBinding, findingId: 'finding-other' };
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        scope,
        finding,
        complete: true,
        results: [baseResult],
        associations: [baseBinding, unrelatedBinding],
      }),
    ).toThrow(/reference/i);
  });

  it('rejects different evaluator revisions sharing the same evidence reference', () => {
    const otherRevisionResult = { ...baseResult, evaluatorRevision: 'eval-rev-2', score: 0.5 };
    const otherRevisionBinding = { ...baseBinding, evaluatorRevision: 'eval-rev-2' };
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        scope,
        finding,
        complete: true,
        results: [baseResult, otherRevisionResult],
        associations: [baseBinding, otherRevisionBinding],
      }),
    ).toThrow(/reference/i);
  });

  it('rejects different cases sharing the same evidence reference', () => {
    const otherCaseResult = { ...baseResult, caseId: 'case-2', score: 0.5 };
    const otherCaseBinding = { ...baseBinding, caseId: 'case-2' };
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        scope,
        finding,
        complete: true,
        results: [baseResult, otherCaseResult],
        associations: [baseBinding, otherCaseBinding],
      }),
    ).toThrow(/reference/i);
  });

  it('rejects incompatible direction, threshold, or evidence source for one reference', () => {
    const conflicts = [
      { direction: 'lower_is_better' as const },
      { threshold: 0.5 },
      { source: 'runtime' as const },
      { metricId: 'faithfulness', direction: 'lower_is_better' as const },
      { metricId: 'faithfulness', threshold: 0.5 },
      { metricId: 'faithfulness', source: 'runtime' as const },
    ];
    for (const conflict of conflicts) {
      expect(() =>
        assessModelGuardDeepEvalMetrics({
          scope,
          finding,
          complete: true,
          results: [baseResult],
          associations: [baseBinding, { ...baseBinding, ...conflict }],
        }),
      ).toThrow(/reference/i);
    }
  });

  it('rejects conflicting shared references regardless of observation or association order', () => {
    const otherResult = { ...baseResult, metricId: 'faithfulness', score: 0.95 };
    const otherBinding = { ...baseBinding, metricId: 'faithfulness' };
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        scope,
        finding,
        complete: true,
        results: [otherResult, baseResult],
        associations: [otherBinding, baseBinding],
      }),
    ).toThrow(/reference/i);
  });

  it('accepts genuinely independent references and stays stable when reordered', () => {
    const runtimeFail = {
      ...baseResult,
      metricId: 'faithfulness',
      direction: 'lower_is_better' as const,
      threshold: 0.2,
      score: 0.5,
    };
    const runtimeBinding = {
      ...baseBinding,
      metricId: 'faithfulness',
      direction: 'lower_is_better' as const,
      threshold: 0.2,
      source: 'runtime' as const,
      evidenceRef: 'opaque-run-ref-2',
    };
    const unrelatedBinding = {
      ...baseBinding,
      caseId: 'case-2',
      findingId: 'finding-other',
      evidenceRef: 'opaque-run-ref-3',
    };

    const forward = assessModelGuardDeepEvalMetrics({
      scope,
      finding,
      complete: true,
      results: [baseResult, runtimeFail],
      associations: [baseBinding, runtimeBinding, unrelatedBinding],
    });
    const reversed = assessModelGuardDeepEvalMetrics({
      scope,
      finding,
      complete: true,
      results: [runtimeFail, baseResult],
      associations: [unrelatedBinding, runtimeBinding, baseBinding],
    });

    expect(forward).toEqual(reversed);
    expect(forward).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['opaque-run-ref-1', 'opaque-run-ref-2'],
    });
  });

  it('preserves existing handling of ambiguous duplicate associations for one metric', () => {
    const identicalDup = assessModelGuardDeepEvalMetrics({
      scope,
      finding,
      complete: true,
      results: [baseResult],
      associations: [baseBinding, { ...baseBinding }],
    });
    expect(identicalDup.evidenceLevel).toBe('model_inferred');
    expect(identicalDup.evidenceRefs).toEqual([]);

    const distinctRefDup = assessModelGuardDeepEvalMetrics({
      scope,
      finding,
      complete: true,
      results: [baseResult],
      associations: [baseBinding, { ...baseBinding, evidenceRef: 'opaque-run-ref-2' }],
    });
    expect(distinctRefDup.evidenceLevel).toBe('model_inferred');
    expect(distinctRefDup.evidenceRefs).toEqual([]);
  });

  it('still rejects when a duplicated metric shares its reference with another metric', () => {
    const otherBinding = { ...baseBinding, metricId: 'faithfulness' };
    expect(() =>
      assessModelGuardDeepEvalMetrics({
        scope,
        finding,
        complete: true,
        results: [baseResult],
        associations: [baseBinding, { ...baseBinding }, otherBinding],
      }),
    ).toThrow(/reference/i);
  });

  it('preserves stronger prior evidence when metrics pass or only weaker evidence matches', () => {
    const priorRuntime = { ...finding, evidenceLevel: 'runtime_verified' as const };
    const assessed = assessModelGuardDeepEvalMetrics({
      scope,
      finding: priorRuntime,
      complete: true,
      results: [baseResult],
      associations: [baseBinding],
    });
    expect(assessed.evidenceLevel).toBe('runtime_verified');
    expect(assessed.evidenceRefs).toEqual(['opaque-run-ref-1']);

    const priorTest = { ...finding, evidenceLevel: 'test_reproduced' as const };
    const passing = assessModelGuardDeepEvalMetrics({
      scope,
      finding: priorTest,
      complete: true,
      results: [{ ...baseResult, score: 0.95 }],
      associations: [baseBinding],
    });
    expect(passing.evidenceLevel).toBe('test_reproduced');
    expect(passing.evidenceRefs).toEqual([]);
  });

  it('reports missing and partial snapshot data in card and summary', () => {
    const emptyComplete = assessModelGuardDeepEvalMetrics({
      scope,
      finding,
      complete: true,
      results: [],
      associations: [],
    });
    expect(emptyComplete.card).toBe('No CI evidence is available for this review.');
    expect(emptyComplete.summary).toBe(emptyComplete.card);

    const emptyPartial = assessModelGuardDeepEvalMetrics({
      scope,
      finding,
      complete: false,
      results: [],
      associations: [],
    });
    expect(emptyPartial.card).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );
    expect(emptyPartial.summary).toBe(emptyPartial.card);

    const matchedPartial = assessModelGuardDeepEvalMetrics({
      scope,
      finding,
      complete: false,
      results: [baseResult],
      associations: [baseBinding],
    });
    expect(matchedPartial.card).toBe(
      'Matching CI evidence supports this finding. The snapshot is incomplete.',
    );
    expect(matchedPartial.summary).toBe(matchedPartial.card);
  });
});
