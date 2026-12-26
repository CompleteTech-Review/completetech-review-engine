import { describe, expect, it } from 'vitest';
import {
  RECOVERY_GUARD_MAX_EVIDENCE,
  RecoveryGuardFindingSchema,
  buildRecoveryGuardPrompt,
  buildSharedSpecialistPrefix,
  computeAgentDecision,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'recovery-guard',
  title: 'Backup cannot be restored',
  body: 'Restore access to the encryption key and verify recovery.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'backup/config.yml',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'unrecoverable-backup',
  recoveryTarget: 'production database',
};

describe('RecoveryGuard review contract', () => {
  it('validates each actionable finding and exposes evidence ceilings', () => {
    expect(RECOVERY_GUARD_MAX_EVIDENCE).toEqual({
      'unrecoverable-backup': 'runtime_verified',
      'rpo-rto-gap': 'runtime_verified',
      'missing-recovery-procedure': 'runtime_verified',
    });
    for (const findingType of Object.keys(RECOVERY_GUARD_MAX_EVIDENCE))
      expect(RecoveryGuardFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
  });
  it('rejects untrusted claims and leaves decisions to policy', () => {
    for (const extra of [
      { findingType: 'other' },
      { recoveryTarget: ' ' },
      { agentId: 'other' },
      { status: 'resolved' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { verdict: 'approve' },
      { decision: 'blocking' },
      { unknown: true },
    ])
      expect(RecoveryGuardFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    const parsed = RecoveryGuardFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [parsed], verdict: 'block' })).toThrow();
  });
  it('preserves the shared prefix and addresses every review area', () => {
    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const messages = buildRecoveryGuardPrompt(context);
    expect(messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
    for (const area of ['backups', 'snapshots', 'restore procedures', 'DR automation', 'failover'])
      expect(messages[2].content).toContain(area);
    for (const type of Object.keys(RECOVERY_GUARD_MAX_EVIDENCE))
      expect(messages[2].content).toContain(type);
    expect(() => buildRecoveryGuardPrompt('unbound')).toThrow();
  });
});
