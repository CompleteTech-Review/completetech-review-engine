import { z } from 'zod';
import { AgentDecisionSchema } from './decision.js';
import { ReviewRunStateSchema } from './review-run.js';
import { mapWorkflowStateToCheck, type ReviewFailureMode } from './state-mapping.js';

const noncompletionShapes = [
  z.strictObject({
    status: ReviewRunStateSchema.extract(['failed']),
    decision: z.literal('incomplete'),
    reason: z.enum(['execution_failed', 'execution_timed_out']),
  }),
  z.strictObject({
    status: ReviewRunStateSchema.extract(['blocked']),
    decision: z.literal('incomplete'),
    reason: z.literal('execution_incomplete'),
  }),
  z.strictObject({
    status: ReviewRunStateSchema.extract(['cancelled']),
    decision: z.literal('incomplete'),
    reason: z.literal('execution_cancelled'),
  }),
] as const;

const ReviewRunNoncompletionSchema = z.discriminatedUnion('status', noncompletionShapes);

/** A status and decision for the supported review run lifecycle, without a receipt. */
export const ReviewRunLifecycleSchema = z
  .discriminatedUnion('status', [
    z.strictObject({
      status: ReviewRunStateSchema.extract(['admitted', 'queued', 'running']),
      decision: z.null(),
      reason: z.null(),
    }),
    z.strictObject({
      status: ReviewRunStateSchema.extract(['completed']),
      decision: AgentDecisionSchema.shape.outcome,
      reason: z.null(),
    }),
    ...noncompletionShapes,
  ])
  .readonly();

export type ReviewRunLifecycle = z.infer<typeof ReviewRunLifecycleSchema>;
type LifecycleStatus = ReviewRunLifecycle['status'];

const allowedTransitions: Record<LifecycleStatus, readonly LifecycleStatus[]> = {
  admitted: ['queued', 'running', 'failed', 'cancelled'],
  queued: ['running', 'failed', 'cancelled'],
  running: ['completed', 'failed', 'blocked', 'cancelled'],
  completed: [],
  failed: [],
  blocked: [],
  cancelled: [],
};

export class InvalidReviewRunTransitionError extends Error {
  constructor(
    readonly from: LifecycleStatus,
    readonly to: LifecycleStatus,
  ) {
    super(`cannot transition review run from ${from} to ${to}`);
    this.name = 'InvalidReviewRunTransitionError';
  }
}

/**
 * Check a proposed forward transition or an exact replay and return a frozen value.
 * The caller supplies plain data for the same run and validates the evidence for a
 * proposed outcome. The current value must come from the caller's serialized write
 * path for the first terminal outcome to remain canonical across writers.
 */
export function transitionReviewRun(
  currentValue: unknown,
  proposedValue: unknown,
): ReviewRunLifecycle {
  const current = ReviewRunLifecycleSchema.parse(currentValue);
  const proposed = ReviewRunLifecycleSchema.parse(proposedValue);
  if (
    current.status === proposed.status &&
    current.decision === proposed.decision &&
    current.reason === proposed.reason
  ) {
    return current;
  }
  if (!allowedTransitions[current.status].includes(proposed.status)) {
    throw new InvalidReviewRunTransitionError(current.status, proposed.status);
  }
  return proposed;
}

/** Project only review noncompletion. Completed evaluations need their own policy input. */
export function mapReviewRunNoncompletionToCheck(value: unknown, failureMode?: ReviewFailureMode) {
  const { status } = ReviewRunNoncompletionSchema.parse(value);
  return mapWorkflowStateToCheck({
    state: status === 'failed' ? 'failed' : 'incomplete',
    failureMode,
    mandatoryAgentAffected: true,
  });
}
