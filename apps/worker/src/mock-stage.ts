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
  for (const stage of stages) {
    if (signal.aborted)
      return {
        executionStatus: 'cancelled',
        decision: 'incomplete',
        headSha: input.headSha,
        evidence: { model: 'ctr-mock/heuristic-v1', reason: 'cancelled' },
      };
    const remaining = deadline - Date.now();
    if (remaining < 1)
      return {
        executionStatus: 'timed_out',
        decision: 'incomplete',
        headSha: input.headSha,
        evidence: { model: 'ctr-mock/heuristic-v1', reason: 'deadline_exceeded' },
      };
    result = await stage(input, Math.min(remaining, 10000), signal);
    if (result.executionStatus !== 'completed') return result;
  }
  return result!;
}
