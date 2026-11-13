import { proxyActivities } from '@temporalio/workflow';
import type * as activities from './activities.js';
import type { ReviewWorkflowInput, ReviewWorkflowResult } from './types.js';

const { prepareReview } = proxyActivities<typeof activities>({
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 3 },
});

const { completeReview } = proxyActivities<typeof activities>({
  startToCloseTimeout: '1 minute',
  heartbeatTimeout: '5 seconds',
  retry: { maximumAttempts: 3 },
});

/** Prepare identity, then execute the configured activity or report the unconfigured path. */
export async function reviewWorkflow(input: ReviewWorkflowInput): Promise<ReviewWorkflowResult> {
  const prepared = await prepareReview(input);
  return completeReview(prepared);
}
