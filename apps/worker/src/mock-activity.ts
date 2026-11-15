import { Context } from '@temporalio/activity';
import { CancelledFailure } from '@temporalio/common';
import type { MockReviewExecutor } from './mock-execution.js';
import type { PreparedReview, ReviewWorkflowResult } from './types.js';

/** Temporal delivers activity cancellation through heartbeats, not the signal alone. */
export function createMockCompletionActivity(
  executor: MockReviewExecutor,
  current: () => Pick<Context, 'heartbeat' | 'cancellationSignal'> = () => Context.current(),
): (prepared: PreparedReview) => Promise<ReviewWorkflowResult> {
  return async (prepared) => {
    const context = current();
    const heartbeatFailed = new AbortController();
    context.heartbeat();
    const timer = setInterval(() => {
      try {
        context.heartbeat();
      } catch {
        heartbeatFailed.abort();
      }
    }, 500);
    timer.unref();
    try {
      const result = await executor.execute(
        prepared,
        AbortSignal.any([context.cancellationSignal, heartbeatFailed.signal]),
      );
      if (context.cancellationSignal.aborted)
        throw new CancelledFailure('Mock review activity cancelled');
      return result;
    } catch (error) {
      if (context.cancellationSignal.aborted)
        throw new CancelledFailure('Mock review activity cancelled');
      throw error;
    } finally {
      clearInterval(timer);
    }
  };
}
