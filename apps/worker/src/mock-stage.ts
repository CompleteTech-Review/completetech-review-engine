import { Worker } from 'node:worker_threads';
import type { MockReviewResult, DryRunPayload, ReviewInput } from '@ctr/review';

export interface MockStageResult {
  readonly executionStatus: 'completed' | 'failed' | 'cancelled' | 'timed_out';
  readonly decision: 'blocking' | 'non_blocking' | 'incomplete';
  readonly headSha: string;
  readonly evidence: {
    readonly model: 'ctr-mock/heuristic-v1';
    readonly reason?: 'execution_failed' | 'cancelled' | 'deadline_exceeded';
    readonly result?: MockReviewResult;
    readonly publication?: DryRunPayload;
  };
}

/** A fixed offline stage. Repository content is data, never executable host code. */
export function executeMockStage(
  input: ReviewInput,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<MockStageResult> {
  const failure = (executionStatus: 'failed' | 'cancelled' | 'timed_out'): MockStageResult => ({
    executionStatus,
    decision: 'incomplete',
    headSha: input.headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      reason:
        executionStatus === 'failed'
          ? 'execution_failed'
          : executionStatus === 'cancelled'
            ? 'cancelled'
            : 'deadline_exceeded',
    },
  });
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000)
    return Promise.resolve(failure('failed'));
  if (signal?.aborted) return Promise.resolve(failure('cancelled'));
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(
        new URL(
          import.meta.url.endsWith('.ts') ? './mock-stage-thread.ts' : './mock-stage-thread.js',
          import.meta.url,
        ),
        {
          workerData: input,
          execArgv: [],
          env: {},
          resourceLimits: { maxOldGenerationSizeMb: 256 },
        },
      );
    } catch {
      resolve(failure('failed'));
      return;
    }
    let settled = false;
    const finish = (result: MockStageResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      // A result is released only once this exact owned worker has terminated.
      void worker.terminate().then(
        () => resolve(result),
        () => resolve(failure('failed')),
      );
    };
    const aborted = (): void => finish(failure('cancelled'));
    const timer = setTimeout(() => finish(failure('timed_out')), timeoutMs);
    signal?.addEventListener('abort', aborted, { once: true });
    worker.on('error', () => finish(failure('failed')));
    worker.once('exit', () => finish(failure('failed')));
    worker.once(
      'message',
      (message: { result?: MockReviewResult; publication?: DryRunPayload }) => {
        // Thread code is fixed platform code. Check cross-boundary identity nonetheless.
        const result = message?.result;
        const publication = message?.publication;
        if (
          !result ||
          !publication ||
          result.headSha !== input.headSha ||
          result.tenantId !== input.tenantId ||
          result.repository !== input.repository ||
          result.pullRequestNumber !== input.pullRequestNumber ||
          publication.headSha !== input.headSha ||
          result.execution?.status !== 'completed' ||
          !['blocking', 'non_blocking', 'incomplete'].includes(result.decision?.outcome) ||
          publication.dryRun !== true
        ) {
          finish(failure('failed'));
          return;
        }
        finish({
          executionStatus: 'completed',
          decision: result.decision.outcome,
          headSha: input.headSha,
          evidence: { model: 'ctr-mock/heuristic-v1', result, publication },
        });
      },
    );
    if (signal?.aborted) aborted();
  });
}
