import { describe, expect, it } from 'vitest';
import { evaluateAccessFirstCi } from '../src/access-first-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  headSha: scope.headSha,
  rule: 'button-name',
  target: 'src/button.tsx:button',
  evidenceLevel: 'model_inferred' as const,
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
    ).toBe('runtime_verified');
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
  it('distinguishes no evidence from evidence that does not match', () => {
    const none = evaluateAccessFirstCi(scope, finding, []);
    expect(none.card).toContain('No CI evidence');
    expect(none.summary).toContain('No CI evidence');
    const unmatched = evaluateAccessFirstCi(scope, finding, [{ ...evidence, rule: 'other' }]);
    expect(unmatched.card).toContain('No matching CI evidence');
    expect(unmatched.evidenceLevel).toBe('model_inferred');
  });
});
