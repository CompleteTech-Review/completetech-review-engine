import { describe, expect, it } from 'vitest';
import {
  ApiShieldFindingSchema,
  ThreatSentinelOutputSchema,
  calculateSnapshotReviewUnitsV1,
} from '../src/index.js';
import { computeAgentDecision } from '../src/decision.js';

const security = {
  type: 'security-finding',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  exploitPrerequisites: 'An attacker can control the input',
  description: 'Input reaches a sensitive sink',
  remediation: 'Validate input before it reaches the sink',
};
const remediation = {
  type: 'validated-remediation',
  severity: 'high',
  evidenceLevel: 'test_reproduced',
  exploitPrerequisites: 'An attacker can control the input',
  description: 'Input reaches a sensitive sink',
  remediation: 'Validate input before it reaches the sink',
  validation: { evidenceId: 'test-123', method: 'Regression test passed' },
};

describe('ThreatSentinel output contract', () => {
  it('exports distinct APIShield and ThreatSentinel schemas together', () => {
    const output = { findings: [security] };
    expect(ThreatSentinelOutputSchema.safeParse(output).success).toBe(true);
    expect(ApiShieldFindingSchema.safeParse(output).success).toBe(false);
  });
  it('exposes both the ThreatSentinel contract and snapshot quote calculation', () => {
    expect(ThreatSentinelOutputSchema.safeParse({ findings: [security] }).success).toBe(true);
    expect(calculateSnapshotReviewUnitsV1([{ additions: 2, deletions: 1 }], 2).reviewUnits).toBe(6);
  });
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
  it('requires a nonblank remediation for each finding type', () => {
    for (const finding of [security, remediation]) {
      const { remediation: _omitted, ...withoutRemediation } = finding;
      for (const item of [withoutRemediation, { ...finding, remediation: '  ' }]) {
        expect(ThreatSentinelOutputSchema.safeParse({ findings: [item] }).success).toBe(false);
      }
    }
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
