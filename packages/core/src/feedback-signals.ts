import { z } from 'zod';
import type { FeedbackSignal } from './lifecycle-signals.js';

/**
 * Developer feedback captured about one published finding. The vocabulary matches the
 * `feedback_signals.signal` column, plus `suggestion_applied` and `override`.
 */
export const CapturedFeedbackKindSchema = z.enum([
  'resolve',
  'reopen',
  'suggestion_applied',
  'thumbs_up',
  'thumbs_down',
  'dismiss',
  'false_positive',
  'override',
]);
export type CapturedFeedbackKind = z.infer<typeof CapturedFeedbackKindSchema>;

/** Where the signal was observed. */
export const FeedbackSourceSchema = z.enum([
  'github_review_thread',
  'github_reaction',
  'github_suggestion',
  'github_review',
  'command',
  'api',
]);
export type FeedbackSource = z.infer<typeof FeedbackSourceSchema>;

/** Agents never give feedback on findings; only people, apps and the system do. */
export const FeedbackActorTypeSchema = z.enum(['user', 'github_app', 'system']);
export type FeedbackActorType = z.infer<typeof FeedbackActorTypeSchema>;

/**
 * One captured signal. `findingId` is required: a signal that cannot be linked to the
 * finding it is about is not captured. The agent is derived from the finding, never
 * copied onto the signal, so the attribution cannot drift.
 */
export const CapturedFeedbackSignalSchema = z
  .object({
    findingId: z.string().min(1).max(200),
    reviewRunId: z.string().min(1).max(200),
    kind: CapturedFeedbackKindSchema,
    source: FeedbackSourceSchema,
    actorType: FeedbackActorTypeSchema,
    actorId: z.string().min(1).max(200),
    reason: z.string().min(1).max(2000).optional(),
    occurredAt: z.string().datetime({ offset: true }),
    idempotencyKey: z.string().min(1).max(300),
  })
  .strict();
export type CapturedFeedbackSignal = z.infer<typeof CapturedFeedbackSignalSchema>;

/**
 * How each kind counts toward precision. `cleared` withdraws an earlier thread
 * resolution (a reopened thread is no longer evidence that the finding was accepted);
 * it does not withdraw verdicts from other signals. `neutral` is recorded but never
 * scored: `override` comes from a dismissed review, and a review may be dismissed as
 * stale after the code was fixed, so a dismissal does not show whether the finding
 * was wrong. It stays neutral until that polarity can be resolved.
 */
export type FeedbackPolarity = 'accepted' | 'rejected' | 'cleared' | 'neutral';
export const FEEDBACK_POLARITY: Readonly<Record<CapturedFeedbackKind, FeedbackPolarity>> =
  Object.freeze({
    resolve: 'accepted',
    suggestion_applied: 'accepted',
    thumbs_up: 'accepted',
    reopen: 'cleared',
    thumbs_down: 'rejected',
    dismiss: 'rejected',
    false_positive: 'rejected',
    override: 'neutral',
  });

const LIFECYCLE_FEEDBACK: Readonly<
  Record<CapturedFeedbackKind, FeedbackSignal['signal'] | undefined>
> = Object.freeze({
  resolve: 'resolve',
  suggestion_applied: 'resolve',
  reopen: 'reopen',
  dismiss: 'dismiss',
  false_positive: 'dismiss',
  thumbs_up: undefined,
  thumbs_down: undefined,
  override: undefined,
});

/**
 * The lifecycle transition a captured signal implies, if any. Reactions and overrides
 * are recorded for precision but do not move the finding lifecycle.
 */
export function lifecycleFeedbackFor(signalInput: unknown): FeedbackSignal | undefined {
  const signal = CapturedFeedbackSignalSchema.parse(signalInput);
  const lifecycleSignal = LIFECYCLE_FEEDBACK[signal.kind];
  if (lifecycleSignal === undefined) return undefined;
  return {
    signal: lifecycleSignal,
    actorType: signal.actorType,
    actorId: signal.actorId,
    ...(signal.reason === undefined ? {} : { reason: signal.reason }),
    occurredAt: signal.occurredAt,
  };
}
