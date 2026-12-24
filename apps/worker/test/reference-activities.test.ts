import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationFailure } from '@temporalio/common';
import type { TenantDatabase, TenantQueries } from '@ctr/db';
import { workflowHandoffDigest, type WorkflowHandoffInput } from '@ctr/queue';
import { prepareReview } from '../src/activities.js';
import { createReferenceActivities } from '../src/reference-activities.js';
import type { MockWorkerConfiguration } from '../src/mock-execution.js';
import type { PreparedReview, ReviewWorkflowResult } from '../src/types.js';

const executor = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../src/mock-execution.js', () => ({ createMockReviewExecutor: () => executor }));
const TENANT = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const SNAPSHOT = '33333333-3333-4333-8333-333333333333';
const CANARY = 'private-source-and-token-canary';
const input: WorkflowHandoffInput = {
  contractVersion: 'queued-mock-v1',
  tenantId: TENANT,
  persistedRunId: RUN,
  snapshotId: SNAPSHOT,
  contentHash: 'c'.repeat(64),
  repository: 'owned/repository',
  pullRequestNumber: 7,
  headSha: 'a'.repeat(40),
  agentTaskQueue: 'owned-agent-queue',
};
const topology = {
  namespace: 'ctr-reference-owned',
  orchestratorQueue: 'owned-orchestration-queue',
  agentQueue: input.agentTaskQueue,
};
const configuration: MockWorkerConfiguration = {
  tenantId: TENANT,
  connectionString: 'postgres://unused:unused@127.0.0.1/unused',
  schema: 'public',
  execution: {
    mode: 'mock',
    configurationVersion: 'mock-v1',
    model: 'ctr-mock/heuristic-v1',
    timeoutMs: 1000,
  },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function fixture() {
  const cancellation = new AbortController();
  const heartbeat = vi.fn();
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({
    rows: [{ verified: true }],
  }));
  const transaction = vi.fn(
    async (
      _tenant: string,
      operation: (queries: TenantQueries) => Promise<unknown>,
      _signal?: AbortSignal,
    ) => operation({ query } as unknown as TenantQueries),
  );
  const database = { transaction, close: vi.fn(async () => {}) } as unknown as TenantDatabase;
  const activity = createReferenceActivities(configuration, database, topology, () => ({
    heartbeat,
    cancellationSignal: cancellation.signal,
  }));
  return { activity, cancellation, heartbeat, query, transaction };
}
async function prepared() {
  return prepareReview(input);
}
function result(value: PreparedReview, changes: Partial<ReviewWorkflowResult> = {}) {
  return {
    reviewId: value.reviewId,
    headSha: value.headSha,
    persistedRunId: RUN,
    status: 'completed' as const,
    decision: 'non_blocking' as const,
    evidenceDigest: 'b'.repeat(64),
    replayed: false,
    ...changes,
  };
}
beforeEach(() => executor.execute.mockReset());
afterEach(() => vi.useRealTimers());

describe('reference activity with fake executor and checked-database ports', () => {
  it('verifies every exact handoff reference before executing and returns metadata only', async () => {
    const { activity, query, transaction, heartbeat } = fixture();
    const expected = await prepared();
    executor.execute.mockResolvedValue({ ...result(expected), secret: CANARY, reason: CANARY });
    expect(await activity.completeReferenceReview(input)).toEqual(result(expected));
    expect(transaction).toHaveBeenCalledWith(TENANT, expect.any(Function), expect.any(AbortSignal));
    expect(query).toHaveBeenCalledWith(expect.stringContaining('h.state IN'), [
      TENANT,
      RUN,
      SNAPSHOT,
      input.headSha,
      input.contentHash,
      input.repository,
      7,
      topology.namespace,
      topology.orchestratorQueue,
      topology.agentQueue,
      workflowHandoffDigest(input),
    ]);
    expect(executor.execute).toHaveBeenCalledWith(expected, expect.any(AbortSignal));
    expect(heartbeat).toHaveBeenCalledOnce();
  });

  it.each([
    ['tenant', { tenantId: '44444444-4444-4444-8444-444444444444' }],
    ['run', { persistedRunId: 'not-a-run' }],
    ['snapshot', { snapshotId: 'not-a-snapshot' }],
    ['content hash', { contentHash: 'bad' }],
    ['head', { headSha: 'mutable-main' }],
    ['repository', { repository: '../private' }],
    ['pull number', { pullRequestNumber: 0 }],
    ['fractional pull number', { pullRequestNumber: 1.5 }],
    ['queue', { agentTaskQueue: 'another-queue' }],
    ['unknown source', { files: [{ path: 'private.ts', content: CANARY }] }],
  ])('rejects invalid %s before database access or execution', async (_name, changes) => {
    const { activity, query } = fixture();
    await expect(
      activity.completeReferenceReview({ ...input, ...changes } as WorkflowHandoffInput),
    ).rejects.toMatchObject({
      name: 'ApplicationFailure',
      message: 'Invalid review references',
      type: 'InvalidReviewReferences',
      nonRetryable: true,
    });
    expect(query).not.toHaveBeenCalled();
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [] },
    { rows: [{ verified: false }] },
    { rows: [{ verified: true }, { verified: true }] },
  ])(
    'does not execute when authoritative verification is absent or ambiguous: %j',
    async ({ rows }) => {
      const { activity, query } = fixture();
      query.mockResolvedValue({ rows });
      await expect(activity.completeReferenceReview(input)).rejects.toMatchObject({
        message: 'Invalid review references',
        type: 'InvalidReviewReferences',
        nonRetryable: true,
      });
      expect(executor.execute).not.toHaveBeenCalled();
    },
  );

  it('takes its own immutable input snapshot before waiting for the database', async () => {
    const { activity, query } = fixture();
    const pending = deferred<{ rows: { verified: boolean }[] }>();
    query.mockImplementation(() => pending.promise);
    const supplied = { ...input };
    const expected = await prepared();
    executor.execute.mockResolvedValue(result(expected));
    const execution = activity.completeReferenceReview(supplied);
    supplied.headSha = 'f'.repeat(40);
    supplied.snapshotId = '44444444-4444-4444-8444-444444444444';
    supplied.contentHash = 'd'.repeat(64);
    pending.resolve({ rows: [{ verified: true }] });
    expect(await execution).toEqual(result(expected));
    expect(executor.execute).toHaveBeenCalledWith(expected, expect.any(AbortSignal));
    expect(query.mock.calls[0]?.[1]?.slice(0, 5)).toEqual([
      TENANT,
      RUN,
      SNAPSHOT,
      input.headSha,
      input.contentHash,
    ]);
  });

  it('rejects an already cancelled activity without database or executor access', async () => {
    const { activity, cancellation, query } = fixture();
    cancellation.abort();
    await expect(activity.completeReferenceReview(input)).rejects.toMatchObject({
      name: 'CancelledFailure',
      message: 'Reference review cancelled',
    });
    expect(query).not.toHaveBeenCalled();
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('does not execute after cancellation during a pending database callback', async () => {
    const { activity, query, cancellation } = fixture();
    const pending = deferred<{ rows: { verified: boolean }[] }>();
    query.mockImplementation(() => pending.promise);
    const execution = activity.completeReferenceReview(input);
    const rejected = expect(execution).rejects.toMatchObject({ name: 'CancelledFailure' });
    cancellation.abort();
    pending.resolve({ rows: [{ verified: true }] });
    await rejected;
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['review id', { reviewId: 'another-review' }],
    ['head', { headSha: 'c'.repeat(40) }],
    ['run', { persistedRunId: '44444444-4444-4444-8444-444444444444' }],
    ['status', { status: 'unknown' }],
    ['incomplete pass', { status: 'incomplete' as const }],
    [
      'unconfigured execution',
      {
        status: 'incomplete' as const,
        decision: 'incomplete' as const,
        reason: 'review_execution_not_configured',
      },
    ],
    ['decision', { decision: undefined }],
    ['digest', { evidenceDigest: 'bad' }],
    ['replay', { replayed: undefined }],
    ['failed pass', { status: 'failed' as const, decision: 'non_blocking' as const }],
  ])('refuses an executor result with invalid %s', async (_name, changes) => {
    const { activity } = fixture();
    executor.execute.mockResolvedValue(
      result(await prepared(), changes as Partial<ReviewWorkflowResult>),
    );
    await expect(activity.completeReferenceReview(input)).rejects.toMatchObject({
      name: 'ApplicationFailure',
      message: 'Review execution unavailable',
      nonRetryable: false,
    });
  });

  it.each([true, false])(
    'preserves an incomplete receipt without retrying (replayed=%s)',
    async (replayed) => {
      const { activity } = fixture();
      const expected = result(await prepared(), {
        status: 'incomplete',
        decision: 'incomplete',
        reason: 'execution_incomplete',
        replayed,
      });
      executor.execute.mockResolvedValue({ ...expected, secret: CANARY });
      expect(await activity.completeReferenceReview(input)).toEqual(expected);
      expect(executor.execute).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['failed', 'cancelled', 'timed_out'] as const)(
    'preserves persisted %s as incomplete with a fixed reason',
    async (status) => {
      const { activity } = fixture();
      const value = await prepared();
      executor.execute.mockResolvedValue(
        result(value, { status, decision: 'incomplete', reason: CANARY }),
      );
      expect(await activity.completeReferenceReview(input)).toEqual({
        ...result(value, { status, decision: 'incomplete' }),
        reason: `execution_${status}`,
      });
    },
  );

  it('sanitizes database failure and does not expose its cause or secret details', async () => {
    const { activity, query } = fixture();
    query.mockRejectedValue(new Error(CANARY));
    const error: unknown = await activity
      .completeReferenceReview(input)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApplicationFailure);
    expect(error).toMatchObject({ message: 'Review execution unavailable', cause: undefined });
    expect(JSON.stringify(error)).not.toContain(CANARY);
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('aborts before database work if the initial heartbeat fails', async () => {
    vi.useFakeTimers();
    const { activity, heartbeat, query } = fixture();
    heartbeat.mockImplementation(() => {
      throw new Error(CANARY);
    });
    await expect(activity.completeReferenceReview(input)).rejects.toMatchObject({
      message: 'Review execution unavailable',
    });
    expect(query).not.toHaveBeenCalled();
    expect(executor.execute).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('heartbeats during database verification and aborts safely on heartbeat failure', async () => {
    vi.useFakeTimers();
    const { activity, heartbeat, query } = fixture();
    const pending = deferred<{ rows: { verified: boolean }[] }>();
    query.mockImplementation(() => pending.promise);
    const execution = activity.completeReferenceReview(input);
    const rejected = expect(execution).rejects.toMatchObject({
      message: 'Review execution unavailable',
    });
    heartbeat.mockImplementation(() => {
      throw new Error(CANARY);
    });
    await vi.advanceTimersByTimeAsync(500);
    pending.resolve({ rows: [{ verified: true }] });
    await rejected;
    expect(executor.execute).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for executor cleanup before reporting service cancellation', async () => {
    vi.useFakeTimers();
    const { activity, cancellation, heartbeat } = fixture();
    const pending = deferred<ReviewWorkflowResult>();
    let signal: AbortSignal | undefined;
    executor.execute.mockImplementation((_prepared: PreparedReview, active?: AbortSignal) => {
      signal = active;
      return pending.promise;
    });
    let settled = false;
    const execution = activity.completeReferenceReview(input).finally(() => {
      settled = true;
    });
    const rejected = expect(execution).rejects.toMatchObject({
      name: 'CancelledFailure',
      message: 'Reference review cancelled',
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(heartbeat).toHaveBeenCalledTimes(3);
    cancellation.abort();
    expect(signal?.aborted).toBe(true);
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve(result(await prepared()));
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });
});
