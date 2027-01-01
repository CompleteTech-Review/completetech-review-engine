import { z } from 'zod';
import { CapturedFeedbackSignalSchema, FEEDBACK_POLARITY } from './feedback-signals.js';
import {
  createLearnedSuppression,
  matchLearnedSuppression,
  type LearnedSuppression,
} from './learned-suppression.js';

const identifier = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value.trim().length > 0, 'Identifier must not be blank');

// Date.parse compares milliseconds, so reject precision it would silently discard.
const timestamp = z
  .string()
  .datetime({ offset: true })
  .refine((value) => !/\.\d{4}/.test(value), 'Timestamp precision exceeds milliseconds');

const scopeSchema = z
  .object({
    tenantId: identifier,
    repositoryId: identifier,
    agentId: identifier,
    fingerprint: identifier,
  })
  .strict();

/**
 * One audit event record from a caller-supplied audit inventory.
 */
export const SuppressionAuditEventSchema = scopeSchema
  .extend({
    auditEventId: identifier,
    findingId: identifier,
    reviewRunId: identifier,
    feedbackIdempotencyKey: identifier,
    startsAt: timestamp,
    expiresAt: timestamp,
    revokedAt: timestamp.optional(),
  })
  .strict();
export type SuppressionAuditEvent = z.infer<typeof SuppressionAuditEventSchema>;

/**
 * One independently attributed feedback signal from a caller-supplied inventory.
 * Scope fields are carried alongside the signal so attribution cannot be borrowed
 * across tenants, repositories, agents or fingerprints.
 */
export const SuppressionFeedbackRecordSchema = scopeSchema
  .extend({
    signal: CapturedFeedbackSignalSchema.extend({ occurredAt: timestamp }).strict(),
  })
  .strict();
export type SuppressionFeedbackRecord = z.infer<typeof SuppressionFeedbackRecordSchema>;

/**
 * Separately supplied audit and feedback evidence for readback verification.
 */
export const SuppressionAuditInventorySchema = z
  .object({
    auditEvents: z.array(SuppressionAuditEventSchema),
    feedbackSignals: z.array(SuppressionFeedbackRecordSchema),
  })
  .strict();
export type SuppressionAuditInventory = z.infer<typeof SuppressionAuditInventorySchema>;

export type SuppressionAuditReadbackStatus =
  | 'active'
  | 'expired'
  | 'revoked'
  | 'not_yet_active'
  | 'scope_mismatch'
  | 'audit_missing'
  | 'audit_ambiguous'
  | 'audit_inconsistent'
  | 'feedback_missing'
  | 'feedback_ambiguous'
  | 'feedback_inconsistent';

export type SuppressionAuditReadbackResult =
  | {
      status: 'active';
      active: true;
      auditEventId: string;
      reason: 'verified_active_match';
    }
  | {
      status: Exclude<SuppressionAuditReadbackStatus, 'active'>;
      active: false;
      auditEventId: null;
      reason: string;
    };

function denied(
  status: Exclude<SuppressionAuditReadbackStatus, 'active'>,
  reason: string,
): SuppressionAuditReadbackResult {
  return { status, active: false, auditEventId: null, reason };
}

function sameScope(
  a: { tenantId: string; repositoryId: string; agentId: string; fingerprint: string },
  b: { tenantId: string; repositoryId: string; agentId: string; fingerprint: string },
): boolean {
  return (
    a.tenantId === b.tenantId &&
    a.repositoryId === b.repositoryId &&
    a.agentId === b.agentId &&
    a.fingerprint === b.fingerprint
  );
}

function checkAuditEventConsistency(
  record: LearnedSuppression,
  event: SuppressionAuditEvent,
): { ok: true; effectiveRevokedAt: string | undefined } | { ok: false; reason: string } {
  if (!sameScope(record, event)) {
    return { ok: false, reason: 'Audit event scope does not match suppression rule' };
  }
  if (event.findingId !== record.findingId || event.reviewRunId !== record.reviewRunId) {
    return { ok: false, reason: 'Audit event finding or review run does not match rule' };
  }
  if (event.feedbackIdempotencyKey !== record.feedback.idempotencyKey) {
    return { ok: false, reason: 'Audit event feedback idempotency key does not match rule' };
  }

  const recordStartsAt = Date.parse(record.startsAt);
  const recordExpiresAt = Date.parse(record.expiresAt);
  const eventStartsAt = Date.parse(event.startsAt);
  const eventExpiresAt = Date.parse(event.expiresAt);
  if (
    !Number.isFinite(eventStartsAt) ||
    !Number.isFinite(eventExpiresAt) ||
    eventStartsAt >= eventExpiresAt
  ) {
    return { ok: false, reason: 'Audit event interval is invalid' };
  }
  if (eventStartsAt !== recordStartsAt || eventExpiresAt !== recordExpiresAt) {
    return { ok: false, reason: 'Audit event authorized interval does not match rule' };
  }

  if (event.revokedAt !== undefined) {
    const eventRevokedAt = Date.parse(event.revokedAt);
    if (!Number.isFinite(eventRevokedAt) || eventRevokedAt < eventStartsAt) {
      return { ok: false, reason: 'Audit event revocation time is invalid' };
    }
    if (record.revokedAt !== undefined && Date.parse(record.revokedAt) !== eventRevokedAt) {
      return { ok: false, reason: 'Audit event revocation time disagrees with rule' };
    }
    return { ok: true, effectiveRevokedAt: event.revokedAt };
  }

  if (record.revokedAt !== undefined) {
    return { ok: false, reason: 'Rule claims revocation absent from audit event' };
  }

  return { ok: true, effectiveRevokedAt: undefined };
}

function checkFeedbackConsistency(
  record: LearnedSuppression,
  entry: SuppressionFeedbackRecord,
): { ok: true } | { ok: false; reason: string } {
  if (!sameScope(record, entry)) {
    return { ok: false, reason: 'Feedback attribution scope does not match suppression rule' };
  }
  if (FEEDBACK_POLARITY[entry.signal.kind] !== 'rejected') {
    return { ok: false, reason: 'Feedback signal polarity is not rejected' };
  }

  const expected = record.feedback;
  const actual = entry.signal;
  if (
    actual.findingId !== record.findingId ||
    actual.reviewRunId !== record.reviewRunId ||
    actual.findingId !== expected.findingId ||
    actual.reviewRunId !== expected.reviewRunId ||
    actual.kind !== expected.kind ||
    actual.source !== expected.source ||
    actual.actorType !== expected.actorType ||
    actual.actorId !== expected.actorId ||
    actual.reason !== expected.reason ||
    actual.idempotencyKey !== expected.idempotencyKey ||
    Date.parse(actual.occurredAt) !== Date.parse(expected.occurredAt)
  ) {
    return { ok: false, reason: 'Feedback signal details do not match suppression rule' };
  }

  return { ok: true };
}

/**
 * Pure readback verification wrapping `createLearnedSuppression` and
 * `matchLearnedSuppression` against a separately supplied audit inventory.
 *
 * Returns an active audit reference only when there is one unambiguous matching
 * audit event, one unambiguous matching rejected feedback signal with the same
 * finding, run, tenant, repository, agent and fingerprint, an authorized interval
 * covering `atInput`, and no effective revocation at or before `atInput`.
 *
 * Absent or inconsistent audit/feedback evidence is reported separately from a
 * valid rule that is expired, revoked, not yet active, or outside the candidate scope.
 */
export function verifySuppressionWithAuditReadback(
  recordInput: unknown,
  candidateInput: unknown,
  atInput: unknown,
  inventoryInput: unknown,
): SuppressionAuditReadbackResult {
  const record = createLearnedSuppression(recordInput);
  const candidate = scopeSchema.parse(candidateInput);
  const atTimestamp = timestamp.parse(atInput);
  const atMs = Date.parse(atTimestamp);
  if (!Number.isFinite(atMs)) throw new Error('Invalid evaluation time');
  const inventory = SuppressionAuditInventorySchema.parse(inventoryInput);

  const matchingAuditEvents = inventory.auditEvents.filter(
    (event) => event.auditEventId === record.auditEventId,
  );
  if (matchingAuditEvents.length === 0) {
    return denied('audit_missing', 'No audit event found for suppression auditEventId');
  }
  if (matchingAuditEvents.length > 1) {
    return denied('audit_ambiguous', 'Multiple audit events share suppression auditEventId');
  }
  const [auditEvent] = matchingAuditEvents;
  if (auditEvent === undefined) {
    return denied('audit_missing', 'No audit event found for suppression auditEventId');
  }

  const auditCheck = checkAuditEventConsistency(record, auditEvent);
  if (!auditCheck.ok) {
    return denied('audit_inconsistent', auditCheck.reason);
  }

  const matchingFeedback = inventory.feedbackSignals.filter(
    (entry) => entry.signal.idempotencyKey === record.feedback.idempotencyKey,
  );
  if (matchingFeedback.length === 0) {
    return denied('feedback_missing', 'No feedback signal found for suppression idempotencyKey');
  }
  if (matchingFeedback.length > 1) {
    return denied('feedback_ambiguous', 'Multiple feedback signals share idempotencyKey');
  }
  const [feedbackEntry] = matchingFeedback;
  if (feedbackEntry === undefined) {
    return denied('feedback_missing', 'No feedback signal found for suppression idempotencyKey');
  }

  const feedbackCheck = checkFeedbackConsistency(record, feedbackEntry);
  if (!feedbackCheck.ok) {
    return denied('feedback_inconsistent', feedbackCheck.reason);
  }

  const effectiveRecord =
    auditCheck.effectiveRevokedAt === undefined || record.revokedAt !== undefined
      ? record
      : createLearnedSuppression({ ...record, revokedAt: auditCheck.effectiveRevokedAt });

  const matchedAuditId = matchLearnedSuppression(effectiveRecord, candidate, atTimestamp);
  if (matchedAuditId !== null) {
    return {
      status: 'active',
      active: true,
      auditEventId: matchedAuditId,
      reason: 'verified_active_match',
    };
  }

  if (!sameScope(effectiveRecord, candidate)) {
    return denied('scope_mismatch', 'Candidate scope does not match verified suppression rule');
  }

  const startsAtMs = Date.parse(effectiveRecord.startsAt);
  const expiresAtMs = Date.parse(effectiveRecord.expiresAt);
  const revokedAtMs =
    effectiveRecord.revokedAt === undefined ? undefined : Date.parse(effectiveRecord.revokedAt);

  if (atMs < startsAtMs) {
    return denied('not_yet_active', 'Evaluation time is before suppression startsAt');
  }
  if (revokedAtMs !== undefined && revokedAtMs < expiresAtMs && atMs >= revokedAtMs) {
    return denied('revoked', 'Suppression rule was revoked at or before evaluation time');
  }
  if (atMs >= expiresAtMs) {
    return denied('expired', 'Suppression rule is valid but expired at evaluation time');
  }

  return denied('audit_inconsistent', 'Suppression rule did not match evaluation criteria');
}
