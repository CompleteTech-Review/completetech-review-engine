import type * as Database from '@ctr/db';
import type * as Review from '@ctr/review';
import type {
  ReviewExecutionOutcome,
  ReviewExecutionReceipt,
  ReviewExecutionRequest,
  ReviewExecutionSnapshot,
  TenantDatabase,
} from '@ctr/db';
import type { MockStageResult, ReviewInput } from '@ctr/review';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';

// Unit seam only: real PostgreSQL commit/rollback, row locks, triggers and RLS
// evidence lives in packages/db/test/review-execution-store.test.ts.
// Stage promises are controlled so executeMockStageSequence and outcome
// conversion inside createMockReviewExecutor remain completely real.
const seam = vi.hoisted(() => ({ run: vi.fn() }));
const stages = vi.hoisted(() => ({
  fixed:
    vi.fn<
      (input: ReviewInput, timeoutMs: number, signal?: AbortSignal) => Promise<MockStageResult>
    >(),
  observed:
    vi.fn<
      (input: ReviewInput, timeoutMs: number, signal?: AbortSignal) => Promise<MockStageResult>
    >(),
}));

vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openReviewExecutionStore: () => ({ run: seam.run }),
}));

vi.mock('@ctr/review', async (importOriginal) => ({
  ...(await importOriginal<typeof Review>()),
  executeMockStage: stages.fixed,
  executeObservedMockStage: stages.observed,
}));

const tenantId = '00000000-0000-4000-8000-000000000001';
const runId = '00000000-0000-4000-8000-000000000002';
const headSha = 'a'.repeat(40);
const environment: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: 'postgres://tenant:secret-canary@127.0.0.1/database',
  CTR_MOCK_TENANT_ID: tenantId,
  CTR_MOCK_TIMEOUT_MS: '1000',
};
const binding = {
  tenantId,
  repository: 'CompleteTech-Review/sandbox',
  pullRequestNumber: 7,
  headSha,
  persistedRunId: runId,
};
const snapshot: ReviewExecutionSnapshot = {
  tenantId,
  repository: binding.repository,
  pullRequestNumber: binding.pullRequestNumber,
  headSha,
  files: [{ path: 'safe.txt', content: 'plain input\n' }],
  sourceFiles: [],
};
const database = {} as TenantDatabase;
const observedBinding = {} as never;

function configuration() {
  return readMockWorkerConfiguration(environment)!;
}

function receipt(outcome: ReviewExecutionOutcome, replayed = false): ReviewExecutionReceipt {
  return {
    runId,
    headSha,
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome,
    replayed,
  };
}

function completedStage(marker: string, withObservations = false): MockStageResult {
  return {
    executionStatus: 'completed',
    decision: 'non_blocking',
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      result: { marker } as unknown as NonNullable<MockStageResult['evidence']['result']>,
      publication: {
        dryRun: true,
        headSha,
        marker,
        writes: [],
      } as unknown as NonNullable<MockStageResult['evidence']['publication']>,
      ...(withObservations
        ? {
            observations: [{ finding: { id: `obs-${marker}` } }] as unknown as NonNullable<
              MockStageResult['evidence']['observations']
            >,
          }
        : {}),
    },
  };
}

function failedStage(): MockStageResult {
  return {
    executionStatus: 'failed',
    decision: 'incomplete',
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      reason: 'execution_failed',
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  seam.run.mockReset();
  stages.fixed.mockReset();
  stages.observed.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('observed two-stage failures through createMockReviewExecutor', () => {
  it('converts a failed second stage into an incomplete outcome without first-stage evidence and waits for store acknowledgement', async () => {
    const first = completedStage('first-stage-sentinel', true);
    const second = failedStage();
    const outcomeCaptured = deferred<ReviewExecutionOutcome>();
    const commitAck = deferred<void>();
    const requests: ReviewExecutionRequest[] = [];

    stages.fixed.mockResolvedValue(first);
    stages.observed.mockResolvedValue(second);

    seam.run.mockImplementation(
      async (
        request: ReviewExecutionRequest,
        operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        requests.push(request);
        const outcome = await operation(snapshot);
        outcomeCaptured.resolve(outcome);
        await commitAck.promise;
        return receipt(outcome);
      },
    );

    const prepared = await prepareReview(binding);
    let settled = false;
    const execution = createMockReviewExecutor(
      configuration(),
      database,
      undefined,
      observedBinding,
    )
      .execute(prepared)
      .then((value) => {
        settled = true;
        return value;
      });

    const outcome = await outcomeCaptured.promise;
    expect(outcome).toEqual({
      status: 'failed',
      decision: 'incomplete',
      result: null,
      publication: null,
      observations: [],
      reason: 'execution_failed',
    });
    expect(JSON.stringify(outcome)).not.toContain('first-stage-sentinel');
    expect(JSON.stringify(outcome)).not.toContain('obs-first-stage-sentinel');
    expect(settled).toBe(false);

    commitAck.resolve();
    const result = await execution;
    expect(result).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'failed',
      decision: 'incomplete',
      reason: 'execution_failed',
      persistedRunId: runId,
      evidenceDigest: '3'.repeat(64),
      replayed: false,
    });
    expect(seam.run).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      tenantId,
      runId,
      expectedHeadSha: headSha,
      expectedRepository: binding.repository,
      expectedPullRequestNumber: binding.pullRequestNumber,
      configuration: {
        mode: 'mock',
        configurationVersion: 'mock-observed-v1',
        model: 'ctr-mock/heuristic-v1',
        timeoutMs: 1000,
      },
    });
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
  });

  it('turns a late second-stage completion after cancellation into a cancelled incomplete outcome without leaking evidence', async () => {
    const first = completedStage('first-stage-before-cancel', true);
    const secondDeferred = deferred<MockStageResult>();
    const secondStarted = deferred<AbortSignal>();
    const outcomeCaptured = deferred<ReviewExecutionOutcome>();
    const commitAck = deferred<void>();
    const controller = new AbortController();

    stages.fixed.mockResolvedValue(first);
    stages.observed.mockImplementation((_input, _timeoutMs, signal) => {
      secondStarted.resolve(signal!);
      return secondDeferred.promise;
    });

    seam.run.mockImplementation(
      async (
        request: ReviewExecutionRequest,
        operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        expect(request.runId).toBe(runId);
        expect(request.tenantId).toBe(tenantId);
        const outcome = await operation(snapshot);
        outcomeCaptured.resolve(outcome);
        await commitAck.promise;
        return receipt(outcome);
      },
    );

    const prepared = await prepareReview(binding);
    let settled = false;
    const execution = createMockReviewExecutor(
      configuration(),
      database,
      undefined,
      observedBinding,
    )
      .execute(prepared, controller.signal)
      .then((value) => {
        settled = true;
        return value;
      });

    const stageSignal = await secondStarted.promise;
    expect(stageSignal.aborted).toBe(false);
    expect(settled).toBe(false);

    controller.abort(new Error('operator cancelled'));
    expect(stageSignal.aborted).toBe(true);

    // Simulate a stage that ignores the signal and resolves after cancellation.
    secondDeferred.resolve(completedStage('late-second-stage-after-cancel', true));

    const outcome = await outcomeCaptured.promise;
    expect(outcome).toEqual({
      status: 'cancelled',
      decision: 'incomplete',
      result: null,
      publication: null,
      observations: [],
      reason: 'execution_cancelled',
    });
    const serialized = JSON.stringify(outcome);
    expect(serialized).not.toContain('first-stage-before-cancel');
    expect(serialized).not.toContain('late-second-stage-after-cancel');
    expect(settled).toBe(false);

    commitAck.resolve();
    const result = await execution;
    expect(result).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'cancelled',
      decision: 'incomplete',
      reason: 'execution_cancelled',
      persistedRunId: runId,
      replayed: false,
    });
    expect(seam.run).toHaveBeenCalledTimes(1);
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
  });

  it('turns a second-stage completion after the shared deadline into a timed_out incomplete outcome without leaking evidence', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const first = completedStage('first-stage-before-deadline', true);
    const secondDeferred = deferred<MockStageResult>();
    const secondStarted = deferred<number>();
    const outcomeCaptured = deferred<ReviewExecutionOutcome>();
    const commitAck = deferred<void>();

    stages.fixed.mockImplementation(async () => {
      vi.setSystemTime(10_350);
      return first;
    });
    stages.observed.mockImplementation((_input, timeoutMs) => {
      secondStarted.resolve(timeoutMs);
      return secondDeferred.promise;
    });

    seam.run.mockImplementation(
      async (
        request: ReviewExecutionRequest,
        operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        expect(request.runId).toBe(runId);
        expect(request.expectedHeadSha).toBe(headSha);
        const outcome = await operation(snapshot);
        outcomeCaptured.resolve(outcome);
        await commitAck.promise;
        return receipt(outcome);
      },
    );

    const prepared = await prepareReview(binding);
    let settled = false;
    const execution = createMockReviewExecutor(
      configuration(),
      database,
      undefined,
      observedBinding,
    )
      .execute(prepared)
      .then((value) => {
        settled = true;
        return value;
      });

    const remainingBudget = await secondStarted.promise;
    expect(remainingBudget).toBe(650);
    expect(settled).toBe(false);

    // Advance past the 1,000 ms shared deadline before the second stage settles.
    vi.setSystemTime(11_001);
    secondDeferred.resolve(completedStage('late-second-stage-after-deadline', true));

    const outcome = await outcomeCaptured.promise;
    expect(outcome).toEqual({
      status: 'timed_out',
      decision: 'incomplete',
      result: null,
      publication: null,
      observations: [],
      reason: 'execution_timed_out',
    });
    const serialized = JSON.stringify(outcome);
    expect(serialized).not.toContain('first-stage-before-deadline');
    expect(serialized).not.toContain('late-second-stage-after-deadline');
    expect(settled).toBe(false);

    commitAck.resolve();
    const result = await execution;
    expect(result).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'timed_out',
      decision: 'incomplete',
      reason: 'execution_timed_out',
      persistedRunId: runId,
      replayed: false,
    });
    expect(seam.run).toHaveBeenCalledTimes(1);
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
  });

  it('replays a committed incomplete receipt without executing either stage again', async () => {
    let committed: ReviewExecutionReceipt | undefined;

    stages.fixed.mockResolvedValue(completedStage('first-stage-committed-fail', true));
    stages.observed.mockResolvedValue(failedStage());

    seam.run.mockImplementation(
      async (
        request: ReviewExecutionRequest,
        operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        expect(request.runId).toBe(runId);
        expect(request.tenantId).toBe(tenantId);
        if (committed) {
          return { ...committed, replayed: true };
        }
        const outcome = await operation(snapshot);
        committed = receipt(outcome, false);
        return committed;
      },
    );

    const prepared = await prepareReview(binding);
    const executor = createMockReviewExecutor(
      configuration(),
      database,
      undefined,
      observedBinding,
    );

    const first = await executor.execute(prepared);
    expect(first).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'failed',
      decision: 'incomplete',
      reason: 'execution_failed',
      persistedRunId: runId,
      evidenceDigest: '3'.repeat(64),
      replayed: false,
    });
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);

    const replay = await executor.execute(prepared);
    expect(replay).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'failed',
      decision: 'incomplete',
      reason: 'execution_failed',
      persistedRunId: runId,
      evidenceDigest: '3'.repeat(64),
      replayed: true,
    });
    expect(seam.run).toHaveBeenCalledTimes(2);
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
  });

  it('aborts and drains the running second stage when the store rejects before completion', async () => {
    const secondDeferred = deferred<MockStageResult>();
    const secondStarted = deferred<AbortSignal>();
    const rejectStore = deferred<void>();

    stages.fixed.mockResolvedValue(completedStage('first-stage-before-store-error', true));
    stages.observed.mockImplementation((_input, _timeoutMs, signal) => {
      secondStarted.resolve(signal!);
      return secondDeferred.promise;
    });

    seam.run.mockImplementation(
      async (
        _request: ReviewExecutionRequest,
        operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        void operation(snapshot);
        await rejectStore.promise;
        throw new Error('store rejected while second stage active');
      },
    );

    const prepared = await prepareReview(binding);
    let settled = false;
    const execution = createMockReviewExecutor(
      configuration(),
      database,
      undefined,
      observedBinding,
    )
      .execute(prepared)
      .then(
        () => {
          settled = true;
          throw new Error('expected store rejection');
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );

    const stageSignal = await secondStarted.promise;
    expect(stageSignal.aborted).toBe(false);

    const aborted = new Promise<void>((resolve) => {
      if (stageSignal.aborted) {
        resolve();
        return;
      }
      stageSignal.addEventListener('abort', () => resolve(), { once: true });
    });

    rejectStore.resolve();
    await aborted;
    // Flush microtasks to verify execute() is still draining ownedStage.
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    secondDeferred.resolve(completedStage('drained-second-stage', true));
    const error = await execution;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('store rejected while second stage active');
    expect(stageSignal.aborted).toBe(true);
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
  });
});
