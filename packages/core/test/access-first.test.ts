import { describe, expect, it } from 'vitest';
import {
  ACCESS_FIRST_MAX_EVIDENCE,
  AccessFirstFindingSchema,
  accessFirstPrompt,
} from '../src/access-first.js';
import { computeAgentDecision } from '../src/decision.js';

const finding = {
  id: 'a',
  fingerprint: 'fp',
  agentId: 'access-first',
  title: 'Missing label',
  body: 'The input lacks an accessible name.',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.9,
  file: 'form.html',
  line: 1,
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'semantics',
  wcag: ['1.3.1'],
  remediation: 'Associate a label with the input.',
  evidence: { source: 'model', tier: 0 },
};

describe('AccessFirst contract', () => {
  it('accepts grounded findings and rejects unsupported extensions and evidence', () => {
    expect(AccessFirstFindingSchema.safeParse(finding).success).toBe(true);
    expect(
      AccessFirstFindingSchema.safeParse({
        ...finding,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      }).success,
    ).toBe(true);
    expect(
      AccessFirstFindingSchema.safeParse({
        ...finding,
        findingType: 'keyboard',
        evidenceLevel: 'test_reproduced',
        evidence: { source: 'test', tier: 1 },
      }).success,
    ).toBe(true);
    for (const bad of [
      { wcag: [] },
      { wcag: ['WCAG'] },
      { remediation: '  ' },
      { findingType: 'unknown' },
      { agentId: 'other' },
      { verdict: 'approve' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced', evidence: { source: 'test', tier: 1 } },
      {
        findingType: 'keyboard',
        evidenceLevel: 'test_reproduced',
        evidence: { source: 'test', tier: 0 },
      },
      {
        findingType: 'focus',
        evidenceLevel: 'runtime_verified',
        evidence: { source: 'runtime', tier: 1 },
      },
    ])
      expect(AccessFirstFindingSchema.safeParse({ ...finding, ...bad }).success).toBe(false);
  });
  it('requires reproduced tests for verified behavior and rendered contrast', () => {
    for (const findingType of ['keyboard', 'focus', 'contrast']) {
      const staticClaim = {
        ...finding,
        findingType,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      };
      expect(AccessFirstFindingSchema.safeParse(staticClaim).success).toBe(false);
      expect(() =>
        computeAgentDecision({ findings: [AccessFirstFindingSchema.parse(staticClaim)] }),
      ).toThrow();
      expect(
        AccessFirstFindingSchema.safeParse({
          ...staticClaim,
          evidenceLevel: 'test_reproduced',
          evidence: { source: 'test', tier: 1 },
        }).success,
      ).toBe(true);
      const modelClaim = AccessFirstFindingSchema.parse({ ...finding, findingType });
      expect(computeAgentDecision({ findings: [modelClaim] }).outcome).toBe('non_blocking');
    }
  });
  it('does not let callers raise evidence ceilings', () => {
    expect(Object.isFrozen(ACCESS_FIRST_MAX_EVIDENCE)).toBe(true);
    expect(() => Object.assign(ACCESS_FIRST_MAX_EVIDENCE, { aria: 'test_reproduced' })).toThrow();
    expect(
      AccessFirstFindingSchema.safeParse({
        ...finding,
        findingType: 'aria',
        evidenceLevel: 'test_reproduced',
        evidence: { source: 'test', tier: 1 },
      }).success,
    ).toBe(false);
  });
  it('keeps model findings advisory and rejects free-text decision input', () => {
    const parsed = AccessFirstFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [], verdict: 'approve' })).toThrow();
  });
  it('puts exact shared context before specialist instructions', () => {
    const context = 'ctr-shared-pr-context-v1\nexample';
    const messages = accessFirstPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    expect(messages[1]?.content).toContain('WCAG');
    expect(() => accessFirstPrompt('wrong')).toThrow();
  });
});
