import type * as Database from '@ctr/db';
import type {
  ReviewExecutionOutcome,
  ReviewExecutionRequest,
  ReviewExecutionSnapshot,
  TenantDatabase,
} from '@ctr/db';
import type * as Review from '@ctr/review';
import type { MockStageResult } from '@ctr/review';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';

const seam = vi.hoisted(() => ({ run: vi.fn() }));
const stages = vi.hoisted(() => ({
  fixed: vi.fn(),
  observed: vi.fn(),
}));

// Keep executeMockStageSequence real while controlling stage outputs and the store commit seam.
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
const firstMarker = 'first-stage-passing-publication';

function configuration() {
  return readMockWorkerConfiguration(environment)!;
}

function receipt(outcome: ReviewExecutionOutcome) {
  return {
    runId,
    headSha,
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome,
    replayed: false,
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

function firstStagePassingResult(): MockStageResult {
  return {
    executionStatus: 'completed',
    decision: 'non_blocking',
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      result: { marker: 'first-stage-result' } as unknown as NonNullable<
        MockStageResult['evidence']['result']
      >,
      publication: {
        marker: firstMarker,
        dryRun: true,
        headSha,
        writes: [],
      } as unknown as NonNullable<MockStageResult['evidence']['publication']>,
    },
  };
}

function failedObservedResult(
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

afterEach(() => {
  seam.run.mockReset();
  stages.fixed.mockReset();
  stages.observed.mockReset();
});

describe('observed second-stage failure persistence', () => {
  it.each([
    ['failed', 'execution_failed'],
    ['cancelled', 'execution_cancelled'],
    ['timed_out', 'execution_timed_out'],
  ] as const)(
    'delivers an incomplete %s outcome without the first publication for commit',
    async (status, expectedReason) => {
      stages.fixed.mockResolvedValue(firstStagePassingResult());
      stages.observed.mockResolvedValue(failedObservedResult(status));

      let capturedRequest: ReviewExecutionRequest | undefined;
      let capturedOutcome: ReviewExecutionOutcome | undefined;
      seam.run.mockImplementation(
        async (
          request: ReviewExecutionRequest,
          operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
        ) => {
          capturedRequest = request;
          capturedOutcome = await operation(snapshot);
          return receipt(capturedOutcome);
        },
      );

      const prepared = await prepareReview(binding);
      const executor = createMockReviewExecutor(configuration(), database, undefined, {} as never);
      const result = await executor.execute(prepared);

      expect(stages.fixed).toHaveBeenCalledTimes(1);
      expect(stages.observed).toHaveBeenCalledTimes(1);
      expect(seam.run).toHaveBeenCalledTimes(1);
      expect(capturedRequest?.configuration.configurationVersion).toBe('mock-observed-v1');
      expect(capturedOutcome).toEqual({
        status,
        decision: 'incomplete',
        result: null,
        publication: null,
        observations: [],
        reason: expectedReason,
      });
      expect(JSON.stringify(capturedOutcome)).not.toContain(firstMarker);
      expect(result).toEqual({
        reviewId: prepared.reviewId,
        headSha,
        status,
        decision: 'incomplete',
        reason: expectedReason,
        evidenceDigest: '3'.repeat(64),
        persistedRunId: runId,
        replayed: false,
      });
    },
  );

  it('waits for commit to settle and propagates commit rejection on observed stage failure', async () => {
    stages.fixed.mockResolvedValue(firstStagePassingResult());
    stages.observed.mockResolvedValue(failedObservedResult('failed'));

    const commit = deferred<void>();
    const delivered = deferred<ReviewExecutionOutcome>();
    seam.run.mockImplementation(
      async (
        _request: ReviewExecutionRequest,
        operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        const outcome = await operation(snapshot);
        delivered.resolve(outcome);
        await commit.promise;
        return receipt(outcome);
      },
    );

    const prepared = await prepareReview(binding);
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

    const outcome = await delivered.promise;
    expect(outcome).toEqual({
      status: 'failed',
      decision: 'incomplete',
      result: null,
      publication: null,
      observations: [],
      reason: 'execution_failed',
    });
    expect(JSON.stringify(outcome)).not.toContain(firstMarker);
    await Promise.resolve();
    expect(settled).toBe(false);

    commit.reject(new Error('observed failure commit rejected'));
    await expect(execution).rejects.toThrow('observed failure commit rejected');
    expect(settled).toBe(true);
  });

  it('preserves a completed blocking observed stage outcome and publication as a control', async () => {
    const blockingResult = { marker: 'observed-blocking-result' };
    const blockingPublication = {
      marker: 'observed-blocking-publication',
      dryRun: true,
      headSha,
      writes: [],
    };
    const observations = [
      {
        finding: { id: 'f-1' },
        evidence: [],
      },
    ];
    stages.fixed.mockResolvedValue(firstStagePassingResult());
    stages.observed.mockResolvedValue({
      executionStatus: 'completed',
      decision: 'blocking',
      headSha,
      evidence: {
        model: 'ctr-mock/heuristic-v1',
        result: blockingResult as unknown as NonNullable<MockStageResult['evidence']['result']>,
        publication: blockingPublication as unknown as NonNullable<
          MockStageResult['evidence']['publication']
        >,
        observations: observations as unknown as NonNullable<
          MockStageResult['evidence']['observations']
        >,
      },
    });

    let capturedOutcome: ReviewExecutionOutcome | undefined;
    seam.run.mockImplementation(
      async (
        _request: ReviewExecutionRequest,
        operation: (input: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        capturedOutcome = await operation(snapshot);
        return receipt(capturedOutcome);
      },
    );

    const prepared = await prepareReview(binding);
    const result = await createMockReviewExecutor(
      configuration(),
      database,
      undefined,
      {} as never,
    ).execute(prepared);

    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    expect(capturedOutcome).toEqual({
      status: 'completed',
      decision: 'blocking',
      result: blockingResult,
      publication: blockingPublication,
      observations,
    });
    expect(JSON.stringify(capturedOutcome)).not.toContain(firstMarker);
    expect(result).toEqual({
      reviewId: prepared.reviewId,
      headSha,
      status: 'completed',
      decision: 'blocking',
      evidenceDigest: '3'.repeat(64),
      persistedRunId: runId,
      replayed: false,
    });
  });
});
