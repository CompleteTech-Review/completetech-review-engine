import { describe, expect, it } from 'vitest';
import {
  PolicyAuditFindingSchema,
  buildPolicyAuditPrompt,
  buildSharedSpecialistPrefix,
  POLICY_AUDIT_MAX_EVIDENCE,
} from '../src/index.js';

const finding = {
  id: '1',
  fingerprint: 'fp',
  agentId: 'policy-audit',
  title: 'Notice missing',
  body: 'Add the required notice.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'NOTICE',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'missing-notice',
  evidence: {
    source: 'model',
    evidenceLevel: 'model_inferred',
    tier: 0,
    summary: 'Notice not found',
  },
};

describe('PolicyAudit finding contract', () => {
  it.each(['license-incompatibility', 'missing-notice', 'policy-violation'] as const)(
    'accepts advisory %s and identifies its ceiling',
    (findingType) => {
      expect(PolicyAuditFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
      expect(POLICY_AUDIT_MAX_EVIDENCE[findingType]).toBe('static_tool');
    },
  );
  it('accepts matching static evidence and rejects unsupported strength or mismatched source', () => {
    const evidence = {
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      summary: 'Report',
    };
    expect(
      PolicyAuditFindingSchema.safeParse({ ...finding, evidenceLevel: 'static_tool', evidence })
        .success,
    ).toBe(true);
    expect(
      PolicyAuditFindingSchema.safeParse({
        ...finding,
        evidenceLevel: 'runtime_verified',
        evidence: { ...evidence, source: 'runtime', evidenceLevel: 'runtime_verified' },
      }).success,
    ).toBe(false);
    expect(
      PolicyAuditFindingSchema.safeParse({ ...finding, evidenceLevel: 'static_tool' }).success,
    ).toBe(false);
    expect(
      PolicyAuditFindingSchema.safeParse({ ...finding, evidence: { ...evidence, source: 'model' } })
        .success,
    ).toBe(false);
  });
  it('rejects extra verdicts, unknown types and wrong attribution', () => {
    for (const extra of [
      { verdict: 'approve' },
      { decision: 'pass' },
      { findingType: 'other' },
      { agentId: 'other' },
    ]) {
      expect(PolicyAuditFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    }
  });
  it('rejects verdict fields on evidence and inside details', () => {
    expect(
      PolicyAuditFindingSchema.safeParse({
        ...finding,
        evidence: { ...finding.evidence, verdict: 'approve' },
      }).success,
    ).toBe(false);
    expect(
      PolicyAuditFindingSchema.safeParse({
        ...finding,
        evidence: { ...finding.evidence, details: { decision: 'pass' } },
      }).success,
    ).toBe(false);
    expect(
      PolicyAuditFindingSchema.safeParse({
        ...finding,
        evidence: { ...finding.evidence, details: { nested: [{ Verdict: 'approve' }] } },
      }).success,
    ).toBe(false);
    expect(
      PolicyAuditFindingSchema.safeParse({
        ...finding,
        evidence: { ...finding.evidence, details: { source: 'report', nested: { line: 1 } } },
      }).success,
    ).toBe(true);
  });
  it('rejects decision fields hidden under own __proto__ keys in raw details', () => {
    for (const details of [
      JSON.parse('{"__proto__":{"decision":"pass"}}'),
      JSON.parse('{"nested":[{"__proto__":{"Verdict":"approve"}}]}'),
    ]) {
      expect(
        PolicyAuditFindingSchema.safeParse({
          ...finding,
          evidence: { ...finding.evidence, details },
        }).success,
      ).toBe(false);
    }
  });
  it('places identical shared context before specialist instructions', () => {
    const context = 'ctr-shared-pr-context-v1\nexample';
    const prompt = buildPolicyAuditPrompt(context);
    expect(prompt.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
    expect(prompt[1]).toEqual({ role: 'user', content: context });
    expect(prompt[2]?.content).toContain('license');
    expect(() => buildPolicyAuditPrompt('invalid')).toThrow();
  });
});
