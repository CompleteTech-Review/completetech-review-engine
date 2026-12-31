// Compatibility entry for existing worker activities; ownership lives in the review runtime.
import { executeMockStage, executeObservedMockStage, type MockStageResult } from '@ctr/review';
import type { ReviewInput } from '@ctr/review';

export { executeMockStage, executeObservedMockStage, type MockStageResult } from '@ctr/review';

/** Run controlled stages sequentially under one shared timeout budget. */
export async function executeMockStageSequence(
  input: ReviewInput,
  timeoutMs: number,
  signal: AbortSignal,
  observed: boolean,
): Promise<MockStageResult> {
  const wallDeadline = Date.now() + timeoutMs;
  const monotonicDeadline = performance.now() + timeoutMs;
  const remainingMs = (): number =>
    Math.floor(Math.min(wallDeadline - Date.now(), monotonicDeadline - performance.now()));
  const stages = observed ? [executeMockStage, executeObservedMockStage] : [executeMockStage];
  let result: MockStageResult | undefined;
  const incomplete = (reason: 'cancelled' | 'deadline_exceeded'): MockStageResult => ({
    executionStatus: reason === 'cancelled' ? 'cancelled' : 'timed_out',
    decision: 'incomplete',
    headSha: input.headSha,
    evidence: { model: 'ctr-mock/heuristic-v1', reason },
  });
  for (const stage of stages) {
    if (signal.aborted) return incomplete('cancelled');
    const remaining = remainingMs();
    if (remaining < 1) return incomplete('deadline_exceeded');
    result = await stage(input, Math.min(remaining, 10000), signal);
    if (result.executionStatus !== 'completed') return result;
  }
  // A stage may settle after its deadline or after cancellation without honoring
  // the signal; never let that late completion publish a passing result.
  if (signal.aborted) return incomplete('cancelled');
  if (remainingMs() < 1) return incomplete('deadline_exceeded');
  return result!;
}
