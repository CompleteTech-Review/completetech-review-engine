import { z } from 'zod';
import {
  FindingLifecycleSchema,
  InvalidFindingLifecycleTransitionError,
  ResolutionActorTypeSchema,
  startFindingLifecycle,
  transitionFindingLifecycle,
  type FindingLifecycle,
  type FindingLifecycleState,
  type ResolutionActorType,
} from './lifecycle.js';

const signalBase = {
  actorType: ResolutionActorTypeSchema,
  actorId: z.string().min(1),
  reason: z.string().min(1).optional(),
  occurredAt: z.string().datetime().optional(),
} as const;

export const PublicationSignalSchema = z
  .object({
    published: z.boolean(),
    ...signalBase,
  })
  .strict();
export type PublicationSignal = z.infer<typeof PublicationSignalSchema>;

export const ConsensusSignalSchema = z
  .object({
    outcome: z.enum(['accepted', 'rejected', 'inconclusive']),
    ...signalBase,
  })
  .strict();
export type ConsensusSignal = z.infer<typeof ConsensusSignalSchema>;

export const FeedbackSignalSchema = z
  .object({
    signal: z.enum(['resolve', 'dismiss', 'reopen']),
    ...signalBase,
  })
  .strict();
export type FeedbackSignal = z.infer<typeof FeedbackSignalSchema>;

function transition(
  lifecycle: FindingLifecycle,
  to: FindingLifecycleState,
  signal: {
    readonly actorType: ResolutionActorType;
    readonly actorId: string;
    readonly reason?: string | undefined;
    readonly occurredAt?: string | undefined;
  },
): FindingLifecycle {
  return transitionFindingLifecycle(lifecycle, {
    to,
    actorType: signal.actorType,
    actorId: signal.actorId,
    reason: signal.reason,
    occurredAt: signal.occurredAt,
  });
}

/**
 * Apply a publication result. A successful publication moves a confirmed finding to
 * published; a skipped/failed publication is a no-op. Verification, disputed, rejected
 * and resolved findings cannot be published and fail closed.
 */
export function applyPublicationSignal(
  lifecycleInput: unknown,
  signalInput: unknown,
): FindingLifecycle {
  const lifecycle = FindingLifecycleSchema.parse(lifecycleInput);
  const signal = PublicationSignalSchema.parse(signalInput);

  if (!signal.published || lifecycle.state === 'published') {
    return lifecycle;
  }
  if (lifecycle.state !== 'confirmed') {
    throw new InvalidFindingLifecycleTransitionError(lifecycle.state, 'published');
  }
  return transition(lifecycle, 'published', signal);
}

/**
 * Apply a consensus decision:
 * - accepted: verification/disputed -> confirmed; confirmed/published are no-ops;
 * - rejected: verification/disputed -> rejected; confirmed/published use the
 *   disputed -> rejected path; rejected is a no-op;
 * - inconclusive: verification/confirmed/published -> disputed; disputed is a no-op.
 */
export function applyConsensusSignal(
  lifecycleInput: unknown,
  signalInput: unknown,
): FindingLifecycle {
  const lifecycle = FindingLifecycleSchema.parse(lifecycleInput);
  const signal = ConsensusSignalSchema.parse(signalInput);

  switch (signal.outcome) {
    case 'accepted':
      if (lifecycle.state === 'verification' || lifecycle.state === 'disputed') {
        return transition(lifecycle, 'confirmed', signal);
      }
      if (lifecycle.state === 'confirmed' || lifecycle.state === 'published') {
        return lifecycle;
      }
      throw new InvalidFindingLifecycleTransitionError(lifecycle.state, 'confirmed');
    case 'rejected':
      if (lifecycle.state === 'verification' || lifecycle.state === 'disputed') {
        return transition(lifecycle, 'rejected', signal);
      }
      if (lifecycle.state === 'rejected') {
        return lifecycle;
      }
      if (lifecycle.state === 'confirmed' || lifecycle.state === 'published') {
        const disputed = transition(lifecycle, 'disputed', signal);
        return transition(disputed, 'rejected', signal);
      }
      throw new InvalidFindingLifecycleTransitionError(lifecycle.state, 'rejected');
    case 'inconclusive':
      if (
        lifecycle.state === 'verification' ||
        lifecycle.state === 'confirmed' ||
        lifecycle.state === 'published'
      ) {
        return transition(lifecycle, 'disputed', signal);
      }
      if (lifecycle.state === 'disputed') {
        return lifecycle;
      }
      throw new InvalidFindingLifecycleTransitionError(lifecycle.state, 'disputed');
  }

  throw new Error('unreachable consensus outcome');
}

/**
 * Apply developer feedback:
 * - resolve: confirmed/disputed/published/rejected -> resolved; resolved is a no-op;
 * - dismiss: verification/disputed -> rejected; confirmed/published use the
 *   disputed -> rejected path; rejected is a no-op;
 * - reopen: resolved/rejected starts a fresh detected lifecycle. The previous lifecycle
 *   is preserved by the caller as history.
 */
export function applyFeedbackSignal(
  lifecycleInput: unknown,
  signalInput: unknown,
): FindingLifecycle {
  const lifecycle = FindingLifecycleSchema.parse(lifecycleInput);
  const signal = FeedbackSignalSchema.parse(signalInput);

  switch (signal.signal) {
    case 'resolve':
      if (lifecycle.state === 'resolved') {
        return lifecycle;
      }
      if (
        lifecycle.state === 'confirmed' ||
        lifecycle.state === 'disputed' ||
        lifecycle.state === 'published' ||
        lifecycle.state === 'rejected'
      ) {
        return transition(lifecycle, 'resolved', signal);
      }
      throw new InvalidFindingLifecycleTransitionError(lifecycle.state, 'resolved');
    case 'dismiss':
      if (lifecycle.state === 'rejected') {
        return lifecycle;
      }
      if (lifecycle.state === 'verification' || lifecycle.state === 'disputed') {
        return transition(lifecycle, 'rejected', signal);
      }
      if (lifecycle.state === 'confirmed' || lifecycle.state === 'published') {
        const disputed = transition(lifecycle, 'disputed', signal);
        return transition(disputed, 'rejected', signal);
      }
      throw new InvalidFindingLifecycleTransitionError(lifecycle.state, 'rejected');
    case 'reopen':
      if (lifecycle.state === 'resolved' || lifecycle.state === 'rejected') {
        return startFindingLifecycle({
          findingId: lifecycle.findingId,
          actorType: signal.actorType,
          actorId: signal.actorId,
          occurredAt: signal.occurredAt,
        });
      }
      throw new InvalidFindingLifecycleTransitionError(lifecycle.state, 'detected');
  }

  throw new Error('unreachable feedback signal');
}
