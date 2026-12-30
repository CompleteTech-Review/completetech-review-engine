import type * as Database from '@ctr/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ReviewExecutionOutcome,
  ReviewExecutionRequest,
  ReviewExecutionSnapshot,
  TenantDatabase,
} from '@ctr/db';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';

// Unit seam only: real PostgreSQL commit/rollback and RLS evidence lives in the DB suite.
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
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  seam.run.mockReset();
});

describe('explicit mock worker configuration', () => {
  it.each([
    { CTR_MOCK_TENANT_DATABASE_URL: 'postgresql://operator:secret@remote.example/db' },
    { CTR_MOCK_TENANT_DATABASE_URL: 'postgres://operator:secret@127.0.0.1/db?host=remote.example' },
    { PGHOSTADDR: '192.0.2.1' },
    { NODE_ENV: 'production' },
  ])('rejects nonlocal developer targets before opening a database', (overrides) => {
    const fixture = {
      ...environment,
      CTR_MOCK_TENANT_ID: '4bceca2b-8246-84fa-be81-1d9a5f874e6e',
      ...overrides,
    };
    expect(() => readMockWorkerConfiguration(fixture)).toThrow(
      'Invalid explicit mock review configuration',
    );
    expect(readMockWorkerConfiguration({ ...environment, ...overrides })?.tenantId).toBe(tenantId);
  });

  it('rejects live billing for the developer fixture without changing other tenants', () => {
    const fixture = { ...environment, CTR_MOCK_TENANT_ID: '4bceca2b-8246-84fa-be81-1d9a5f874e6e' };
    expect(readMockWorkerConfiguration(fixture)?.tenantId).toBe(fixture.CTR_MOCK_TENANT_ID);
    expect(() => readMockWorkerConfiguration({ ...fixture, BILLING_MODE: 'stripe' })).toThrow(
      'Invalid explicit mock review configuration',
    );
    expect(() => readMockWorkerConfiguration({ ...fixture, BILLING_MODE: ' ' })).toThrow(
      'Invalid explicit mock review configuration',
    );
    expect(readMockWorkerConfiguration({ ...environment, BILLING_MODE: 'stripe' })?.tenantId).toBe(
      tenantId,
    );
  });

  it('keeps an entirely unconfigured process disabled and ignores migration credentials', () => {
    expect(readMockWorkerConfiguration({})).toBeUndefined();
    expect(
      readMockWorkerConfiguration({ DATABASE_URL: 'postgres://migration:secret@host/db' }),
    ).toBeUndefined();
  });

  it('snapshots a valid explicit model selection and bounded deadline', () => {
    const result = readMockWorkerConfiguration({
      ...environment,
      CTR_MOCK_DATABASE_SCHEMA: 'tenant_data',
      CTR_MOCK_TIMEOUT_MS: '50',
    });
    expect(result).toMatchObject({
      tenantId,
      schema: 'tenant_data',
      execution: {
        mode: 'mock',
        model: 'ctr-mock/heuristic-v1',
        configurationVersion: 'mock-v1',
        timeoutMs: 50,
      },
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.execution)).toBe(true);
  });

  it('rejects partial, unsupported, unbounded, malformed or unsafe configuration without echoing secrets', () => {
    const cases = [
      { CTR_REVIEW_EXECUTION_MODE: 'mock' },
      { ...environment, CTR_REVIEW_EXECUTION_MODE: 'live' },
      { ...environment, CTR_MOCK_TENANT_DATABASE_URL: 'secret-canary' },
      { ...environment, CTR_MOCK_TENANT_DATABASE_URL: 'https://secret-canary.example/db' },
      { ...environment, CTR_MOCK_TENANT_ID: '../secret-canary' },
      { ...environment, CTR_MOCK_DATABASE_SCHEMA: 'public;secret-canary' },
      ...['0', '10001', '1.5', 'Infinity', ' 1', '1e3'].map((value) => ({
        ...environment,
        CTR_MOCK_TIMEOUT_MS: value,
      })),
    ];
    for (const value of cases) {
      let error: unknown;
      try {
        readMockWorkerConfiguration(value);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain('secret-canary');
      expect(String(error)).toContain('Invalid explicit mock review configuration');
    }
  });
});

describe('mock executor and persistence boundary (mocked store unit seam)', () => {
  it('rejects missing or cross-tenant run authority before calling persistence', async () => {
    const executor = createMockReviewExecutor(configuration(), database);
    const withoutRun = {
      tenantId,
      repository: binding.repository,
      pullRequestNumber: binding.pullRequestNumber,
      headSha,
    };
    for (const input of [withoutRun, { ...binding, tenantId: runId }]) {
      const prepared = await prepareReview(input);
      await expect(executor.execute(prepared)).rejects.toThrow('trusted run binding rejected');
    }
    expect(seam.run).not.toHaveBeenCalled();
  });

  it('executes with the committed context files after checking the execution snapshot', async () => {
    const load = vi.fn(async () => ({
      formatVersion: 1 as const,
      encodedContext:
        'ctr-shared-pr-context-v1\n' +
        JSON.stringify({
          headFiles: [
            { filename: 'safe.txt', availability: 'head-only', content: 'plain input\n' },
          ],
        }),
      contextHash: 'a'.repeat(64),
      byteLength: 1,
    }));
    const reordered = { ...snapshot, files: [{ content: 'plain input\n', path: 'safe.txt' }] };
    seam.run.mockImplementation(async (_request, operation) => receipt(await operation(reordered)));
    const result = await createMockReviewExecutor(configuration(), database, { load }).execute(
      await prepareReview(binding),
    );
    expect(result.status).toBe('completed');
    expect(load).toHaveBeenCalledWith(tenantId, runId, headSha, expect.any(AbortSignal));
  }, 15000);

  it('runs the controlled observed sequence in one persisted review and returns its final stage', async () => {
    seam.run.mockImplementation(async (_request, operation) => {
      const outcome = await operation(snapshot);
      expect(outcome).toMatchObject({ status: 'completed', decision: 'non_blocking' });
      expect(outcome.observations).toEqual([]);
      return receipt(outcome);
    });
    const result = await createMockReviewExecutor(
      configuration(),
      database,
      undefined,
      {} as never,
    ).execute(await prepareReview(binding));
    expect(result).toMatchObject({ status: 'completed', decision: 'non_blocking' });
    expect(seam.run).toHaveBeenCalledTimes(1);
  }, 15000);

  it('rejects context files that do not match the independently checked snapshot', async () => {
    const load = vi.fn(async () => ({
      formatVersion: 1 as const,
      encodedContext:
        'ctr-shared-pr-context-v1\n' +
        JSON.stringify({
          headFiles: [{ filename: 'other.txt', availability: 'head-only', content: 'other' }],
        }),
      contextHash: 'a'.repeat(64),
      byteLength: 1,
    }));
    seam.run.mockImplementation(async (_request, operation) => operation(snapshot));
    await expect(
      createMockReviewExecutor(configuration(), database, { load }).execute(
        await prepareReview(binding),
      ),
    ).rejects.toThrow('shared context capture mismatch');
    expect(load).toHaveBeenCalledWith(tenantId, runId, headSha, expect.any(AbortSignal));
  });

  it('stops context loading on cancellation and timeout without starting persistence', async () => {
    const prepared = await prepareReview(binding);
    const controller = new AbortController();
    const load = vi.fn(
      (_tenant: string, _run: string, _head: string, _signal?: AbortSignal) =>
        new Promise<never>(() => {}),
    );
    const executor = createMockReviewExecutor(configuration(), database, { load });
    controller.abort(new Error('cancelled context'));
    await expect(executor.execute(prepared, controller.signal)).rejects.toThrow(
      'cancelled context',
    );
    expect(load).not.toHaveBeenCalled();

    const active = new AbortController();
    const pending = executor.execute(prepared, active.signal);
    const contextSignal = load.mock.calls[0]![3]!;
    active.abort(new Error('cancelled while loading'));
    await expect(pending).rejects.toThrow('cancelled while loading');
    expect(contextSignal.aborted).toBe(true);

    const config = configuration();
    const timed = createMockReviewExecutor(
      { ...config, execution: { ...config.execution, timeoutMs: 1 } },
      database,
      { load },
    );
    await expect(timed.execute(prepared)).rejects.toThrow('Shared context load timed out');
    expect(load.mock.calls[1]![3]!.aborted).toBe(true);
    expect(seam.run).not.toHaveBeenCalled();
  });

  it('leaves a failed context preflight retryable and executes after a successful retry', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('context unavailable'))
      .mockResolvedValueOnce({
        formatVersion: 1 as const,
        encodedContext:
          'ctr-shared-pr-context-v1\n' +
          JSON.stringify({
            headFiles: [
              { filename: 'safe.txt', availability: 'head-only', content: 'plain input\n' },
            ],
          }),
        contextHash: 'a'.repeat(64),
        byteLength: 1,
      });
    seam.run.mockImplementation(async (_request, operation) => receipt(await operation(snapshot)));
    const executor = createMockReviewExecutor(configuration(), database, { load });
    const prepared = await prepareReview(binding);

    await expect(executor.execute(prepared)).rejects.toThrow('context unavailable');
    expect(seam.run).not.toHaveBeenCalled();
    expect((await executor.execute(prepared)).status).toBe('completed');
    expect(load).toHaveBeenCalledTimes(2);
    expect(seam.run).toHaveBeenCalledTimes(1);
  }, 15000);

  it('does not invoke a stage for a repository or PR binding mismatch', async () => {
    seam.run.mockImplementation(
      async (
        _request: ReviewExecutionRequest,
        operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => operation({ ...snapshot, repository: 'other/repository' }),
    );
    await expect(
      createMockReviewExecutor(configuration(), database).execute(await prepareReview(binding)),
    ).rejects.toThrow('trusted run binding rejected');
  });

  it('returns completion only after the persistence operation resolves', async () => {
    const committed = deferred<void>();
    const staged = deferred<ReviewExecutionOutcome>();
    seam.run.mockImplementation(
      async (
        _request: ReviewExecutionRequest,
        operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        const outcome = await operation(snapshot);
        staged.resolve(outcome);
        await committed.promise;
        return receipt(outcome);
      },
    );
    let resolved = false;
    const prepared = await prepareReview(binding);
    const execution = createMockReviewExecutor(configuration(), database)
      .execute(prepared)
      .then((value) => {
        resolved = true;
        return value;
      });
    const outcome = await staged.promise;
    expect(outcome.status).toBe('completed');
    expect(resolved).toBe(false);
    committed.resolve();
    expect(await execution).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'completed',
      persistedRunId: runId,
      evidenceDigest: '3'.repeat(64),
      replayed: false,
    });
  }, 15000);

  it('captures authority and reported identity before any asynchronous persistence work', async () => {
    const selected = deferred<void>();
    const released = deferred<void>();
    const prepared = await prepareReview(binding);
    const originalReviewId = prepared.reviewId;
    const localConfiguration = configuration();
    const executor = createMockReviewExecutor(localConfiguration, database);
    seam.run.mockImplementation(
      async (
        request: ReviewExecutionRequest,
        operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        expect(request.tenantId).toBe(tenantId);
        expect(request.expectedRepository).toBe(binding.repository);
        selected.resolve();
        await released.promise;
        return receipt(await operation(snapshot));
      },
    );
    const result = executor.execute(prepared);
    await selected.promise;
    expect(Object.isFrozen(localConfiguration)).toBe(true);
    Object.assign(prepared, { reviewId: 'caller-mutated-review-id', headSha: 'b'.repeat(40) });
    Object.assign(prepared.persisted!, { repository: 'caller/mutated', pullRequestNumber: 999 });
    released.resolve();
    expect(await result).toMatchObject({
      reviewId: originalReviewId,
      headSha,
      status: 'completed',
    });
  }, 15000);

  it('never substitutes an execution result for a failed commit', async () => {
    seam.run.mockImplementation(
      async (
        _request: ReviewExecutionRequest,
        operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        const outcome = await operation(snapshot);
        expect(outcome.status).toBe('completed');
        throw new Error('owned fixture commit refused');
      },
    );
    await expect(
      createMockReviewExecutor(configuration(), database).execute(await prepareReview(binding)),
    ).rejects.toThrow('owned fixture commit refused');
  }, 15000);

  it('reports a committed deadline receipt as incomplete decision without passing evidence', async () => {
    const localConfiguration = configuration();
    seam.run.mockImplementation(
      async (
        _request: ReviewExecutionRequest,
        operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        const outcome = await operation(snapshot);
        expect(outcome).toMatchObject({
          status: 'timed_out',
          decision: 'incomplete',
          result: null,
          publication: null,
        });
        return receipt(outcome);
      },
    );
    const result = await createMockReviewExecutor(
      { ...localConfiguration, execution: { ...localConfiguration.execution, timeoutMs: 1 } },
      database,
    ).execute(await prepareReview(binding));
    expect(result).toMatchObject({
      status: 'timed_out',
      decision: 'incomplete',
      reason: 'execution_timed_out',
    });
  });

  it('propagates caller cancellation through the owned operation signal', async () => {
    const controller = new AbortController();
    controller.abort();
    seam.run.mockImplementation(
      async (
        request: ReviewExecutionRequest,
        operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => {
        expect(request.signal?.aborted).toBe(true);
        const outcome = await operation(snapshot);
        expect(outcome).toMatchObject({
          status: 'cancelled',
          decision: 'incomplete',
          result: null,
          publication: null,
        });
        return receipt(outcome);
      },
    );
    const result = await createMockReviewExecutor(configuration(), database).execute(
      await prepareReview(binding),
      controller.signal,
    );
    expect(result.status).toBe('cancelled');
  });
});
