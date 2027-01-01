import { describe, expect, it } from 'vitest';
import {
  verifySuppressionWithAuditReadback,
  type SuppressionAuditEvent,
  type SuppressionAuditInventory,
  type SuppressionFeedbackRecord,
} from '../src/suppression-audit-readback.js';

const baseFeedback = {
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  kind: 'thumbs_down' as const,
  source: 'github_reaction' as const,
  actorType: 'user' as const,
  actorId: 'reviewer-1',
  occurredAt: '2026-01-01T00:00:00Z',
  idempotencyKey: 'feedback-1',
};

const baseRule = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  feedback: baseFeedback,
  auditEventId: 'audit-1',
  startsAt: '2026-01-01T01:00:00Z',
  expiresAt: '2026-01-02T01:00:00Z',
};

const baseCandidate = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
};

const baseAuditEvent: SuppressionAuditEvent = {
  auditEventId: 'audit-1',
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  feedbackIdempotencyKey: 'feedback-1',
  startsAt: '2026-01-01T01:00:00Z',
  expiresAt: '2026-01-02T01:00:00Z',
};

const baseFeedbackRecord: SuppressionFeedbackRecord = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
  signal: baseFeedback,
};

function makeInventory(
  auditEvents: SuppressionAuditEvent[] = [baseAuditEvent],
  feedbackSignals: SuppressionFeedbackRecord[] = [baseFeedbackRecord],
): SuppressionAuditInventory {
  return { auditEvents, feedbackSignals };
}

describe('verifySuppressionWithAuditReadback', () => {
  it('returns the active audit reference only for exact scope within exact time boundaries', () => {
    const inventory = makeInventory();

    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-01T00:59:59.999Z',
        inventory,
      ),
    ).toMatchObject({ status: 'not_yet_active', active: false, auditEventId: null });

    expect(
      verifySuppressionWithAuditReadback(baseRule, baseCandidate, baseRule.startsAt, inventory),
    ).toEqual({
      status: 'active',
      active: true,
      auditEventId: 'audit-1',
      reason: 'verified_active_match',
    });

    // Offset-equivalent instant matches exactly.
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-01T02:00:00.000+01:00',
        inventory,
      ),
    ).toMatchObject({ status: 'active', active: true, auditEventId: 'audit-1' });

    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-02T00:59:59.999Z',
        inventory,
      ),
    ).toMatchObject({ status: 'active', active: true, auditEventId: 'audit-1' });

    expect(
      verifySuppressionWithAuditReadback(baseRule, baseCandidate, baseRule.expiresAt, inventory),
    ).toMatchObject({ status: 'expired', active: false, auditEventId: null });
  });

  it('rejects duplicate event IDs even when contents are identical', () => {
    const duplicateSame = makeInventory([baseAuditEvent, { ...baseAuditEvent }]);
    expect(
      verifySuppressionWithAuditReadback(baseRule, baseCandidate, baseRule.startsAt, duplicateSame),
    ).toMatchObject({ status: 'audit_ambiguous', active: false, auditEventId: null });

    const duplicateConflicting = makeInventory([
      baseAuditEvent,
      { ...baseAuditEvent, repositoryId: 'repo-2' },
    ]);
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        baseRule.startsAt,
        duplicateConflicting,
      ),
    ).toMatchObject({ status: 'audit_ambiguous', active: false, auditEventId: null });
  });

  it('rejects swapped feedback keys and duplicate feedback keys', () => {
    const swappedAuditEvent = makeInventory([
      { ...baseAuditEvent, feedbackIdempotencyKey: 'fb-2' },
    ]);
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        baseRule.startsAt,
        swappedAuditEvent,
      ),
    ).toMatchObject({ status: 'audit_inconsistent', active: false, auditEventId: null });

    const swappedFeedbackRecord = makeInventory(
      [baseAuditEvent],
      [
        {
          ...baseFeedbackRecord,
          signal: { ...baseFeedback, idempotencyKey: 'feedback-2' },
        },
      ],
    );
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        baseRule.startsAt,
        swappedFeedbackRecord,
      ),
    ).toMatchObject({ status: 'feedback_missing', active: false, auditEventId: null });

    const swappedFindingOnFeedback = makeInventory(
      [baseAuditEvent],
      [
        {
          ...baseFeedbackRecord,
          signal: { ...baseFeedback, findingId: 'finding-2', reviewRunId: 'run-2' },
        },
      ],
    );
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        baseRule.startsAt,
        swappedFindingOnFeedback,
      ),
    ).toMatchObject({ status: 'feedback_inconsistent', active: false, auditEventId: null });

    const duplicateFeedbackKey = makeInventory(
      [baseAuditEvent],
      [baseFeedbackRecord, { ...baseFeedbackRecord, repositoryId: 'repo-2' }],
    );
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        baseRule.startsAt,
        duplicateFeedbackKey,
      ),
    ).toMatchObject({ status: 'feedback_ambiguous', active: false, auditEventId: null });
  });

  it('does not allow reused fingerprints across repositories, tenants or agents', () => {
    const inventory = makeInventory(
      [
        baseAuditEvent,
        {
          ...baseAuditEvent,
          auditEventId: 'audit-repo-2',
          repositoryId: 'repo-2',
          feedbackIdempotencyKey: 'feedback-repo-2',
        },
      ],
      [
        baseFeedbackRecord,
        {
          ...baseFeedbackRecord,
          repositoryId: 'repo-2',
          signal: { ...baseFeedback, idempotencyKey: 'feedback-repo-2' },
        },
      ],
    );

    for (const key of ['tenantId', 'repositoryId', 'agentId', 'fingerprint'] as const) {
      expect(
        verifySuppressionWithAuditReadback(
          baseRule,
          { ...baseCandidate, [key]: 'other' },
          baseRule.startsAt,
          inventory,
        ),
      ).toMatchObject({ status: 'scope_mismatch', active: false, auditEventId: null });
    }

    const crossRepoAudit = makeInventory([{ ...baseAuditEvent, repositoryId: 'repo-2' }]);
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        baseRule.startsAt,
        crossRepoAudit,
      ),
    ).toMatchObject({ status: 'audit_inconsistent', active: false, auditEventId: null });

    const crossRepoFeedback = makeInventory(
      [baseAuditEvent],
      [{ ...baseFeedbackRecord, repositoryId: 'repo-2' }],
    );
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        baseRule.startsAt,
        crossRepoFeedback,
      ),
    ).toMatchObject({ status: 'feedback_inconsistent', active: false, auditEventId: null });
  });

  it('distinguishes absent or inconsistent audit evidence from a valid expired rule', () => {
    // Valid rule evaluated at expiry reports `expired`.
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-03T00:00:00Z',
        makeInventory(),
      ),
    ).toMatchObject({ status: 'expired', active: false, auditEventId: null });

    // Missing audit event at expiry reports `audit_missing`, not `expired`.
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-03T00:00:00Z',
        makeInventory([]),
      ),
    ).toMatchObject({ status: 'audit_missing', active: false, auditEventId: null });

    // Inconsistent interval on audit event at expiry reports `audit_inconsistent`, not `expired`.
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-03T00:00:00Z',
        makeInventory([{ ...baseAuditEvent, expiresAt: '2026-01-04T01:00:00Z' }]),
      ),
    ).toMatchObject({ status: 'audit_inconsistent', active: false, auditEventId: null });

    // Missing feedback at expiry reports `feedback_missing`, not `expired`.
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-03T00:00:00Z',
        makeInventory([baseAuditEvent], []),
      ),
    ).toMatchObject({ status: 'feedback_missing', active: false, auditEventId: null });
  });

  it('honors revocation from both the rule and the audit inventory and rejects conflicts', () => {
    const revokedAt = '2026-01-01T02:00:00Z';

    // Audit inventory records a revocation even when the rule snapshot omits it.
    const auditOnlyRevoked = makeInventory([{ ...baseAuditEvent, revokedAt }]);
    expect(
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-01T01:59:59.999Z',
        auditOnlyRevoked,
      ),
    ).toMatchObject({ status: 'active', active: true, auditEventId: 'audit-1' });
    expect(
      verifySuppressionWithAuditReadback(baseRule, baseCandidate, revokedAt, auditOnlyRevoked),
    ).toMatchObject({ status: 'revoked', active: false, auditEventId: null });

    // Both rule and audit event agree on revocation time.
    const revokedRule = { ...baseRule, revokedAt };
    expect(
      verifySuppressionWithAuditReadback(revokedRule, baseCandidate, revokedAt, auditOnlyRevoked),
    ).toMatchObject({ status: 'revoked', active: false, auditEventId: null });

    // Conflicting revocation times fail as inconsistent.
    const conflictingRevocation = makeInventory([
      { ...baseAuditEvent, revokedAt: '2026-01-01T03:00:00Z' },
    ]);
    expect(
      verifySuppressionWithAuditReadback(
        revokedRule,
        baseCandidate,
        baseRule.startsAt,
        conflictingRevocation,
      ),
    ).toMatchObject({ status: 'audit_inconsistent', active: false, auditEventId: null });

    // Rule claims revocation absent from audit event.
    expect(
      verifySuppressionWithAuditReadback(
        revokedRule,
        baseCandidate,
        baseRule.startsAt,
        makeInventory(),
      ),
    ).toMatchObject({ status: 'audit_inconsistent', active: false, auditEventId: null });
  });

  it('supports corrected evidence on a subsequent pure call without prior side effects', () => {
    const brokenInventory = makeInventory([{ ...baseAuditEvent, repositoryId: 'repo-2' }]);
    const ruleSnapshot = structuredClone(baseRule);
    const inventorySnapshot = structuredClone(brokenInventory);

    const first = verifySuppressionWithAuditReadback(
      baseRule,
      baseCandidate,
      baseRule.startsAt,
      brokenInventory,
    );
    expect(first).toMatchObject({
      status: 'audit_inconsistent',
      active: false,
      auditEventId: null,
    });

    // Inputs are unchanged after refused verification.
    expect(baseRule).toEqual(ruleSnapshot);
    expect(brokenInventory).toEqual(inventorySnapshot);

    // Corrected inventory verifies cleanly.
    const second = verifySuppressionWithAuditReadback(
      baseRule,
      baseCandidate,
      baseRule.startsAt,
      makeInventory(),
    );
    expect(second).toEqual({
      status: 'active',
      active: true,
      auditEventId: 'audit-1',
      reason: 'verified_active_match',
    });
  });

  it('fails closed on invalid rule inputs or sub-millisecond timestamps', () => {
    const inventory = makeInventory();
    expect(() =>
      verifySuppressionWithAuditReadback(
        { ...baseRule, feedback: { ...baseFeedback, kind: 'override' } },
        baseCandidate,
        baseRule.startsAt,
        inventory,
      ),
    ).toThrow();
    expect(() =>
      verifySuppressionWithAuditReadback(
        baseRule,
        baseCandidate,
        '2026-01-01T01:00:00.0005Z',
        inventory,
      ),
    ).toThrow();
    expect(() =>
      verifySuppressionWithAuditReadback(baseRule, baseCandidate, 'not-a-timestamp', inventory),
    ).toThrow();
  });
});
