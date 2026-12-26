import { describe, expect, it } from 'vitest';
import {
  API_SHIELD_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  CLEAN_CODE_MAX_EVIDENCE,
  CleanCodeFindingSchema,
  DataGuardFindingSchema,
  DATA_GUARD_MAX_EVIDENCE,
  POLICY_AUDIT_MAX_EVIDENCE,
  PolicyAuditFindingSchema,
  SELECTION_MODES,
  SIGNAL_WATCH_MAX_EVIDENCE,
  SignalWatchFindingSchema,
  ThreatSentinelOutputSchema,
  authorizeSelection,
  buildApiShieldPrompt,
  buildCleanCodePrompt,
  buildDataGuardPrompt,
  buildPolicyAuditPrompt,
  buildSharedSpecialistPrefix,
  buildSignalWatchPrompt,
  calculateSnapshotReviewUnitsV1,
  computeAgentDecision,
  presentReviewQuote,
  type SelectionMode,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'data-guard',
  title: 'Missing constraint',
  body: 'Duplicate rows can violate the invariant.',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'db/schema.sql',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'missing-constraint',
  recommendation: 'Add a unique constraint.',
};

describe('DataGuard review contract', () => {
  it('allows verified runtime evidence as the query defect ceiling only', () => {
    expect(DATA_GUARD_MAX_EVIDENCE).toEqual({
      'unsafe-migration': 'test_reproduced',
      'missing-constraint': 'test_reproduced',
      'query-defect': 'runtime_verified',
      'rollback-concern': 'test_reproduced',
    });
    expect(
      DataGuardFindingSchema.safeParse({
        ...finding,
        findingType: 'query-defect',
        evidenceLevel: 'runtime_verified',
      }).success,
    ).toBe(false);
  });
  it('accepts all documented output types as advisory findings', () => {
    expect(Object.keys(DATA_GUARD_MAX_EVIDENCE)).toEqual([
      'unsafe-migration',
      'missing-constraint',
      'query-defect',
      'rollback-concern',
    ]);
    for (const findingType of Object.keys(DATA_GUARD_MAX_EVIDENCE)) {
      const parsed = DataGuardFindingSchema.parse({ ...finding, findingType });
      expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    }
  });
  it('rejects unsupported evidence, verdicts, decisions and malformed extensions', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { verdict: 'approve' },
      { decision: 'blocking' },
      { recommendation: ' ' },
    ])
      expect(DataGuardFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
  });
  it('starts with the shared specialist prefix before the DataGuard rubric', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const messages = buildDataGuardPrompt(context);
    expect(messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
    expect(messages[2].role).toBe('user');
    for (const term of ['SQL', 'migrations', 'schema', 'constraints', 'transactions', 'indexes'])
      expect(messages[2].content).toContain(term);
    expect(() => buildDataGuardPrompt('unbound')).toThrow();
  });
  it('keeps the public exports of all merged changes', () => {
    const context = 'ctr-shared-pr-context-v1\n{}';
    const mode: SelectionMode = 'locked';
    expect(typeof calculateSnapshotReviewUnitsV1).toBe('function');
    expect(typeof presentReviewQuote).toBe('function');
    expect(typeof buildDataGuardPrompt).toBe('function');
    expect(typeof buildApiShieldPrompt).toBe('function');
    expect(typeof buildPolicyAuditPrompt).toBe('function');
    expect(typeof buildCleanCodePrompt).toBe('function');
    expect(typeof buildSignalWatchPrompt).toBe('function');
    expect(typeof buildSharedSpecialistPrefix).toBe('function');
    expect(SELECTION_MODES).toContain(mode);
    expect(authorizeSelection({ mode, action: 'choose_model', grants: {} })).toBe(false);
    expect(ThreatSentinelOutputSchema.parse({ findings: [] })).toEqual({ findings: [] });
    expect(API_SHIELD_MAX_EVIDENCE['contract-defect']).toBe('runtime_verified');
    expect(POLICY_AUDIT_MAX_EVIDENCE['missing-notice']).toBe('static_tool');
    expect(CLEAN_CODE_MAX_EVIDENCE['dead-code']).toBe('static_tool');
    expect(SIGNAL_WATCH_MAX_EVIDENCE['missing-telemetry']).toBe('runtime_verified');
    expect(typeof ApiShieldFindingSchema.safeParse).toBe('function');
    expect(typeof PolicyAuditFindingSchema.safeParse).toBe('function');
    expect(typeof CleanCodeFindingSchema.safeParse).toBe('function');
    expect(typeof SignalWatchFindingSchema.safeParse).toBe('function');
    expect(buildApiShieldPrompt(context)[0]).toEqual({ role: 'user', content: context });
    expect(buildPolicyAuditPrompt(context).slice(0, 2)).toEqual(
      buildSharedSpecialistPrefix(context),
    );
    expect(buildCleanCodePrompt(context)).toContain('CleanCode review rubric');
    expect(buildSignalWatchPrompt(context)[0]).toEqual({ role: 'user', content: context });
  });
});
