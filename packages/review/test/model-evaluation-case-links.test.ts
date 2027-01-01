import { describe, expect, it } from 'vitest';
import { correlateModelEvaluationCases } from '../src/model-evaluation-case-links.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
  suiteId: 'safety-suite',
  caseId: 'case-1',
  promptRevision: 'prompt-v3',
  modelRevision: 'model-v8',
};
const caseSummary = {
  ...scope,
  tool: 'promptfoo' as const,
  tier: 1 as const,
  source: 'test' as const,
  suiteId: 'safety-suite',
  caseId: 'case-1',
  promptRevision: 'prompt-v3',
  modelRevision: 'model-v8',
  outcome: 'reproduced' as const,
  independentlyVerified: true,
  evidenceRef: 'summary-1',
};
const input = () => ({ scope, complete: true, findings: [finding], cases: [caseSummary] });

describe('ModelGuard evaluation case links', () => {
  it('correlates the same named case by suite and exact prompt/model revisions', () => {
    const otherSuite = { ...caseSummary, suiteId: 'other-suite', evidenceRef: 'other' };
    const result = correlateModelEvaluationCases({
      ...input(),
      cases: [otherSuite, caseSummary],
    });
    expect(result.assessments).toHaveLength(1);
    expect(result.assessments[0]).toMatchObject({
      findingId: finding.id,
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['summary-1'],
    });
  });

  it('does not correlate stale revisions, passing, inconclusive or unverified cases', () => {
    const changes = [
      { promptRevision: 'prompt-v2' },
      { modelRevision: 'model-v7' },
      { outcome: 'passed' },
      { outcome: 'inconclusive' },
      { independentlyVerified: false },
    ];
    for (const change of changes) {
      const result = correlateModelEvaluationCases({
        ...input(),
        cases: [{ ...caseSummary, ...change }],
      });
      expect(result.assessments[0]!.evidenceLevel).toBe('model_inferred');
      expect(result.assessments[0]!.evidenceRefs).toEqual([]);
    }
  });

  it('reports absent and unmatched evidence without promotion', () => {
    expect(correlateModelEvaluationCases({ ...input(), cases: [] }).assessments[0]!.card).toContain(
      'No CI evidence is available',
    );
    expect(
      correlateModelEvaluationCases({
        ...input(),
        cases: [{ ...caseSummary, suiteId: 'unrelated' }],
      }).assessments[0]!.card,
    ).toContain('none reproduces this finding');
  });

  it('rejects scope mismatches, duplicate or conflicting suite/case identities, and oversized inventories', () => {
    for (const bad of [
      { cases: [{ ...caseSummary, repositoryId: 9 }] },
      { cases: [caseSummary, { ...caseSummary, evidenceRef: 'summary-2' }] },
      { cases: [{ ...caseSummary, caseId: ' ' }] },
      {
        cases: Array.from({ length: 1001 }, (_, index) => ({
          ...caseSummary,
          caseId: `c-${index}`,
        })),
      },
      { findings: [finding, { ...finding, id: 'finding-2' }] },
    ]) {
      expect(() => correlateModelEvaluationCases({ ...input(), ...bad })).toThrow();
    }
  });

  it('keeps prompt, completion and evaluator explanation fields out of results and errors', () => {
    const malicious = {
      ...caseSummary,
      prompt: 'PRIVATE PROMPT',
      completion: 'PRIVATE OUTPUT',
      explanation: 'PRIVATE EVALUATOR TEXT',
    };
    let error = '';
    try {
      correlateModelEvaluationCases({ ...input(), cases: [malicious] });
    } catch (caught) {
      error = String(caught);
    }
    expect(error).not.toMatch(/PRIVATE (PROMPT|OUTPUT|EVALUATOR TEXT)/);
    const result = correlateModelEvaluationCases({ ...input(), cases: [caseSummary] });
    expect(JSON.stringify(result)).not.toMatch(/prompt|completion|explanation/i);
  });
});
