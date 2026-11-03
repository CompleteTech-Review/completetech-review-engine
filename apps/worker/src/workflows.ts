import { proxyActivities } from '@temporalio/workflow';
import type * as activities from './activities.js';
import type { ReviewWorkflowInput, ReviewWorkflowResult } from './types.js';

const { prepareReview, completeReview } = proxyActivities<typeof activities>({
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 3 },
});

/** M0 review workflow: admit a run and complete it through activities. */
export async function reviewWorkflow(input: ReviewWorkflowInput): Promise<ReviewWorkflowResult> {
  const prepared = await prepareReview(input);
  return completeReview(prepared);
}
