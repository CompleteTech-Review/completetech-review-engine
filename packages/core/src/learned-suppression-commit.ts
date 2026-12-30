import { z } from 'zod';
import { CapturedFeedbackSignalSchema, FEEDBACK_POLARITY } from './feedback-signals.js';
import { createLearnedSuppression, type LearnedSuppression } from './learned-suppression.js';

const identifier = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z
  .object({
    tenantId: identifier,
    repositoryId: identifier,
    agentId: identifier,
    fingerprint: identifier,
  })
  .strict();

const feedbackRecordSchema = z
  .object({
    tenantId: identifier,
    repositoryId: identifier,
    signal: CapturedFeedbackSignalSchema,
  })
  .strict();

const findingRecordSchema = z
  .object({
    tenantId: identifier,
    repositoryId: identifier,
    findingId: identifier,
    reviewRunId: identifier,
    agentId: identifier,
    fingerprint: identifier,
  })
  .strict();

const selectionSchema = z
  .object({
    scope: scopeSchema,
    findingId: identifier,
    reviewRunId: identifier,
    feedbackIdempotencyKey: identifier,
    auditEventId: identifier,
    startsAt: z.string(),
    expiresAt: z.string(),
  })
  .strict();

export type LearnedSuppressionAuditSummary = Readonly<{
  eventId: string;
  action: 'learned_suppression_committed';
  tenantId: string;
  repositoryId: string;
  findingId: string;
  reviewRunId: string;
  feedbackIdempotencyKey: string;
  agentId: string;
  fingerprint: string;
}>;

export type LearnedSuppressionAtomicRecorder = (input: {
  suppression: LearnedSuppression;
  audit: LearnedSuppressionAuditSummary;
}) => Promise<'committed' | 'replayed' | 'conflict'>;

export type LearnedSuppressionCommitResult =
  | { status: 'committed' | 'replayed'; suppression: LearnedSuppression }
  | { status: 'conflict' | 'unavailable' };

/**
 * Commit a caller-selected rejection as one atomic rule and audit operation.
 * Trust in the supplied records and their repository binding belongs to the caller.
 */
export async function commitLearnedSuppression(input: {
  feedbackRecord: unknown;
  findingRecord: unknown;
  selection: unknown;
  recordAtomically: LearnedSuppressionAtomicRecorder;
}): Promise<LearnedSuppressionCommitResult> {
  const feedbackResult = feedbackRecordSchema.safeParse(input.feedbackRecord);
  const findingResult = findingRecordSchema.safeParse(input.findingRecord);
  const selectionResult = selectionSchema.safeParse(input.selection);
  if (!feedbackResult.success || !findingResult.success || !selectionResult.success)
    return { status: 'conflict' };

  const feedback = feedbackResult.data;
  const finding = findingResult.data;
  const selection = selectionResult.data;
  const signal = feedback.signal;
  if (
    FEEDBACK_POLARITY[signal.kind] !== 'rejected' ||
    feedback.tenantId !== finding.tenantId ||
    feedback.repositoryId !== finding.repositoryId ||
    selection.scope.tenantId !== finding.tenantId ||
    selection.scope.repositoryId !== finding.repositoryId ||
    selection.scope.agentId !== finding.agentId ||
    selection.scope.fingerprint !== finding.fingerprint ||
    selection.findingId !== finding.findingId ||
    selection.reviewRunId !== finding.reviewRunId ||
    signal.findingId !== finding.findingId ||
    signal.reviewRunId !== finding.reviewRunId ||
    selection.feedbackIdempotencyKey !== signal.idempotencyKey
  ) {
    return { status: 'conflict' };
  }

  let suppression: LearnedSuppression;
  try {
    suppression = createLearnedSuppression({
      ...selection.scope,
      findingId: finding.findingId,
      reviewRunId: finding.reviewRunId,
      feedback: signal,
      auditEventId: selection.auditEventId,
      startsAt: selection.startsAt,
      expiresAt: selection.expiresAt,
    });
  } catch {
    return { status: 'conflict' };
  }

  const audit: LearnedSuppressionAuditSummary = Object.freeze({
    eventId: selection.auditEventId,
    action: 'learned_suppression_committed',
    tenantId: finding.tenantId,
    repositoryId: finding.repositoryId,
    findingId: finding.findingId,
    reviewRunId: finding.reviewRunId,
    feedbackIdempotencyKey: signal.idempotencyKey,
    agentId: finding.agentId,
    fingerprint: finding.fingerprint,
  });
  try {
    const status = await input.recordAtomically({ suppression, audit });
    return status === 'committed' || status === 'replayed'
      ? { status, suppression }
      : { status: 'conflict' };
  } catch {
    return { status: 'unavailable' };
  }
}
