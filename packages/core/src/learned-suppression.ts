import { z } from 'zod';
import { CapturedFeedbackSignalSchema, FEEDBACK_POLARITY } from './feedback-signals.js';

const identifier = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value.trim().length > 0);
// Date.parse compares milliseconds, so reject precision it would silently discard.
const timestamp = z
  .string()
  .datetime({ offset: true })
  .refine((value) => !/\.\d{4}/.test(value), 'Timestamp precision exceeds milliseconds');
const scope = z
  .object({
    tenantId: identifier,
    repositoryId: identifier,
    agentId: identifier,
    fingerprint: identifier,
  })
  .strict();

const learnedSuppressionSchema = scope
  .extend({
    findingId: identifier,
    reviewRunId: identifier,
    feedback: CapturedFeedbackSignalSchema.extend({ occurredAt: timestamp }),
    auditEventId: identifier,
    startsAt: timestamp,
    expiresAt: timestamp,
    revokedAt: timestamp.optional(),
  })
  .strict()
  .superRefine((record, ctx) => {
    const feedbackAt = Date.parse(record.feedback.occurredAt);
    const startsAt = Date.parse(record.startsAt);
    const expiresAt = Date.parse(record.expiresAt);
    if (
      FEEDBACK_POLARITY[record.feedback.kind] !== 'rejected' ||
      record.feedback.findingId !== record.findingId ||
      record.feedback.reviewRunId !== record.reviewRunId ||
      !Number.isFinite(feedbackAt) ||
      !Number.isFinite(startsAt) ||
      !Number.isFinite(expiresAt) ||
      feedbackAt > startsAt ||
      startsAt >= expiresAt ||
      (record.revokedAt !== undefined &&
        (!Number.isFinite(Date.parse(record.revokedAt)) || Date.parse(record.revokedAt) < startsAt))
    ) {
      ctx.addIssue({ code: 'custom', message: 'Invalid suppression provenance or interval' });
    }
  });

export type LearnedSuppression = z.infer<typeof learnedSuppressionSchema>;

/** Validate a caller-selected rule. The caller must persist its audit and verify provenance. */
export function createLearnedSuppression(input: unknown): LearnedSuppression {
  return learnedSuppressionSchema.parse(input);
}

/** Return the audit reference only for an active, exactly scoped rule. */
export function matchLearnedSuppression(
  recordInput: unknown,
  candidateInput: unknown,
  atInput: unknown,
): string | null {
  const record = learnedSuppressionSchema.parse(recordInput);
  const candidate = scope.parse(candidateInput);
  const at = Date.parse(timestamp.parse(atInput));
  if (!Number.isFinite(at)) throw new Error('Invalid evaluation time');
  return at >= Date.parse(record.startsAt) &&
    at < Date.parse(record.expiresAt) &&
    (record.revokedAt === undefined || at < Date.parse(record.revokedAt)) &&
    record.tenantId === candidate.tenantId &&
    record.repositoryId === candidate.repositoryId &&
    record.agentId === candidate.agentId &&
    record.fingerprint === candidate.fingerprint
    ? record.auditEventId
    : null;
}
