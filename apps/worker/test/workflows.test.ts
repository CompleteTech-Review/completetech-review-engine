import { describe, expect, it, vi } from 'vitest';
import { reviewIdentity } from '../src/activities.js';
import { reviewWorkflow } from '../src/workflows.js';

// Execute the real activities in process; this tests workflow composition, not
// Temporal service transport or persisted workflow histories.
vi.mock('@temporalio/workflow', async () => {
  const activities = await import('../src/activities.js');
  return {
    proxyActivities: (options: { taskQueue: string }) => {
      if (options.taskQueue !== 'trusted-queue') throw new Error('wrong activity queue');
      return activities;
    },
    workflowInfo: () => ({ taskQueue: 'trusted-queue' }),
  };
});

describe('review workflow', () => {
  it('keeps the scaffold incomplete for the requested head', async () => {
    const input = {
      tenantId: 'tenant-1',
      repository: 'CompleteTech-Review/example',
      pullRequestNumber: 42,
      headSha: 'b'.repeat(40),
    };
    const result = await reviewWorkflow(input);

    expect(result).toEqual({
      reviewId: reviewIdentity(input),
      headSha: input.headSha,
      status: 'incomplete',
      reason: 'review_execution_not_configured',
    });
  });
});
