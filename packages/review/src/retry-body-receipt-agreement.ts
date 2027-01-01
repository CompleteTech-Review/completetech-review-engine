import {
  planReviewRetryWithDelay,
  type PlanReviewRetryWithDelayInput,
} from './review-retry-delay-binding.js';
import type { ReviewRetryPlan } from './review-retry-plan.js';

export interface PlanReviewRetryWithExpectedBodyInput extends PlanReviewRetryWithDelayInput {
  /** Independently retained opaque body digest for the recorded review intent. */
  readonly expectedBodyDigest: string;
}

const validOpaqueText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/**
 * Internal offline check that wraps planReviewRetryWithDelay and requires any
 * returned accepted or completed receipt to match an independently supplied
 * opaque expected body digest using exact string equality.
 */
export function planReviewRetryWithExpectedBody(
  input: PlanReviewRetryWithExpectedBodyInput,
): ReviewRetryPlan {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid expected review body digest');
  }

  const expectedBodyDigest = input.expectedBodyDigest;
  if (!validOpaqueText(expectedBodyDigest)) {
    throw new Error('Invalid expected review body digest');
  }

  const update = input.update;
  const plan = planReviewRetryWithDelay({
    reviewKey: input.reviewKey,
    writeKey: input.writeKey,
    headSha: input.headSha,
    currentHeadSha: input.currentHeadSha,
    authorized: input.authorized,
    observation: input.observation,
    clock: input.clock,
    ...(update === undefined ? {} : { update }),
  });

  if (plan.action === 'return-receipt' && plan.receipt.bodyDigest !== expectedBodyDigest) {
    throw new Error('Mismatched review body digest in receipt');
  }

  return plan;
}
