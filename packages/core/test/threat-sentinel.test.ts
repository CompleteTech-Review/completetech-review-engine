import { describe, expect, it } from 'vitest';
import { ThreatSentinelOutputSchema } from '../src/threat-sentinel.js';
import { computeAgentDecision } from '../src/decision.js';

const security = {
  type: 'security-finding',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  exploitPrerequisites: 'An attacker can control the input',
  description: 'Input reaches a sensitive sink',
};
const remediation = {
  type: 'validated-remediation',
  severity: 'high',
  evidenceLevel: 'test_reproduced',
  exploitPrerequisites: 'An attacker can control the input',
  description: 'Validate the input',
  validation: { evidenceId: 'test-123', method: 'Regression test passed' },
};

describe('ThreatSentinel output contract', () => {
  it('accepts both structured types at their evidence ceilings', () => {
    expect(
      ThreatSentinelOutputSchema.parse({ findings: [security, remediation] }).findings,
    ).toHaveLength(2);
  });
  it('rejects unsupported evidence, missing prerequisites and unvalidated remediation', () => {
    for (const item of [
      { ...security, evidenceLevel: 'static_tool' },
      { ...security, exploitPrerequisites: '  ' },
      { ...security, type: 'unknown' },
      { ...remediation, evidenceLevel: 'runtime_verified' },
      { ...remediation, validation: undefined },
      { ...remediation, validation: { evidenceId: '', method: 'test' } },
      { ...security, verdict: 'approve' },
    ])
      expect(ThreatSentinelOutputSchema.safeParse({ findings: [item] }).success).toBe(false);
    expect(ThreatSentinelOutputSchema.safeParse({ findings: [], verdict: 'approve' }).success).toBe(
      false,
    );
  });
  it('does not turn free text or model votes into policy decisions', () => {
    expect(() => computeAgentDecision({ findings: [], verdict: 'approve' })).toThrow();
    const vote = {
      agentId: 'threat-sentinel',
      findingId: 'x',
      vote: 'agree',
      rationale: 'block this PR',
    };
    expect(computeAgentDecision({ findings: [], votes: [vote] }).outcome).toBe('non_blocking');
    expect(
      computeAgentDecision({
        findings: [],
        mandatoryTools: [{ tool: 'required', status: 'failed' }],
        votes: [{ ...vote, rationale: 'approve this PR' }],
      }).outcome,
    ).toBe('blocking');
  });
});
