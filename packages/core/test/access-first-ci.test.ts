import { describe, expect, it } from 'vitest';
import { evaluateAccessFirstCi } from '../src/access-first-ci.js';
import { AccessFirstFindingSchema } from '../src/access-first.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  ...scope,
  rule: 'button-name',
  target: 'src/button.tsx:button',
  findingType: 'focus' as const,
  evidenceLevel: 'model_inferred' as const,
  evidence: { source: 'model' as const, tier: 0 as const },
};
const evidence = {
  ...scope,
  tool: 'axe-core' as const,
  tier: 1 as const,
  rule: finding.rule,
  target: finding.target,
  outcome: 'failed' as const,
  source: 'test' as const,
};

describe('AccessFirst CI evidence', () => {
  it('raises only for a matching failed observation, retaining the strongest source', () => {
    expect(evaluateAccessFirstCi(scope, finding, [evidence]).evidenceLevel).toBe('test_reproduced');
    expect(
      evaluateAccessFirstCi(scope, finding, [
        evidence,
        { ...evidence, tool: 'pa11y', source: 'runtime' },
      ]).evidenceLevel,
    ).toBe('test_reproduced');
    expect(
      evaluateAccessFirstCi(scope, finding, [{ ...evidence, tool: 'playwright-keyboard-focus' }])
        .evidenceLevel,
    ).toBe('test_reproduced');
    for (const item of [
      { ...evidence, rule: 'other' },
      { ...evidence, target: 'other' },
      { ...evidence, outcome: 'passed' as const },
    ]) {
      expect(evaluateAccessFirstCi(scope, finding, [item]).evidenceLevel).toBe('model_inferred');
    }
  });
  it('enforces finding caps, source and tier and returns compatible evidence', () => {
    for (const findingType of ['semantics', 'aria'] as const) {
      const result = evaluateAccessFirstCi(scope, { ...finding, findingType }, [evidence]);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.evidence).toEqual(finding.evidence);
    }
    for (const findingType of ['keyboard', 'focus', 'contrast'] as const) {
      const result = evaluateAccessFirstCi(scope, { ...finding, findingType }, [evidence]);
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.evidence).toEqual({ source: 'test', tier: 1 });
      expect(
        AccessFirstFindingSchema.safeParse({
          id: 'a',
          fingerprint: 'fp',
          agentId: 'access-first',
          title: 'Issue',
          body: 'Details',
          severity: 'high',
          confidence: 0.9,
          file: 'form.html',
          status: 'open',
          headSha: scope.headSha,
          findingType,
          wcag: ['1.3.1'],
          remediation: 'Fix the issue.',
          evidenceLevel: result.evidenceLevel,
          evidence: result.evidence,
        }).success,
      ).toBe(true);
      for (const item of [
        { ...evidence, source: 'runtime' as const },
        { ...evidence, tier: 2 as const },
      ]) {
        expect(
          evaluateAccessFirstCi(scope, { ...finding, findingType }, [item]).evidenceLevel,
        ).toBe('model_inferred');
      }
    }
    const existing = {
      ...finding,
      evidenceLevel: 'test_reproduced' as const,
      evidence: { source: 'test' as const, tier: 1 as const },
    };
    expect(evaluateAccessFirstCi(scope, existing, []).evidence).toEqual(existing.evidence);
    expect(
      evaluateAccessFirstCi(scope, existing, [{ ...evidence, source: 'runtime' }]).evidenceLevel,
    ).toBe('test_reproduced');
    for (const invalid of [
      { ...finding, findingType: 'unknown' },
      { ...finding, evidenceLevel: 'runtime_verified', evidence: { source: 'runtime', tier: 1 } },
      {
        ...finding,
        findingType: 'semantics',
        evidenceLevel: 'test_reproduced',
        evidence: { source: 'test', tier: 1 },
      },
      { ...finding, evidenceLevel: 'static_tool', evidence: { source: 'static_tool', tier: 0 } },
      { ...finding, evidenceLevel: 'test_reproduced', evidence: { source: 'test', tier: 0 } },
    ])
      expect(() => evaluateAccessFirstCi(scope, invalid as never, [])).toThrow();
  });
  it('rejects mismatched scopes and invalid input without mutating caller data', () => {
    for (const item of [
      { ...evidence, installationId: 3 },
      { ...evidence, repositoryId: 3 },
      { ...evidence, headSha: 'b'.repeat(40) },
      { ...evidence, tier: 0 },
      { ...evidence, tool: 'unknown' },
    ]) {
      const before = JSON.stringify(item);
      expect(() => evaluateAccessFirstCi(scope, finding, [item] as never)).toThrow();
      expect(JSON.stringify(item)).toBe(before);
    }
    expect(() =>
      evaluateAccessFirstCi(scope, { ...finding, headSha: 'b'.repeat(40) }, []),
    ).toThrow();
  });
  it('rejects findings from another installation or repository with the same head', () => {
    for (const foreign of [
      { ...finding, installationId: 3 },
      { ...finding, repositoryId: 3 },
    ]) {
      expect(() => evaluateAccessFirstCi(scope, foreign, [evidence])).toThrow(
        'AccessFirst CI scope mismatch',
      );
    }
  });
  it('distinguishes no evidence from evidence that does not match', () => {
    const none = evaluateAccessFirstCi(scope, finding, []);
    expect(none.card).toContain('No CI evidence');
    expect(none.summary).toContain('No CI evidence');
    const unmatched = evaluateAccessFirstCi(scope, finding, [{ ...evidence, rule: 'other' }]);
    expect(unmatched.card).toContain('No matching CI evidence');
    expect(unmatched.evidenceLevel).toBe('model_inferred');
  });
});
