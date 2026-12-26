import { describe, expect, it } from 'vitest';
import {
  TRUST_KEEPER_FINDING_TYPES,
  TrustKeeperResponseSchema,
  buildTrustKeeperPrompt,
} from '../src/trust-keeper.js';

const finding = {
  type: 'authorization-bypass',
  title: 'Missing check',
  file: 'src/auth.ts',
  line: 1,
  explanation: 'The handler does not check the role.',
  recommendation: 'Check the role before access.',
  evidenceLevel: 'model_inferred',
};

describe('TrustKeeper offline contract', () => {
  it('accepts the four actionable types and an empty response', () => {
    expect(TRUST_KEEPER_FINDING_TYPES).toEqual({
      'authorization-bypass': 'test_reproduced',
      'session-weakness': 'test_reproduced',
      'tenant-isolation': 'test_reproduced',
      'privacy-leak': 'test_reproduced',
    });
    for (const type of Object.keys(TRUST_KEEPER_FINDING_TYPES)) {
      expect(
        TrustKeeperResponseSchema.safeParse({ findings: [{ ...finding, type }] }).success,
      ).toBe(true);
    }
    expect(TrustKeeperResponseSchema.safeParse({ findings: [] }).success).toBe(true);
  });
  it('rejects unsupported evidence, verdicts and malformed findings', () => {
    for (const invalid of [
      { findings: [{ ...finding, type: 'other' }] },
      ...['static_tool', 'test_reproduced', 'runtime_verified'].map((evidenceLevel) => ({
        findings: [{ ...finding, evidenceLevel }],
      })),
      { findings: [{ ...finding, recommendation: '' }] },
      { findings: [{ ...finding, file: '' }] },
      { findings: [{ ...finding, line: 0 }] },
      { findings: [{ ...finding, verdict: 'approve' }] },
      { findings: [], verdict: 'approve' },
      { findings: [], decision: 'approved' },
    ])
      expect(TrustKeeperResponseSchema.safeParse(invalid).success).toBe(false);
  });
  it('keeps shared context bytes as the prefix and places the rubric after it', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const prompt = buildTrustKeeperPrompt(context);
    expect(prompt.startsWith(context)).toBe(true);
    const suffix = prompt.slice(context.length);
    for (const term of [
      'login',
      'sessions',
      'OAuth/OIDC',
      'roles',
      'tenant isolation',
      'personal-data',
    ])
      expect(suffix).toContain(term);
    expect(() => buildTrustKeeperPrompt('invalid')).toThrow();
  });
});
