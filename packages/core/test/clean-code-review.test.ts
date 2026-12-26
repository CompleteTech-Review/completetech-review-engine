import { describe, expect, it } from 'vitest';
import { CleanCodeFindingSchema, buildCleanCodePrompt } from '../src/clean-code-review.js';
import { computeAgentDecision } from '../src/decision.js';

const base = {
  id: 'f1',
  fingerprint: 'fp',
  agentId: 'clean-code',
  title: 'Simplify',
  body: 'Extract the repeated branch',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/a.ts',
  headSha: 'a'.repeat(40),
  findingType: 'simplification',
  evidence: {
    source: 'model',
    evidenceLevel: 'model_inferred',
    tier: 0,
    summary: 'Branch is repeated',
  },
};

describe('CleanCode review contract', () => {
  it.each(['simplification', 'duplicate-logic', 'excessive-complexity', 'dead-code'])(
    'accepts %s with model evidence',
    (findingType) => {
      expect(CleanCodeFindingSchema.safeParse({ ...base, findingType }).success).toBe(true);
    },
  );
  it.each(['duplicate-logic', 'excessive-complexity', 'dead-code'])(
    'accepts static evidence for %s',
    (findingType) => {
      expect(
        CleanCodeFindingSchema.safeParse({
          ...base,
          findingType,
          evidenceLevel: 'static_tool',
          evidence: { ...base.evidence, source: 'static_tool', evidenceLevel: 'static_tool' },
        }).success,
      ).toBe(true);
    },
  );
  it('rejects unknown types, overclaims, mismatched sources and verdicts', () => {
    for (const item of [
      { ...base, findingType: 'other' },
      {
        ...base,
        evidenceLevel: 'static_tool',
        evidence: { ...base.evidence, source: 'static_tool', evidenceLevel: 'static_tool' },
      },
      {
        ...base,
        findingType: 'dead-code',
        evidenceLevel: 'test_reproduced',
        evidence: { ...base.evidence, source: 'test', evidenceLevel: 'test_reproduced' },
      },
      { ...base, evidenceLevel: 'static_tool' },
      { ...base, verdict: 'approve' },
      { ...base, evidence: { ...base.evidence, source: 'static_tool' } },
    ])
      expect(CleanCodeFindingSchema.safeParse(item).success).toBe(false);
  });
  it('keeps free-text verdicts out of policy decisions', () => {
    const finding = CleanCodeFindingSchema.parse(base);
    expect(computeAgentDecision({ findings: [finding] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [finding], verdict: 'block' })).toThrow();
  });
  it('preserves the exact shared context as prefix', () => {
    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const prompt = buildCleanCodePrompt(context);
    expect(prompt.startsWith(context)).toBe(true);
    expect(prompt.slice(context.length)).toContain('functions');
    expect(() => buildCleanCodePrompt('')).toThrow();
  });
});
