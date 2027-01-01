import type * as Database from '@ctr/db';
import type { ReviewExecutionReceipt, TenantDatabase } from '@ctr/db';
import type { RuntimeMeasurements } from '@ctr/observability';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';

const seam = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openReviewExecutionStore: () => ({ run: seam.run }),
}));

const tenantId = '00000000-0000-4000-8000-000000000001';
const runId = '00000000-0000-4000-8000-000000000002';
const headSha = 'a'.repeat(40);
const environment: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: 'postgres://tenant:password@127.0.0.1/database',
  CTR_MOCK_TENANT_ID: tenantId,
};
const database = {} as TenantDatabase;

function configuration(timeoutMs = 50) {
  const base = readMockWorkerConfiguration(environment)!;
  return { ...base, execution: { ...base.execution, timeoutMs } };
}

function preparedReview(overrideTenant = tenantId) {
  return prepareReview({
    tenantId: overrideTenant,
    repository: 'example/repository',
    pullRequestNumber: 7,
    headSha,
    persistedRunId: runId,
  });
}

function artifact() {
  return {
    formatVersion: 1 as const,
    encodedContext: 'ctr-shared-pr-context-v1\n' + JSON.stringify({ headFiles: [] }),
    contextHash: 'a'.repeat(64),
    byteLength: 0,
  };
}

function completedReceipt(): ReviewExecutionReceipt {
  return {
    runId,
    headSha,
    inputDigest: '1'.repeat(64),
    configurationDigest: '2'.repeat(64),
    evidenceDigest: '3'.repeat(64),
    outcome: { status: 'completed', decision: 'non_blocking', result: {}, publication: {} },
    replayed: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function measurementRecorder() {
  const finish = vi.fn();
  const measurements: RuntimeMeasurements = {
    beginHttp: () => ({ finish: () => undefined }),
    beginExecution: () => ({ finish }),
  };
  return { measurements, finish };
}

afterEach(() => {
  vi.useRealTimers();
  seam.run.mockReset();
});

describe('worker context acquisition failure measurements', () => {
  it('finishes one bounded measurement per admitted context attempt and none for rejected bindings', async () => {
    const { measurements, finish } = measurementRecorder();
    const callerLoad = deferred<ReturnType<typeof artifact>>();
    const failedLoad = vi.fn().mockRejectedValueOnce(new Error('context unavailable'));
    const deadlineLoad = deferred<ReturnType<typeof artifact>>();
    const retryLoad = vi.fn().mockResolvedValueOnce(artifact());
    const load = vi
      .fn()
      .mockImplementationOnce(() => callerLoad.promise)
      .mockImplementationOnce(failedLoad)
      .mockImplementationOnce(() => deadlineLoad.promise)
      .mockImplementationOnce(retryLoad);
    seam.run.mockResolvedValue(completedReceipt());
    const executor = createMockReviewExecutor(
      configuration(5),
      database,
      { load },
      undefined,
      undefined,
      measurements,
    );
    const prepared = await preparedReview();

    const caller = new AbortController();
    const cancelled = executor.execute(prepared, caller.signal);
    caller.abort(new Error('caller stopped'));
    await expect(cancelled).rejects.toThrow('caller stopped');
    expect(finish).toHaveBeenNthCalledWith(1, 'cancelled');

    await expect(executor.execute(prepared)).rejects.toThrow('context unavailable');
    expect(finish).toHaveBeenNthCalledWith(2, 'failed');

    vi.useFakeTimers();
    const deadline = executor.execute(prepared);
    const deadlineRejection = expect(deadline).rejects.toThrow('Shared context load timed out');
    await vi.advanceTimersByTimeAsync(5);
    await deadlineRejection;
    expect(finish).toHaveBeenNthCalledWith(3, 'failed');

    deadlineLoad.resolve(artifact());
    await Promise.resolve();
    await Promise.resolve();
    expect(finish).toHaveBeenCalledTimes(3);
    expect(seam.run).not.toHaveBeenCalled();

    const retryExecutor = createMockReviewExecutor(
      configuration(),
      database,
      { load: retryLoad },
      undefined,
      undefined,
      measurements,
    );
    expect((await retryExecutor.execute(prepared)).status).toBe('completed');
    expect(finish).toHaveBeenNthCalledWith(4, 'completed');
    expect(finish).toHaveBeenCalledTimes(4);

    const startsBeforeRefusal = finish.mock.calls.length;
    await expect(
      executor.execute(await preparedReview('99999999-0000-4000-8000-000000000000')),
    ).rejects.toThrow('Mock review trusted run binding rejected');
    expect(finish).toHaveBeenCalledTimes(startsBeforeRefusal);
    expect(load).toHaveBeenCalledTimes(3);
    expect(seam.run).toHaveBeenCalledTimes(1);
  });

  it('keeps disabled and throwing measurements from changing context failure and retry results', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('first load failed'))
      .mockResolvedValueOnce(artifact());
    seam.run.mockResolvedValue(completedReceipt());
    const throwing: RuntimeMeasurements = {
      beginHttp: () => ({ finish: () => undefined }),
      beginExecution: () => ({
        finish: () => {
          throw new Error('measurement sink failed');
        },
      }),
    };
    const prepared = await preparedReview();
    const disabledExecutor = createMockReviewExecutor(
      configuration(),
      database,
      { load },
      undefined,
      undefined,
    );
    await expect(disabledExecutor.execute(prepared)).rejects.toThrow('first load failed');
    expect((await disabledExecutor.execute(prepared)).status).toBe('completed');

    const throwingLoad = vi
      .fn()
      .mockRejectedValueOnce(new Error('first load failed'))
      .mockResolvedValueOnce(artifact());
    const throwingExecutor = createMockReviewExecutor(
      configuration(),
      database,
      { load: throwingLoad },
      undefined,
      undefined,
      throwing,
    );
    await expect(throwingExecutor.execute(prepared)).rejects.toThrow('first load failed');
    expect((await throwingExecutor.execute(prepared)).status).toBe('completed');
    expect(load).toHaveBeenCalledTimes(2);
    expect(throwingLoad).toHaveBeenCalledTimes(2);
    expect(seam.run).toHaveBeenCalledTimes(2);
  });
});
