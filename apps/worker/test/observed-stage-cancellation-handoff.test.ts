import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ReviewExecutionOutcome,
  ReviewExecutionReceipt,
  ReviewExecutionSnapshot,
  TenantDatabase,
} from '@ctr/db';
import type { MockStageResult, ReviewInput } from '@ctr/review';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';

const doubles = vi.hoisted(() => ({ fixed: vi.fn(), observed: vi.fn() }));
vi.mock('@ctr/review', () => ({
  MOCK_AGENT: 'ctr-mock/heuristic-v1',
  executeMockStage: doubles.fixed,
  executeObservedMockStage: doubles.observed,
}));

const store = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@ctr/db', () => ({
  assertLocalFixtureDatabase: () => undefined,
  DEVELOPER_FIXTURE_TENANT_ID: '00000000-0000-4000-8000-000000000001',
  openReviewExecutionStore: () => ({ run: store.run }),
}));

const tenantId = '00000000-0000-4000-8000-000000000001';
const runId = '00000000-0000-4000-8000-000000000002';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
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
const config = readMockWorkerConfiguration({
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: 'postgres://tenant:local@127.0.0.1/database',
  CTR_MOCK_TENANT_ID: tenantId,
})!;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function flushUntil(condition: () => boolean) {
  for (let turn = 0; turn < 24; turn++) {
    if (condition()) return;
    await Promise.resolve();
  }
  expect(condition()).toBe(true);
}

function stageResult(head: string, overrides: Partial<MockStageResult> = {}): MockStageResult {
  return {
    executionStatus: 'completed',
    decision: 'non_blocking',
    headSha: head,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      result: { findings: [] },
      publication: { marker: head },
      observations: [],
    },
    ...overrides,
  } as MockStageResult;
}

function receipt(outcome: ReviewExecutionOutcome, reviewRunId = runId): ReviewExecutionReceipt {
  return {
    runId: reviewRunId,
    headSha:
      outcome.status === 'completed' && outcome.result
        ? ((outcome.result as { headSha?: string }).headSha ?? headSha)
        : headSha,
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome,
    replayed: false,
  };
}

afterEach(() => {
  store.run.mockReset();
  doubles.fixed.mockReset();
  doubles.observed.mockReset();
});

describe('persisted observed-stage cancellation handoff', () => {
  it('keeps a late successful observed-stage response incomplete after cancellation while it is pending', async () => {
    const controller = new AbortController();
    const gate = deferred<MockStageResult>();
    const signals: AbortSignal[] = [];
    doubles.fixed.mockImplementation(
      async (input: ReviewInput, _timeout: number, signal: AbortSignal) => {
        signals.push(signal);
        return stageResult(input.headSha);
      },
    );
    doubles.observed.mockImplementation(
      (_input: ReviewInput, _timeout: number, signal: AbortSignal) => {
        signals.push(signal);
        return gate.promise;
      },
    );
    store.run.mockImplementation(async (_request, operation) => receipt(await operation(snapshot)));

    const execution = createMockReviewExecutor(config, database, undefined, {} as never).execute(
      await prepareReview(binding),
      controller.signal,
    );
    await flushUntil(() => doubles.observed.mock.calls.length === 1);
    expect(doubles.observed).toHaveBeenCalledTimes(1);
    expect(doubles.fixed).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    controller.abort(new Error('cancel while observed stage is pending'));
    gate.resolve(stageResult(headSha));

    await expect(execution).resolves.toMatchObject({
      status: 'cancelled',
      decision: 'incomplete',
      reason: 'execution_cancelled',
    });
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(store.run).toHaveBeenCalledTimes(1);
  });

  it('holds the cancelled store acknowledgement independently and isolates a successful review', async () => {
    const controller = new AbortController();
    const observedGate = deferred<MockStageResult>();
    const storeAck = deferred<void>();
    const callbackSettled = deferred<ReviewExecutionOutcome>();
    const successfulAck = deferred<void>();
    const invocationSignals: AbortSignal[] = [];
    const executionOutcomes: ReviewExecutionOutcome[] = [];
    let cancelledExecutionSettled = false;
    store.run.mockImplementation(async (request, operation) => {
      const outcome = await operation({ ...snapshot, headSha: request.expectedHeadSha });
      executionOutcomes.push(outcome);
      if (outcome.status === 'cancelled') {
        callbackSettled.resolve(outcome);
        await storeAck.promise;
      } else {
        await successfulAck.promise;
      }
      return receipt(
        outcome,
        outcome.status === 'completed' ? '00000000-0000-4000-8000-000000000003' : runId,
      );
    });

    doubles.fixed.mockImplementation(
      async (input: ReviewInput, _timeout: number, signal: AbortSignal) => {
        invocationSignals.push(signal);
        if (input.headSha === headSha) {
          // Abort in the first stage's settlement turn. The sequence must not launch stage two.
          queueMicrotask(() => controller.abort(new Error('cancel at first-stage handoff')));
        }
        return stageResult(input.headSha);
      },
    );
    doubles.observed.mockImplementation(
      (input: ReviewInput, _timeout: number, signal: AbortSignal) => {
        invocationSignals.push(signal);
        if (input.headSha === headSha) {
          // The stage is pending when cancellation arrives; its late success cannot publish.
          return observedGate.promise.then((value) => {
            controller.abort(new Error('cancel while observed stage is pending'));
            return value;
          });
        }
        return Promise.resolve(stageResult(input.headSha));
      },
    );

    const executor = createMockReviewExecutor(config, database, undefined, {} as never);
    const cancelledExecution = executor
      .execute(await prepareReview(binding), controller.signal)
      .finally(() => (cancelledExecutionSettled = true));

    // First stage settles and aborts before the sequence consumes its result.
    await flushUntil(() => controller.signal.aborted);
    // Reset only the caller signal for the remaining deterministic handoffs: a fresh review
    // exercises cancellation during observed work without carrying state across executions.
    expect(doubles.fixed).toHaveBeenCalledTimes(1);
    expect(doubles.observed).not.toHaveBeenCalled();
    const cancelledOutcome = await callbackSettled.promise;
    expect(cancelledOutcome).toMatchObject({
      status: 'cancelled',
      decision: 'incomplete',
      result: null,
      publication: null,
      observations: [],
    });
    expect(cancelledOutcome.publication).toBeNull();
    expect(store.run).toHaveBeenCalledTimes(1);
    expect(invocationSignals).toHaveLength(1);
    expect(invocationSignals[0]?.aborted).toBe(true);
    expect(executionOutcomes).toEqual([cancelledOutcome]);
    expect(cancelledExecutionSettled).toBe(false);

    // A separate successful review demonstrates that cancellation state is request-local.
    const successBinding = {
      ...binding,
      headSha: otherHeadSha,
      persistedRunId: '00000000-0000-4000-8000-000000000003',
    };
    const success = executor.execute(await prepareReview(successBinding));
    await flushUntil(() => doubles.observed.mock.calls.length === 1);
    expect(doubles.observed).toHaveBeenCalledTimes(1);
    expect(doubles.fixed).toHaveBeenCalledTimes(2);
    expect(invocationSignals[1]?.aborted).toBe(false);
    expect(invocationSignals[2]?.aborted).toBe(false);
    successfulAck.resolve();
    await expect(success).resolves.toMatchObject({ status: 'completed', decision: 'non_blocking' });
    expect(cancelledExecutionSettled).toBe(false);
    storeAck.resolve();
    await expect(cancelledExecution).resolves.toMatchObject({
      status: 'cancelled',
      decision: 'incomplete',
      reason: 'execution_cancelled',
    });
  });

  it('rejects a successful observed response cancelled just before the sequence consumes it', async () => {
    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    const gate = deferred<MockStageResult>();
    doubles.fixed.mockImplementation(
      async (input: ReviewInput, _timeout: number, signal: AbortSignal) => {
        signals.push(signal);
        return stageResult(input.headSha);
      },
    );
    doubles.observed.mockImplementation(
      (input: ReviewInput, _timeout: number, signal: AbortSignal) => {
        signals.push(signal);
        return gate.promise.then((value) => {
          controller.abort(new Error('cancel before response consumption'));
          return value;
        });
      },
    );
    store.run.mockImplementation(async (_request, operation) => receipt(await operation(snapshot)));

    const execution = createMockReviewExecutor(config, database, undefined, {} as never).execute(
      await prepareReview(binding),
      controller.signal,
    );
    await flushUntil(() => doubles.observed.mock.calls.length === 1);
    expect(doubles.observed).toHaveBeenCalledTimes(1);
    expect(doubles.fixed).toHaveBeenCalledTimes(1);
    expect(doubles.observed).toHaveBeenCalledTimes(1);
    gate.resolve(stageResult(headSha));
    await expect(execution).resolves.toMatchObject({
      status: 'cancelled',
      decision: 'incomplete',
      reason: 'execution_cancelled',
    });
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(store.run).toHaveBeenCalledTimes(1);
  });
});
