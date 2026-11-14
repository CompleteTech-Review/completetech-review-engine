import { createHash } from 'node:crypto';
import type { PreparedReview, ReviewWorkflowInput, ReviewWorkflowResult } from './types.js';

/**
 * Build the immutable identity of a review.
 *
 * The review id is derived from tenant, repository, PR and head SHA so that a
 * redelivered webhook for the same commit converges on the same run instead of
 * creating a second review.
 */
export function reviewIdentity(input: ReviewWorkflowInput): string {
  const key = [
    input.tenantId,
    input.repository.toLowerCase(),
    String(input.pullRequestNumber),
    input.headSha,
  ].join(':');
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

export async function prepareReview(input: ReviewWorkflowInput): Promise<PreparedReview> {
  return {
    reviewId: reviewIdentity(input),
    headSha: input.headSha,
    agentCount: 0,
    ...(input.persistedRunId === undefined
      ? {}
      : {
          persisted: {
            runId: input.persistedRunId,
            tenantId: input.tenantId,
            repository: input.repository,
            pullRequestNumber: input.pullRequestNumber,
            headSha: input.headSha,
          },
        }),
  };
}

/** Finish the scaffold without claiming that a review was executed. */
export async function completeReview(prepared: PreparedReview): Promise<ReviewWorkflowResult> {
  return {
    reviewId: prepared.reviewId,
    headSha: prepared.headSha,
    status: 'incomplete',
    reason: 'review_execution_not_configured',
  };
}
