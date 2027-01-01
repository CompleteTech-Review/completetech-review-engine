import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import type { MockReviewResult, ReviewInput } from './types.js';
import type { DryRunPayload } from './publisher.js';
import type { MockFindingObservation } from './mock-gateway.js';

export interface MockStageResult {
  readonly executionStatus: 'completed' | 'failed' | 'cancelled' | 'timed_out';
  readonly decision: 'blocking' | 'non_blocking' | 'incomplete';
  readonly headSha: string;
  readonly evidence: {
    readonly model: 'ctr-mock/heuristic-v1';
    readonly reason?: 'execution_failed' | 'cancelled' | 'deadline_exceeded';
    readonly result?: MockReviewResult;
    readonly publication?: DryRunPayload;
    readonly observations?: readonly MockFindingObservation[];
  };
}

/** Copy bounded plain data once, so later caller mutation cannot retarget a run. */
function snapshotInput(input: ReviewInput): ReviewInput {
  let nodes = 0;
  let bytes = 0;
  function copy(value: unknown, depth: number): unknown {
    if (++nodes > 100_000 || depth > 32) throw new TypeError('invalid mock stage input');
    if (typeof value === 'string') {
      bytes += Buffer.byteLength(value);
      if (bytes > 20 * 1024 * 1024) throw new TypeError('invalid mock stage input');
      return value;
    }
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'object' || value === null)
      throw new TypeError('invalid mock stage input');
    const prototype: unknown = Object.getPrototypeOf(value);
    if (
      Array.isArray(value)
        ? prototype !== Array.prototype
        : prototype !== Object.prototype && prototype !== null
    )
      throw new TypeError('invalid mock stage input');
    const keys = Object.keys(value);
    if (keys.length > 100_000 || (Array.isArray(value) && keys.length !== value.length))
      throw new TypeError('invalid mock stage input');
    const result: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
    for (const key of keys) {
      bytes += Buffer.byteLength(key);
      if (bytes > 20 * 1024 * 1024) throw new TypeError('invalid mock stage input');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) throw new TypeError('invalid mock stage input');
      if (Array.isArray(result)) {
        if (!/^(0|[1-9][0-9]*)$/.test(key)) throw new TypeError('invalid mock stage input');
        result[Number(key)] = copy(descriptor.value, depth + 1);
      } else {
        Object.defineProperty(result, key, {
          value: descriptor.value === undefined ? undefined : copy(descriptor.value, depth + 1),
          enumerable: true,
        });
      }
    }
    return result;
  }
  return copy(input, 0) as ReviewInput;
}

/**
 * Execute fixed offline platform code in an owned bounded thread. Repository content
 * is data, never executable host code. No caller-supplied worker or command is accepted.
 * The returned promise settles only after the exact owned thread has terminated.
 */
export function executeMockStage(
  input: ReviewInput,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<MockStageResult> {
  return executeStage(input, timeoutMs, signal, false);
}

/** Run the same bounded worker with explicit producer observations. */
export function executeObservedMockStage(
  input: ReviewInput,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<MockStageResult> {
  return executeStage(input, timeoutMs, signal, true);
}

function executeStage(
  input: ReviewInput,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  observed: boolean,
): Promise<MockStageResult> {
  let snapshot: ReviewInput;
  let headSha = '';
  const failure = (executionStatus: 'failed' | 'cancelled' | 'timed_out'): MockStageResult => ({
    executionStatus,
    decision: 'incomplete',
    headSha,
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
  try {
    snapshot = snapshotInput(input);
    if (typeof snapshot?.headSha === 'string') headSha = snapshot.headSha;
  } catch {
    return Promise.resolve(failure('failed'));
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000)
    return Promise.resolve(failure('failed'));
  if (signal?.aborted) return Promise.resolve(failure('cancelled'));
  return new Promise((resolve) => {
    const startedAt = performance.now();
    let worker: Worker;
    try {
      worker = new Worker(
        new URL(
          import.meta.url.endsWith('.ts')
            ? './bounded-mock-stage-thread.ts'
            : './bounded-mock-stage-thread.js',
          import.meta.url,
        ),
        {
          workerData: observed ? { mode: 'observed-mock-v1', input: snapshot } : snapshot,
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
    let expired = false;
    const hasExpired = (): boolean => expired || !(performance.now() - startedAt < timeoutMs);
    const finish = (result: MockStageResult): void => {
      if (settled) return;
      settled = true;

      // A result is released only once this exact owned worker has terminated.
      void worker.terminate().then(
        () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', aborted);
          if (signal?.aborted) {
            resolve(failure('cancelled'));
            return;
          }
          // Recheck the monotonic deadline after termination so a delayed timer
          // callback cannot let a late completion publish a passing result.
          if (hasExpired()) {
            expired = true;
            resolve(failure('timed_out'));
            return;
          }
          resolve(result);
        },
        () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', aborted);
          resolve(failure('failed'));
        },
      );
    };
    const aborted = (): void => finish(failure('cancelled'));
    const timer = setTimeout(() => {
      expired = true;
      finish(failure('timed_out'));
    }, timeoutMs);
    signal?.addEventListener('abort', aborted, { once: true });
    worker.on('error', () => finish(failure('failed')));
    worker.once('exit', () => finish(failure('failed')));
    worker.once(
      'message',
      (message: {
        result?: MockReviewResult;
        publication?: DryRunPayload;
        observations?: readonly MockFindingObservation[];
      }) => {
        // Thread code is fixed platform code. Check cross-boundary identity nonetheless.
        const result = message?.result;
        const publication = message?.publication;
        if (
          !result ||
          !publication ||
          result.headSha !== snapshot.headSha ||
          result.tenantId !== snapshot.tenantId ||
          result.repository !== snapshot.repository ||
          result.pullRequestNumber !== snapshot.pullRequestNumber ||
          publication.headSha !== snapshot.headSha ||
          result.execution?.status !== 'completed' ||
          !['blocking', 'non_blocking', 'incomplete'].includes(result.decision?.outcome) ||
          publication.dryRun !== true ||
          (observed &&
            (!Array.isArray(message.observations) ||
              message.observations.length !== result.findings.length ||
              message.observations.some(
                (observation, index) => observation?.finding?.id !== result.findings[index]?.id,
              )))
        ) {
          finish(failure('failed'));
          return;
        }
        finish({
          executionStatus: 'completed',
          decision: result.decision.outcome,
          headSha,
          evidence: {
            model: 'ctr-mock/heuristic-v1',
            result,
            publication,
            ...(observed ? { observations: message.observations! } : {}),
          },
        });
      },
    );
    if (signal?.aborted) aborted();
  });
}
