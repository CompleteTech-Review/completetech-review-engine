import { proxyActivities, workflowInfo } from '@temporalio/workflow';
import type * as activities from './activities.js';
import type { ReviewWorkflowInput, ReviewWorkflowResult } from './types.js';

/** Prepare identity, then execute the configured activity or report the unconfigured path. */
export async function reviewWorkflow(input: ReviewWorkflowInput): Promise<ReviewWorkflowResult> {
  // Both activities must follow the trusted queue selected at workflow start.
  const taskQueue = workflowInfo().taskQueue;
  const { prepareReview } = proxyActivities<typeof activities>({
    taskQueue,
    startToCloseTimeout: '1 minute',
    retry: { maximumAttempts: 3 },
  });
  const { completeReview } = proxyActivities<typeof activities>({
    taskQueue,
    startToCloseTimeout: '1 minute',
    heartbeatTimeout: '5 seconds',
    retry: { maximumAttempts: 3 },
  });
  const prepared = await prepareReview(input);
  return completeReview(prepared);
}
