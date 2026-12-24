import type * as Database from '@ctr/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantDatabase } from '@ctr/db';
import {
  createSnapshotAdmissionService,
  createSnapshotAdmissionServiceInternal,
  readSnapshotAdmissionConfiguration,
  runSnapshotAdmission,
} from '../src/admit-snapshot.js';
import { readMockWorkerConfiguration } from '../src/mock-execution.js';

const seam = vi.hoisted(() => ({
  admit: vi.fn(),
  recordAreas: vi.fn(),
  capture: vi.fn(),
  captureClose: vi.fn(),
  captureFactory: vi.fn(),
  openDatabase: vi.fn(),
  execute: vi.fn(),
}));
vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openChangeAreaStore: () => ({ record: seam.recordAreas }),
  openCommitSnapshotStore: () => ({ admit: seam.admit }),
  openTenantDatabase: seam.openDatabase,
  openReviewExecutionStore: () => ({ run: seam.execute }),
}));
vi.mock('@ctr/github-app', () => ({
  createAdmissionCaptureClient: seam.captureFactory,
}));

const tenantId = '00000000-0000-4000-8000-000000000001';
const repositoryId = '00000000-0000-4000-8000-000000000002';
const runId = '00000000-0000-4000-8000-000000000003';
const snapshotId = '00000000-0000-4000-8000-000000000004';
const expectedHeadSha = 'a'.repeat(40);
const connectionString = 'postgres://runtime:SYNTHETIC_SECRET@127.0.0.1/tenant';
const environment = {
  CTR_SNAPSHOT_TENANT_ID: tenantId,
  CTR_SNAPSHOT_TENANT_DATABASE_URL: connectionString,
};
const mockEnvironment = {
  ...environment,
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_ID: tenantId,
  CTR_MOCK_TENANT_DATABASE_URL: connectionString,
};
const request = { app: 'review' as const, repositoryId, pullNumber: 7, expectedHeadSha };
const binding = {
  app: 'review' as const,
  installationId: 31,
  repositoryId: 47,
  githubAppId: 59,
  owner: 'owner',
  repo: 'repository',
};
const receipt = {
  tenantId,
  runId,
  snapshotId,
  headSha: expectedHeadSha,
  contentHash: 'b'.repeat(64),
  repository: 'owner/repository',
  pullNumber: 7,
  replayed: false,
};
const captured = {
  snapshot: { content: 'SYNTHETIC_PRIVATE_SOURCE' },
  pullRequest: {
    title: 'Real acquisition fixture',
    authorLogin: 'author',
    baseRef: 'main',
    headRef: 'feature',
    state: 'open' as const,
  },
};
const initialExitCode = process.exitCode;
const pools: { close: ReturnType<typeof vi.fn> }[] = [];

beforeEach(() => {
  for (const mock of Object.values(seam)) mock.mockReset();
  pools.length = 0;
  seam.capture.mockResolvedValue(captured);
  seam.captureFactory.mockImplementation(() => ({
    capture: seam.capture,
    close: seam.captureClose,
  }));
  seam.openDatabase.mockImplementation(() => {
    const pool = { close: vi.fn().mockResolvedValue(undefined) };
    pools.push(pool);
    return pool;
  });
  seam.admit.mockImplementation(async (input, operation) => {
    await operation(binding, input.signal ?? new AbortController().signal);
    return receipt;
  });
  seam.recordAreas.mockResolvedValue({ runId, headSha: expectedHeadSha, replayed: false });
  seam.execute.mockResolvedValue({
    runId,
    headSha: expectedHeadSha,
    evidenceDigest: 'c'.repeat(64),
    replayed: false,
    outcome: { status: 'completed', decision: 'non_blocking' },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = initialExitCode;
});

const configuration = () => readSnapshotAdmissionConfiguration(environment);
const database = {} as TenantDatabase;

describe('explicit operator admission configuration', () => {
  it('keeps file analysis unavailable outside disposable local fixtures pending retention support', async () => {
    const normal = createSnapshotAdmissionService(configuration(), database);
    expect(normal).not.toHaveProperty('admitAndPlanReview');
    const remote = createSnapshotAdmissionServiceInternal(
      { ...configuration(), connectionString: 'postgres://service@example.invalid/tenant' },
      database,
      seam.captureFactory,
    );
    const local = createSnapshotAdmissionServiceInternal(
      configuration(),
      database,
      seam.captureFactory,
    );
    try {
      // Rejection must happen before accessing any capability or opening a connection.
      vi.stubEnv('CTR_FIXTURE_TESTS', '1');
      await expect(remote.admitAndPlanReview(request, {} as never)).rejects.toMatchObject({
        reason: 'configuration',
      });
      // A local configuration cannot authorize a separately injected database.
      await expect(local.admitAndPlanReview(request, {} as never)).rejects.toMatchObject({
        reason: 'configuration',
      });
      vi.stubEnv('NODE_ENV', 'production');
      await expect(local.admitAndPlanReview(request, {} as never)).rejects.toMatchObject({
        reason: 'configuration',
      });
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('CTR_FIXTURE_TESTS', undefined);
      vi.stubEnv('DB_TESTS_REQUIRED', undefined);
      await expect(local.admitAndPlanReview(request, {} as never)).rejects.toMatchObject({
        reason: 'configuration',
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(seam.admit).not.toHaveBeenCalled();
    expect(seam.captureFactory).not.toHaveBeenCalled();
  });
  it.each([
    {},
    { DATABASE_URL: connectionString },
    { CTR_SNAPSHOT_TENANT_ID: tenantId },
    { CTR_SNAPSHOT_TENANT_DATABASE_URL: connectionString },
    { ...environment, CTR_SNAPSHOT_TENANT_ID: 'invalid' },
    { ...environment, CTR_SNAPSHOT_TENANT_DATABASE_URL: 'SYNTHETIC_SECRET' },
    { ...environment, CTR_SNAPSHOT_DATABASE_SCHEMA: 'tenant;SELECT' },
  ])('rejects missing, malformed or migration-only authority without effects (%j)', (value) => {
    expect(() => readSnapshotAdmissionConfiguration(value)).toThrow(
      'Snapshot admission configuration',
    );
    expect(seam.openDatabase).not.toHaveBeenCalled();
  });

  it.each([
    { CTR_SNAPSHOT_TENANT_DATABASE_URL: 'postgresql://operator:secret@remote.example/db' },
    {
      CTR_SNAPSHOT_TENANT_DATABASE_URL:
        'postgres://operator:secret@127.0.0.1/db?host=remote.example',
    },
    { PGHOSTADDR: '192.0.2.1' },
    { NODE_ENV: 'production' },
  ])('rejects nonlocal developer targets before opening a database', (overrides) => {
    const fixture = {
      ...environment,
      CTR_SNAPSHOT_TENANT_ID: '4bceca2b-8246-84fa-be81-1d9a5f874e6e',
      ...overrides,
    };
    expect(() => readSnapshotAdmissionConfiguration(fixture)).toThrow(
      'Snapshot admission configuration',
    );
    expect(readSnapshotAdmissionConfiguration({ ...environment, ...overrides })?.tenantId).toBe(
      tenantId,
    );
  });

  it('rejects live billing for the developer fixture without changing other tenants', () => {
    const fixture = {
      ...environment,
      CTR_SNAPSHOT_TENANT_ID: '4bceca2b-8246-84fa-be81-1d9a5f874e6e',
    };
    expect(readSnapshotAdmissionConfiguration(fixture).tenantId).toBe(
      fixture.CTR_SNAPSHOT_TENANT_ID,
    );
    expect(() =>
      readSnapshotAdmissionConfiguration({ ...fixture, BILLING_MODE: 'stripe' }),
    ).toThrow('Snapshot admission configuration');
    expect(() => readSnapshotAdmissionConfiguration({ ...fixture, BILLING_MODE: ' ' })).toThrow(
      'Snapshot admission configuration',
    );
    expect(
      readSnapshotAdmissionConfiguration({ ...environment, BILLING_MODE: 'stripe' }).tenantId,
    ).toBe(tenantId);
  });

  it('freezes a separate tenant-bound configuration without retaining the environment', () => {
    const source = { ...environment, CTR_SNAPSHOT_DATABASE_SCHEMA: 'tenant_data' };
    const result = readSnapshotAdmissionConfiguration(source);
    source.CTR_SNAPSHOT_TENANT_ID = repositoryId;
    source.CTR_SNAPSHOT_TENANT_DATABASE_URL = 'postgres://other:secret@elsewhere/other';
    expect(result).toEqual({ tenantId, connectionString, schema: 'tenant_data' });
    expect(Object.isFrozen(result)).toBe(true);
  });
});

describe('supported capture to durable admission caller', () => {
  it('uses only the checked store binding and passes the owned acquisition signal', async () => {
    const acquired = new AbortController();
    seam.admit.mockImplementation(async (input, operation) => {
      expect(input.tenantId).toBe(tenantId);
      expect(input.repositoryId).toBe(repositoryId);
      expect(await operation(binding, acquired.signal)).toBe(captured);
      return receipt;
    });
    const result = await createSnapshotAdmissionService(configuration(), database).admit(request);
    expect(result).toBe(receipt);
    expect(seam.captureFactory).toHaveBeenCalledWith(binding);
    expect(seam.capture).toHaveBeenCalledWith({ pullNumber: 7, expectedHeadSha }, acquired.signal);
    expect(seam.captureClose).toHaveBeenCalledTimes(1);
    expect(seam.recordAreas).toHaveBeenCalledWith({
      tenantId,
      runId,
      expectedHeadSha,
    });
  });

  it('snapshots fixed tenant and request before acquisition yields', async () => {
    const config = { ...configuration() };
    const mutable = { ...request };
    const service = createSnapshotAdmissionService(config, database);
    const operation = service.admit(mutable);
    config.tenantId = repositoryId;
    mutable.repositoryId = snapshotId;
    mutable.expectedHeadSha = 'f'.repeat(40);
    await operation;
    expect(seam.admit.mock.calls[0]?.[0]).toMatchObject({ ...request, tenantId });
    expect(seam.capture.mock.calls[0]?.[0]).toEqual({ pullNumber: 7, expectedHeadSha });
    expect(seam.recordAreas).toHaveBeenCalledWith({ tenantId, runId, expectedHeadSha });
  });

  it.each(['capture', 'commit', 'classification'] as const)(
    'rejects %s failure without mock execution or private error output',
    async (stage) => {
      if (stage === 'capture') seam.capture.mockRejectedValue(new Error('SYNTHETIC_SECRET'));
      else if (stage === 'commit')
        seam.admit.mockRejectedValue(new Error('postgres://SYNTHETIC_SECRET'));
      else seam.recordAreas.mockRejectedValue(new Error('SYNTHETIC_PRIVATE_SOURCE'));
      const service = createSnapshotAdmissionService(configuration(), database);
      await expect(
        service.admitAndExecuteMock(
          request,
          readMockWorkerConfiguration(mockEnvironment)!,
          database,
        ),
      ).rejects.toMatchObject({ message: 'Snapshot admission admission_failed' });
      expect(seam.execute).not.toHaveBeenCalled();
      expect(seam.captureClose).toHaveBeenCalledTimes(stage === 'commit' ? 0 : 1);
    },
  );

  it('does not acquire or execute after cancellation', async () => {
    const service = createSnapshotAdmissionService(configuration(), database);
    await expect(service.admit(request, AbortSignal.abort())).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(seam.admit).not.toHaveBeenCalled();
    expect(seam.captureFactory).not.toHaveBeenCalled();
    expect(seam.recordAreas).not.toHaveBeenCalled();
    expect(seam.execute).not.toHaveBeenCalled();
  });

  it('waits for classification commit before handing off an admitted run', async () => {
    let completeClassification!: () => void;
    const classificationCommitted = new Promise<void>((resolve) => {
      completeClassification = resolve;
    });
    seam.recordAreas.mockImplementation(async () => {
      expect(seam.execute).not.toHaveBeenCalled();
      await classificationCommitted;
      return { runId, headSha: expectedHeadSha, replayed: false };
    });
    const pending = createSnapshotAdmissionService(configuration(), database).admitAndExecuteMock(
      request,
      readMockWorkerConfiguration(mockEnvironment)!,
      database,
    );
    await vi.waitFor(() => expect(seam.recordAreas).toHaveBeenCalledTimes(1));
    expect(seam.execute).not.toHaveBeenCalled();
    completeClassification();
    await pending;
    expect(seam.execute).toHaveBeenCalledTimes(1);
  });

  it('retries the persisted run after classification fails without executing it early', async () => {
    seam.recordAreas
      .mockRejectedValueOnce(new Error('classification unavailable'))
      .mockResolvedValueOnce({ runId, headSha: expectedHeadSha, replayed: true });
    const service = createSnapshotAdmissionService(configuration(), database);
    const mock = readMockWorkerConfiguration(mockEnvironment)!;
    await expect(service.admitAndExecuteMock(request, mock, database)).rejects.toMatchObject({
      reason: 'admission_failed',
    });
    expect(seam.execute).not.toHaveBeenCalled();
    seam.admit.mockResolvedValueOnce({ ...receipt, replayed: true });
    const result = await service.admitAndExecuteMock(request, mock, database);
    expect(result.admission).toEqual({ ...receipt, replayed: true });
    expect(seam.recordAreas).toHaveBeenCalledTimes(2);
    expect(seam.recordAreas.mock.calls[0]).toEqual(seam.recordAreas.mock.calls[1]);
    expect(seam.execute).toHaveBeenCalledTimes(1);
  });

  it('forwards cancellation and refuses handoff when it races classification commit', async () => {
    const controller = new AbortController();
    seam.recordAreas.mockImplementation(async (value) => {
      expect(value.signal).toBe(controller.signal);
      controller.abort();
      return { runId, headSha: expectedHeadSha, replayed: false };
    });
    await expect(
      createSnapshotAdmissionService(configuration(), database).admitAndExecuteMock(
        request,
        readMockWorkerConfiguration(mockEnvironment)!,
        database,
        controller.signal,
      ),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(seam.execute).not.toHaveBeenCalled();
    expect(seam.recordAreas).toHaveBeenCalledTimes(1);
  });

  it('does not start execution if cancellation races the admission commit result', async () => {
    const controller = new AbortController();
    seam.admit.mockImplementation(async () => {
      controller.abort();
      return receipt;
    });
    const service = createSnapshotAdmissionService(configuration(), database);
    await expect(
      service.admitAndExecuteMock(
        request,
        readMockWorkerConfiguration(mockEnvironment)!,
        database,
        controller.signal,
      ),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(seam.execute).not.toHaveBeenCalled();
    expect(seam.recordAreas).not.toHaveBeenCalled();
  });

  it.each([
    { ...mockEnvironment, CTR_MOCK_TENANT_ID: repositoryId },
    { ...mockEnvironment, CTR_MOCK_TENANT_DATABASE_URL: 'postgres://different:secret@host/other' },
    { ...mockEnvironment, CTR_MOCK_DATABASE_SCHEMA: 'different' },
  ])('rejects another execution tenant or database before admission (%j)', async (value) => {
    const service = createSnapshotAdmissionService(configuration(), database);
    await expect(
      service.admitAndExecuteMock(request, readMockWorkerConfiguration(value)!, database),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(seam.admit).not.toHaveBeenCalled();
  });

  it('starts actual configured executor only after the admission promise commits', async () => {
    let committed = false;
    seam.admit.mockImplementation(async () => {
      expect(seam.execute).not.toHaveBeenCalled();
      await Promise.resolve();
      committed = true;
      return receipt;
    });
    seam.execute.mockImplementation(async (input) => {
      expect(committed).toBe(true);
      expect(input).toMatchObject({
        tenantId,
        runId,
        expectedHeadSha,
        expectedRepository: 'owner/repository',
        expectedPullRequestNumber: 7,
      });
      return {
        ...receipt,
        evidenceDigest: 'c'.repeat(64),
        outcome: { status: 'completed', decision: 'non_blocking' },
      };
    });
    const result = await createSnapshotAdmissionService(
      configuration(),
      database,
    ).admitAndExecuteMock(request, readMockWorkerConfiguration(mockEnvironment)!, database);
    expect(result.execution).toMatchObject({
      status: 'completed',
      decision: 'non_blocking',
      persistedRunId: runId,
    });
  });

  it('exposes a source-only test seam without changing production origin configuration', async () => {
    const customFactory = vi.fn(() => ({ capture: seam.capture, close: seam.captureClose }));
    await createSnapshotAdmissionServiceInternal(configuration(), database, customFactory).admit(
      request,
    );
    expect(customFactory).toHaveBeenCalledWith(binding);
    expect(seam.captureFactory).not.toHaveBeenCalled();
  });
});

describe('actual operator command function', () => {
  const args = ['review', repositoryId, '7', expectedHeadSha] as const;

  it.each([
    { ...environment },
    { ...mockEnvironment, CTR_MOCK_TENANT_ID: repositoryId },
    { ...mockEnvironment, CTR_MOCK_TENANT_DATABASE_URL: 'postgres://elsewhere/other' },
    { ...mockEnvironment, CTR_MOCK_DATABASE_SCHEMA: 'elsewhere' },
  ])('rejects unconfigured or mismatched mock before opening a pool (%j)', async (value) => {
    await expect(runSnapshotAdmission([...args, 'execute-mock'], value)).rejects.toThrow();
    expect(seam.openDatabase).not.toHaveBeenCalled();
    expect(seam.admit).not.toHaveBeenCalled();
  });

  it('publishes only durable identifiers and closes the exclusively owned admission pool', async () => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    seam.admit.mockResolvedValue({ ...receipt, rawDocument: 'SYNTHETIC_PRIVATE_SOURCE' });
    await runSnapshotAdmission([...args, 'admit'], environment);
    expect(seam.openDatabase).toHaveBeenCalledWith({
      connectionString,
      schema: 'public',
      maxConnections: 1,
      transactionTimeoutMs: 60000,
    });
    const encoded = String(output.mock.calls[0]?.[0]);
    expect(JSON.parse(encoded)).toEqual({ admission: receipt });
    expect(encoded).not.toMatch(/SYNTHETIC_PRIVATE_SOURCE|SYNTHETIC_SECRET/);
    expect(pools[0]?.close).toHaveBeenCalledTimes(1);
    expect(seam.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['completed', 'non_blocking', undefined],
    ['completed', 'blocking', 1],
    ['incomplete', 'incomplete', 1],
    ['failed', 'incomplete', 1],
    ['cancelled', 'incomplete', 1],
    ['timed_out', 'incomplete', 1],
  ] as const)(
    'retains actual %s/%s outcome and truthful exit status',
    async (status, decision, exitCode) => {
      const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      seam.execute.mockResolvedValue({
        runId,
        headSha: expectedHeadSha,
        evidenceDigest: 'c'.repeat(64),
        replayed: false,
        outcome: { status, decision, reason: 'execution_failed' },
      });
      await runSnapshotAdmission([...args, 'execute-mock'], mockEnvironment);
      const encoded = String(output.mock.calls[0]?.[0]);
      expect(JSON.parse(encoded)).toMatchObject({
        admission: receipt,
        execution: { status, decision, persistedRunId: runId },
      });
      expect(encoded).not.toMatch(/SYNTHETIC_PRIVATE_SOURCE|SYNTHETIC_SECRET|execution_failed/);
      expect(process.exitCode).toBe(exitCode ?? initialExitCode);
      expect(pools).toHaveLength(2);
      for (const pool of pools) expect(pool.close).toHaveBeenCalledTimes(1);
    },
  );

  it('closes both pools and emits no success when execution cannot commit', async () => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    seam.execute.mockRejectedValue(new Error('postgres://SYNTHETIC_SECRET'));
    await expect(
      runSnapshotAdmission([...args, 'execute-mock'], mockEnvironment),
    ).rejects.toMatchObject({ reason: 'execution_failed' });
    expect(output).not.toHaveBeenCalled();
    for (const pool of pools) expect(pool.close).toHaveBeenCalledTimes(1);
  });

  it('closes admission and emits no success when classification cannot commit', async () => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    seam.recordAreas.mockRejectedValue(new Error('SYNTHETIC_PRIVATE_SOURCE'));
    await expect(runSnapshotAdmission([...args, 'admit'], environment)).rejects.toMatchObject({
      message: 'Snapshot admission admission_failed',
    });
    expect(output).not.toHaveBeenCalled();
    expect(seam.execute).not.toHaveBeenCalled();
    expect(pools).toHaveLength(1);
    expect(pools[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('still closes admission when mock-pool shutdown fails and hides native diagnostics', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    seam.openDatabase.mockImplementation(() => {
      const pool = {
        close:
          pools.length === 0
            ? vi.fn().mockResolvedValue(undefined)
            : vi.fn().mockRejectedValue(new Error('postgres://SYNTHETIC_SECRET')),
      };
      pools.push(pool);
      return pool;
    });
    await expect(
      runSnapshotAdmission([...args, 'execute-mock'], mockEnvironment),
    ).rejects.toMatchObject({ message: 'Snapshot admission admission_failed' });
    expect(pools).toHaveLength(2);
    for (const pool of pools) expect(pool.close).toHaveBeenCalledTimes(1);
  });
});
