import type * as Database from '@ctr/db';
import type {
  ReviewExecutionOutcome,
  ReviewExecutionReceipt,
  ReviewExecutionRequest,
  ReviewExecutionSnapshot,
  TenantDatabase,
} from '@ctr/db';
import type * as Review from '@ctr/review';
import type { MockStageResult } from '@ctr/review';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';

const stages = vi.hoisted(() => ({
  fixed: vi.fn(),
  observed: vi.fn(),
}));

interface StoreDoubleOptions {
  onCommit?: (
    request: ReviewExecutionRequest,
    outcome: ReviewExecutionOutcome,
  ) => Promise<void> | void;
}

class LocalReviewExecutionStoreDouble {
  readonly receipts = new Map<string, ReviewExecutionReceipt>();
  readonly requests: ReviewExecutionRequest[] = [];
  readonly recordedOutcomes: { readonly key: string; readonly outcome: ReviewExecutionOutcome }[] =
    [];
  callbackCalls = 0;
  commitAttempts = 0;
  onCommit: StoreDoubleOptions['onCommit'];

  private key(request: ReviewExecutionRequest): string {
    return `${request.tenantId}:${request.runId}`;
  }

  private digest(seed: number): string {
    return seed.toString(16).padStart(64, '0');
  }

  reset(): void {
    this.receipts.clear();
    this.requests.length = 0;
    this.recordedOutcomes.length = 0;
    this.callbackCalls = 0;
    this.commitAttempts = 0;
    this.onCommit = undefined;
  }

  async run(
    request: ReviewExecutionRequest,
    operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
  ): Promise<ReviewExecutionReceipt> {
    this.requests.push(request);
    const key = this.key(request);
    const existing = this.receipts.get(key);
    if (existing) {
      return { ...existing, replayed: true };
    }

    this.callbackCalls += 1;
    const outcome = await operation({
      tenantId: request.tenantId,
      repository: request.expectedRepository,
      pullRequestNumber: request.expectedPullRequestNumber,
      headSha: request.expectedHeadSha,
      files: [{ path: 'safe.txt', content: 'plain input\n' }],
      sourceFiles: [],
    });

    const snapshotOutcome = structuredClone(outcome);
    this.recordedOutcomes.push({ key, outcome: snapshotOutcome });
    this.commitAttempts += 1;
    if (this.onCommit) {
      await this.onCommit(request, snapshotOutcome);
    }

    const seed = this.receipts.size + 1;
    const stored: ReviewExecutionReceipt = {
      runId: request.runId,
      headSha: request.expectedHeadSha,
      inputDigest: this.digest(seed * 10 + 1),
      configurationDigest: this.digest(seed * 10 + 2),
      evidenceDigest: this.digest(seed * 10 + 3),
      outcome: snapshotOutcome,
      replayed: false,
    };
    this.receipts.set(key, stored);
    return stored;
  }
}

const storeDouble = new LocalReviewExecutionStoreDouble();

// Keep createMockReviewExecutor and executeMockStageSequence real while controlling stage
// functions and substituting a local store double that records outcomes and replays commits.
vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openReviewExecutionStore: () => ({
    run: (
      request: ReviewExecutionRequest,
      operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
    ) => storeDouble.run(request, operation),
  }),
}));

vi.mock('@ctr/review', async (importOriginal) => ({
  ...(await importOriginal<typeof Review>()),
  executeMockStage: stages.fixed,
  executeObservedMockStage: stages.observed,
}));

const tenantId = '00000000-0000-4000-8000-000000000001';
const runId = '00000000-0000-4000-8000-000000000002';
const secondRunId = '00000000-0000-4000-8000-000000000003';
const headSha = 'a'.repeat(40);
const environment: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: 'postgres://tenant:secret-canary@127.0.0.1/database',
  CTR_MOCK_TENANT_ID: tenantId,
};
const database = {} as TenantDatabase;
const latePassingMarker = 'late-first-stage-passing-publication';

function makeBinding(persistedRunId = runId) {
  return {
    tenantId,
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 7,
    headSha,
    persistedRunId,
  };
}

function configuration() {
  return readMockWorkerConfiguration(environment)!;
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

function completedStageResult(
  decision: 'non_blocking' | 'blocking',
  marker: string,
  withObservations = false,
): MockStageResult {
  const observations = withObservations ? [{ finding: { id: 'f-1' }, evidence: [] }] : undefined;
  return {
    executionStatus: 'completed',
    decision,
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      result: { marker: `${marker}-result` } as unknown as NonNullable<
        MockStageResult['evidence']['result']
      >,
      publication: {
        marker,
        dryRun: true,
        headSha,
        writes: [],
      } as unknown as NonNullable<MockStageResult['evidence']['publication']>,
      ...(observations
        ? {
            observations: observations as unknown as NonNullable<
              MockStageResult['evidence']['observations']
            >,
          }
        : {}),
    },
  };
}

function stoppedFirstStageResult(
  executionStatus: 'failed' | 'cancelled' | 'timed_out',
): MockStageResult {
  const stageReason = {
    failed: 'execution_failed',
    cancelled: 'cancelled',
    timed_out: 'deadline_exceeded',
  } as const;
  return {
    executionStatus,
    decision: 'incomplete',
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      reason: stageReason[executionStatus],
    },
  };
}

describe('first-stage stop through observed persistence and replay', () => {
  beforeEach(() => {
    storeDouble.reset();
    stages.fixed.mockReset();
    stages.observed.mockReset();
  });

  afterEach(() => {
    storeDouble.reset();
  });

  it.each([
    ['timed_out', 'execution_timed_out'],
    ['failed', 'execution_failed'],
    ['cancelled', 'execution_cancelled'],
  ] as const)(
    'commits an incomplete %s outcome without stage two and replays without re-running stages',
    async (status, expectedReason) => {
      stages.fixed.mockResolvedValue(stoppedFirstStageResult(status));

      const prepared = await prepareReview(makeBinding());
      const executor = createMockReviewExecutor(configuration(), database, undefined, {} as never);
      const firstResult = await executor.execute(prepared);

      expect(stages.fixed).toHaveBeenCalledTimes(1);
      expect(stages.observed).not.toHaveBeenCalled();
      expect(storeDouble.callbackCalls).toBe(1);
      expect(storeDouble.commitAttempts).toBe(1);
      expect(storeDouble.requests[0]?.configuration.configurationVersion).toBe('mock-observed-v1');
      expect(storeDouble.recordedOutcomes).toEqual([
        {
          key: `${tenantId}:${runId}`,
          outcome: {
            status,
            decision: 'incomplete',
            result: null,
            publication: null,
            observations: [],
            reason: expectedReason,
          },
        },
      ]);
      expect(firstResult).toEqual({
        reviewId: prepared.reviewId,
        headSha,
        status,
        decision: 'incomplete',
        reason: expectedReason,
        evidenceDigest: firstResult.evidenceDigest,
        persistedRunId: runId,
        replayed: false,
      });

      const replayed = await executor.execute(prepared);
      expect(replayed).toEqual({ ...firstResult, replayed: true });
      expect(stages.fixed).toHaveBeenCalledTimes(1);
      expect(stages.observed).not.toHaveBeenCalled();
      expect(storeDouble.callbackCalls).toBe(1);
      expect(storeDouble.commitAttempts).toBe(1);
    },
  );

  it('waits for pending first-stage cleanup on cancellation, discards a late passing result, and replays as cancelled', async () => {
    const stageStarted = deferred<void>();
    const cleanupDone = deferred<void>();
    const abortObserved = deferred<void>();

    stages.fixed.mockImplementation(async (_input, _timeoutMs, signal: AbortSignal) => {
      stageStarted.resolve();
      signal.addEventListener('abort', () => abortObserved.resolve(), { once: true });
      await cleanupDone.promise;
      return completedStageResult('non_blocking', latePassingMarker, true);
    });

    const controller = new AbortController();
    const prepared = await prepareReview(makeBinding());
    const executor = createMockReviewExecutor(configuration(), database, undefined, {} as never);

    let settled = false;
    const execution = executor.execute(prepared, controller.signal).then(
      (value) => {
        settled = true;
        return value;
      },
      (error: unknown) => {
        settled = true;
        throw error;
      },
    );

    await stageStarted.promise;
    controller.abort();
    await abortObserved.promise;
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(stages.observed).not.toHaveBeenCalled();
    expect(storeDouble.commitAttempts).toBe(0);

    cleanupDone.resolve();
    const result = await execution;
    expect(settled).toBe(true);
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).not.toHaveBeenCalled();
    expect(storeDouble.recordedOutcomes).toEqual([
      {
        key: `${tenantId}:${runId}`,
        outcome: {
          status: 'cancelled',
          decision: 'incomplete',
          result: null,
          publication: null,
          observations: [],
          reason: 'execution_cancelled',
        },
      },
    ]);
    expect(JSON.stringify(storeDouble.recordedOutcomes)).not.toContain(latePassingMarker);
    expect(result).toEqual({
      reviewId: prepared.reviewId,
      headSha,
      status: 'cancelled',
      decision: 'incomplete',
      reason: 'execution_cancelled',
      evidenceDigest: result.evidenceDigest,
      persistedRunId: runId,
      replayed: false,
    });

    const replayed = await executor.execute(prepared, new AbortController().signal);
    expect(replayed).toEqual({ ...result, replayed: true });
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).not.toHaveBeenCalled();
    expect(storeDouble.callbackCalls).toBe(1);
  });

  it('holds successful completion until commit settles, then replays the committed receipt', async () => {
    stages.fixed.mockResolvedValue(completedStageResult('non_blocking', 'first-stage-ok'));
    stages.observed.mockResolvedValue(
      completedStageResult('non_blocking', 'observed-stage-ok', true),
    );

    const commitStarted = deferred<void>();
    const commitRelease = deferred<void>();
    storeDouble.onCommit = async () => {
      commitStarted.resolve();
      await commitRelease.promise;
    };

    const prepared = await prepareReview(makeBinding());
    const executor = createMockReviewExecutor(configuration(), database, undefined, {} as never);

    let settled = false;
    const execution = executor.execute(prepared).then(
      (value) => {
        settled = true;
        return value;
      },
      (error: unknown) => {
        settled = true;
        throw error;
      },
    );

    await commitStarted.promise;
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(storeDouble.receipts.size).toBe(0);

    commitRelease.resolve();
    const result = await execution;
    expect(settled).toBe(true);
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      reviewId: prepared.reviewId,
      headSha,
      status: 'completed',
      decision: 'non_blocking',
      evidenceDigest: result.evidenceDigest,
      persistedRunId: runId,
      replayed: false,
    });

    const replayed = await executor.execute(prepared);
    expect(replayed).toEqual({ ...result, replayed: true });
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    expect(storeDouble.callbackCalls).toBe(1);
  });

  it('distinguishes a rejected commit from a replayable receipt', async () => {
    stages.fixed.mockResolvedValueOnce(stoppedFirstStageResult('failed'));
    storeDouble.onCommit = () => {
      throw new Error('commit rejected');
    };

    const prepared = await prepareReview(makeBinding());
    const executor = createMockReviewExecutor(configuration(), database, undefined, {} as never);

    await expect(executor.execute(prepared)).rejects.toThrow('commit rejected');
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).not.toHaveBeenCalled();
    expect(storeDouble.callbackCalls).toBe(1);
    expect(storeDouble.commitAttempts).toBe(1);
    expect(storeDouble.receipts.get(`${tenantId}:${runId}`)).toBeUndefined();

    // Retry must run stages fresh rather than replaying the uncommitted failure.
    storeDouble.onCommit = undefined;
    stages.fixed.mockResolvedValueOnce(completedStageResult('non_blocking', 'retry-first'));
    stages.observed.mockResolvedValueOnce(
      completedStageResult('non_blocking', 'retry-observed', true),
    );

    const committed = await executor.execute(prepared);
    expect(committed).toEqual({
      reviewId: prepared.reviewId,
      headSha,
      status: 'completed',
      decision: 'non_blocking',
      evidenceDigest: committed.evidenceDigest,
      persistedRunId: runId,
      replayed: false,
    });
    expect(stages.fixed).toHaveBeenCalledTimes(2);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    expect(storeDouble.callbackCalls).toBe(2);

    const replayed = await executor.execute(prepared);
    expect(replayed).toEqual({ ...committed, replayed: true });
    expect(stages.fixed).toHaveBeenCalledTimes(2);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    expect(storeDouble.callbackCalls).toBe(2);
  });

  it('completes a fresh run after a first-stage failure without retaining failure state', async () => {
    stages.fixed
      .mockResolvedValueOnce(stoppedFirstStageResult('failed'))
      .mockResolvedValueOnce(completedStageResult('non_blocking', 'fresh-first'));
    stages.observed.mockResolvedValueOnce(
      completedStageResult('blocking', 'fresh-observed-blocking', true),
    );

    const executor = createMockReviewExecutor(configuration(), database, undefined, {} as never);
    const failedPrepared = await prepareReview(makeBinding(runId));
    const freshPrepared = await prepareReview(makeBinding(secondRunId));

    const failedResult = await executor.execute(failedPrepared);
    expect(failedResult).toMatchObject({
      persistedRunId: runId,
      status: 'failed',
      decision: 'incomplete',
      reason: 'execution_failed',
      replayed: false,
    });

    const freshResult = await executor.execute(freshPrepared);
    expect(freshResult).toEqual({
      reviewId: freshPrepared.reviewId,
      headSha,
      status: 'completed',
      decision: 'blocking',
      evidenceDigest: freshResult.evidenceDigest,
      persistedRunId: secondRunId,
      replayed: false,
    });
    expect(freshResult).not.toHaveProperty('reason');
    expect(stages.fixed).toHaveBeenCalledTimes(2);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    expect(storeDouble.recordedOutcomes[1]).toMatchObject({
      key: `${tenantId}:${secondRunId}`,
      outcome: {
        status: 'completed',
        decision: 'blocking',
        publication: { marker: 'fresh-observed-blocking' },
        observations: [{ finding: { id: 'f-1' }, evidence: [] }],
      },
    });
    expect(storeDouble.recordedOutcomes[1]?.outcome).not.toHaveProperty('reason');

    expect(await executor.execute(failedPrepared)).toEqual({
      ...failedResult,
      replayed: true,
    });
    expect(await executor.execute(freshPrepared)).toEqual({
      ...freshResult,
      replayed: true,
    });
    expect(stages.fixed).toHaveBeenCalledTimes(2);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    expect(storeDouble.callbackCalls).toBe(2);
  });
});
