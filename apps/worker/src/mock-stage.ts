// Compatibility entry for existing worker activities; ownership lives in the review runtime.
import { executeMockStage, executeObservedMockStage, type MockStageResult } from '@ctr/review';
import type { ReviewInput } from '@ctr/review';

export { executeMockStage, executeObservedMockStage, type MockStageResult } from '@ctr/review';

/** Run controlled stages sequentially under one wall-clock budget. */
export async function executeMockStageSequence(
  input: ReviewInput,
  timeoutMs: number,
  signal: AbortSignal,
  observed: boolean,
): Promise<MockStageResult> {
  const deadline = Date.now() + timeoutMs;
  const stages = observed ? [executeMockStage, executeObservedMockStage] : [executeMockStage];
  let result: MockStageResult | undefined;
  let firstResult: MockStageResult | undefined;
  const incomplete = (reason: 'cancelled' | 'deadline_exceeded'): MockStageResult => ({
    executionStatus: reason === 'cancelled' ? 'cancelled' : 'timed_out',
    decision: 'incomplete',
    headSha: input.headSha,
    evidence: { model: 'ctr-mock/heuristic-v1', reason },
  });
  const failed = (): MockStageResult => ({
    executionStatus: 'failed',
    decision: 'incomplete',
    headSha: input.headSha,
    evidence: { model: 'ctr-mock/heuristic-v1', reason: 'execution_failed' },
  });
  const agrees = (first: MockStageResult, second: MockStageResult): boolean => {
    if (
      first.headSha !== input.headSha ||
      second.headSha !== input.headSha ||
      first.decision !== second.decision
    )
      return false;

    const firstReview = first.evidence.result;
    const secondReview = second.evidence.result;
    if (Boolean(firstReview) !== Boolean(secondReview)) return false;
    if (!firstReview || !secondReview) return true;

    return (
      firstReview.runId === secondReview.runId &&
      firstReview.tenantId === secondReview.tenantId &&
      firstReview.repository === secondReview.repository &&
      firstReview.pullRequestNumber === secondReview.pullRequestNumber &&
      firstReview.headSha === input.headSha &&
      secondReview.headSha === input.headSha &&
      firstReview.decision.outcome === first.decision &&
      secondReview.decision.outcome === second.decision &&
      firstReview.decision.blocking === (first.decision === 'blocking') &&
      secondReview.decision.blocking === (second.decision === 'blocking') &&
      firstReview.decision.outcome === secondReview.decision.outcome &&
      firstReview.decision.blocking === secondReview.decision.blocking
    );
  };
  for (const [index, stage] of stages.entries()) {
    if (signal.aborted) return incomplete('cancelled');
    const remaining = deadline - Date.now();
    if (remaining < 1) return incomplete('deadline_exceeded');
    result = await stage(input, Math.min(remaining, 10000), signal);
    if (result.executionStatus !== 'completed') return result;
    if (index === 0) firstResult = result;
  }
  // A stage may settle after its deadline or after cancellation without honoring
  // the signal; never let that late completion publish a passing result.
  if (signal.aborted) return incomplete('cancelled');
  if (deadline - Date.now() < 1) return incomplete('deadline_exceeded');
  if (observed && firstResult && result && !agrees(firstResult, result)) return failed();
  return result!;
}
