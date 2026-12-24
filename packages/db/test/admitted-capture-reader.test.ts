import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyStoredCapture } from '../src/stored-capture-verifier.js';
import { openAdmittedCaptureReader } from '../src/admitted-capture-reader.js';
import { finalizeAdmittedReaderFixture } from './support/admitted-reader-finalizers.js';

const fake = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  end: vi.fn(),
  connect: vi.fn(),
  construct: vi.fn(),
  listen: vi.fn(),
}));
vi.mock('pg', () => ({
  Pool: class {
    constructor() {
      fake.construct();
    }
    on() {
      fake.listen();
    }
    connect = fake.connect;
    end = fake.end;
  },
}));
vi.mock('../src/tenant-database.js', () => ({ assertTenantRole: async () => {} }));
const tenantId = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';
const head = 'a'.repeat(40);
const request = { tenantId, runId, expectedHeadSha: head };
const binding = {
  app: 'review' as const,
  installationId: 1,
  repositoryId: 2,
  githubAppId: 3,
  owner: 'org',
  repo: 'repo',
};
const value = {
  schemaVersion: 1,
  app: 'review',
  installationId: 1,
  repositoryId: 2,
  owner: 'org',
  repo: 'repo',
  pullNumber: 4,
  headSha: head,
  baseSha: 'b'.repeat(40),
  mergeBaseSha: 'c'.repeat(40),
  files: [],
  diff: 'é\n',
};
const document = JSON.stringify(value);
const hash = createHash('sha256').update(document).digest('hex');

describe('stored capture canonical verifier', () => {
  it('accepts exact canonical multibyte bytes and rejects mismatched hash, binding and JSON text', () => {
    const context = { tenantId, pullNumber: 4, expectedHeadSha: head };
    expect(() => verifyStoredCapture(document, hash, binding, context)).not.toThrow();
    expect(() => verifyStoredCapture(document, '0'.repeat(64), binding, context)).toThrow();
    expect(() =>
      verifyStoredCapture(document, hash, { ...binding, repositoryId: 9 }, context),
    ).toThrow();
    expect(() =>
      verifyStoredCapture(
        document + ' ',
        createHash('sha256')
          .update(document + ' ')
          .digest('hex'),
        binding,
        context,
      ),
    ).toThrow();
    const duplicate = document.replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1');
    expect(() =>
      verifyStoredCapture(
        duplicate,
        createHash('sha256').update(duplicate).digest('hex'),
        binding,
        context,
      ),
    ).toThrow();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function client() {
  return { query: fake.query, release: fake.release, on: vi.fn(), removeListener: vi.fn() };
}

describe('public reader ownership with synthetic client', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fake.connect.mockResolvedValue(client());
    fake.end.mockResolvedValue(undefined);
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
      if (sql === 'ROLLBACK') return { command: 'ROLLBACK', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
  });
  it('holds the lease through a delayed query and rejects concurrent admission', async () => {
    let resolveRead!: (value: { rows: never[] }) => void;
    const delayed = new Promise<{ rows: never[] }>((resolve) => {
      resolveRead = resolve;
    });
    fake.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM "private_schema".review_runs')) return delayed;
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    const pending = reader.read(request);
    await vi.waitFor(() =>
      expect(
        fake.query.mock.calls.some(([sql]) =>
          String(sql).includes('FROM "private_schema".review_runs'),
        ),
      ).toBe(true),
    );
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.release).not.toHaveBeenCalled();
    resolveRead({ rows: [] });
    await expect(pending).rejects.toMatchObject({ reason: 'not_ready' });
    expect(fake.release).toHaveBeenCalledOnce();
    await reader.close();
  });
  it('retains admission while checkout is unresolved and close awaits it', async () => {
    const gate = deferred<ReturnType<typeof client>>();
    fake.connect.mockReturnValue(gate.promise);
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    const pending = reader.read(request);
    const done = reader.close();
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.release).not.toHaveBeenCalled();
    expect(fake.end).not.toHaveBeenCalled();
    gate.resolve(client());
    await expect(pending).rejects.toMatchObject({ reason: 'not_ready' });
    await done;
    expect(fake.end).toHaveBeenCalledOnce();
  });
  it('discards a checkout that completes after cancellation exactly once', async () => {
    const gate = deferred<ReturnType<typeof client>>();
    fake.connect.mockReturnValue(gate.promise);
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    const controller = new AbortController();
    const pending = reader.read(request, controller.signal);
    controller.abort();
    gate.resolve(client());
    await expect(pending).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.query).not.toHaveBeenCalled();
    expect(fake.release).toHaveBeenCalledExactlyOnceWith(true);
    await reader.close();
  });
  it('discards a cancelled in-flight query without issuing a concurrent rollback', async () => {
    const gate = deferred<{ rows: never[] }>();
    fake.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM "private_schema".review_runs')) return gate.promise;
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    const controller = new AbortController();
    const pending = reader.read(request, controller.signal);
    await vi.waitFor(() =>
      expect(
        fake.query.mock.calls.some(([sql]) =>
          String(sql).includes('FROM "private_schema".review_runs'),
        ),
      ).toBe(true),
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.query).not.toHaveBeenCalledWith('ROLLBACK');
    expect(fake.release).toHaveBeenCalledExactlyOnceWith(true);
    await reader.close();
    gate.resolve({ rows: [] });
    await Promise.resolve();
    expect(fake.release).toHaveBeenCalledOnce();
  });
  it('times out a stalled query and discards its client', async () => {
    vi.useFakeTimers();
    try {
      fake.query.mockReturnValue(new Promise(() => {}));
      const reader = await openAdmittedCaptureReader({
        connectionString: 'postgres://local',
        schema: 'private_schema',
      });
      const result = reader.read(request).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5001);
      expect(await result).toMatchObject({ reason: 'unavailable' });
      expect(fake.release).toHaveBeenCalledExactlyOnceWith(true);
      await reader.close();
    } finally {
      vi.useRealTimers();
    }
  });
  it('awaits commit before reset, release and not_ready', async () => {
    const gate = deferred<{ command: string; rows: never[] }>();
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'COMMIT') return gate.promise;
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    const pending = reader.read(request);
    await vi.waitFor(() => expect(fake.query).toHaveBeenCalledWith('COMMIT'));
    expect(fake.release).not.toHaveBeenCalled();
    gate.resolve({ command: 'COMMIT', rows: [] });
    await expect(pending).rejects.toMatchObject({ reason: 'not_ready' });
    await reader.close();
  });
  it('awaits rollback on query failure before discarding the client', async () => {
    const gate = deferred<{ command: string; rows: never[] }>();
    fake.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM "private_schema".review_runs')) throw Error('private query detail');
      if (sql === 'ROLLBACK') return gate.promise;
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    const pending = reader.read(request);
    await vi.waitFor(() => expect(fake.query).toHaveBeenCalledWith('ROLLBACK'));
    expect(fake.release).not.toHaveBeenCalled();
    gate.resolve({ command: 'ROLLBACK', rows: [] });
    await expect(pending).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Admitted capture unavailable',
    });
    expect(fake.release).toHaveBeenCalledWith(true);
    await reader.close();
  });
  for (const afterEffect of [false, true])
    it(`quarantines uncertain release (after effect: ${afterEffect})`, async () => {
      let effective = false;
      fake.release
        .mockImplementationOnce(() => {
          effective = afterEffect;
          throw Error('private release detail');
        })
        .mockImplementation(() => {
          effective = true;
        });
      const reader = await openAdmittedCaptureReader({
        connectionString: 'postgres://local',
        schema: 'private_schema',
      });
      await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
      expect(effective).toBe(afterEffect);
      expect(fake.release).toHaveBeenCalledTimes(1);
      await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
      let closed = false;
      void reader.close().then(() => {
        closed = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(closed).toBe(false);
      expect(fake.end).not.toHaveBeenCalled();
    });
  it('quarantines a throwing discard without a second release or successful close', async () => {
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'ROLLBACK') throw Error('private rollback marker');
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      if (sql.includes('FROM "private_schema".review_runs')) throw Error('private query marker');
      return { rows: [] };
    });
    fake.release
      .mockImplementationOnce(() => {
        throw Error('private discard marker');
      })
      .mockImplementation(() => {});
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    await expect(reader.read(request)).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Admitted capture unavailable',
    });
    expect(fake.release).toHaveBeenCalledTimes(1);
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
    let closed = false;
    void reader.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(closed).toBe(false);
    expect(fake.end).not.toHaveBeenCalled();
  });
  it('discards on failed reset after commit without reporting not_ready', async () => {
    let discards = 0;
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'DISCARD ALL' && ++discards === 2) throw Error('private details');
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    await expect(reader.read(request)).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Admitted capture unavailable',
    });
    expect(fake.release).toHaveBeenCalledWith(true);
    await reader.close();
  });
});

describe('initialization and owned finalizers', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fake.end.mockResolvedValue(undefined);
  });
  it('sanitizes constructor failure', async () => {
    fake.construct.mockImplementation(() => {
      throw Error('private-constructor-marker');
    });
    const error = await openAdmittedCaptureReader({
      connectionString: 'postgres://secret',
      schema: 'private_schema',
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: 'unavailable', message: 'Admitted capture unavailable' });
    expect(JSON.stringify(error)).not.toContain('private-constructor-marker');
    expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
  });
  it('awaits pool termination after listener setup failure before rejecting', async () => {
    const gate = deferred<void>();
    fake.end.mockReturnValue(gate.promise);
    fake.listen.mockImplementation(() => {
      throw Error('private-listener-marker');
    });
    let settled = false;
    const pending = openAdmittedCaptureReader({
      connectionString: 'postgres://secret',
      schema: 'private_schema',
    }).catch((error: unknown) => {
      settled = true;
      return error;
    });
    await Promise.resolve();
    expect(fake.end).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
    gate.resolve();
    const error = await pending;
    expect(error).toMatchObject({ reason: 'unavailable', message: 'Admitted capture unavailable' });
    expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
  });
  it('attempts every finalizer and retains primary and both cleanup failures', async () => {
    const primary = Error('primary'),
      one = Error('reader'),
      two = Error('fixture');
    const second = vi.fn(async () => {
      throw two;
    });
    const failure = await finalizeAdmittedReaderFixture(primary, [
      async () => {
        throw one;
      },
      second,
    ]).catch((error: unknown) => error);
    expect(second).toHaveBeenCalledOnce();
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([primary, one, two]);
  });
});

describe('valid capture transaction ownership', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fake.connect.mockResolvedValue(client());
    fake.end.mockResolvedValue(undefined);
  });
  function row() {
    return {
      snapshot_id: '33333333-3333-4333-8333-333333333333',
      repository_id: '44444444-4444-4444-8444-444444444444',
      installation_id: '55555555-5555-4555-8555-555555555555',
      head_sha: head,
      pull_number: 4,
      github_app_id: '3',
      github_installation_id: '1',
      github_repository_id: '2',
      full_name: 'org/repo',
      document,
      content_hash: hash,
      consistent: true,
    };
  }
  it('withholds a valid capture until commit, final reset and release', async () => {
    const commit = deferred<{ command: string; rows: never[] }>();
    const reset = deferred<{ command: string; rows: never[] }>();
    let resets = 0;
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'DISCARD ALL')
        return ++resets === 1 ? { command: 'DISCARD', rows: [] } : reset.promise;
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return commit.promise;
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      if (sql.includes('FROM "private_schema".review_runs')) return { rows: [row()] };
      return { rows: [] };
    });
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    let settled = false;
    const pending = reader.read(request).then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(fake.query).toHaveBeenCalledWith('COMMIT'));
    expect(settled).toBe(false);
    expect(fake.release).not.toHaveBeenCalled();
    commit.resolve({ command: 'COMMIT', rows: [] });
    await vi.waitFor(() => expect(resets).toBe(2));
    expect(settled).toBe(false);
    expect(fake.release).not.toHaveBeenCalled();
    reset.resolve({ command: 'DISCARD', rows: [] });
    const result = await pending;
    expect(result.capture.document).toBe(document);
    expect(result.capture.contentHash).toBe(hash);
    expect(fake.release).toHaveBeenCalledOnce();
    await reader.close();
  });
  it('rejects incorrect commit and discards only after rollback', async () => {
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return { command: 'ROLLBACK', rows: [] };
      if (sql === 'ROLLBACK') return { command: 'ROLLBACK', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      if (sql.includes('FROM "private_schema".review_runs')) return { rows: [row()] };
      return { rows: [] };
    });
    const reader = await openAdmittedCaptureReader({
      connectionString: 'postgres://local',
      schema: 'private_schema',
    });
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.query).toHaveBeenCalledWith('ROLLBACK');
    expect(fake.release).toHaveBeenCalledWith(true);
    await reader.close();
  });
  for (const event of ['error', 'end'] as const)
    it(`withholds data after client ${event}`, async () => {
      const listeners: Record<string, () => void> = {};
      fake.connect.mockResolvedValue({
        query: fake.query,
        release: fake.release,
        on: (name: string, fn: () => void) => {
          listeners[name] = fn;
        },
        removeListener: vi.fn(),
      });
      let resets = 0;
      fake.query.mockImplementation(async (sql: string) => {
        if (sql === 'DISCARD ALL') {
          if (++resets === 2) listeners[event]?.();
          return { command: 'DISCARD', rows: [] };
        }
        if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
        if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
        if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
        if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
        if (sql.includes('FROM "private_schema".review_runs')) return { rows: [row()] };
        return { rows: [] };
      });
      const reader = await openAdmittedCaptureReader({
        connectionString: 'postgres://local',
        schema: 'private_schema',
      });
      await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
      expect(fake.release).toHaveBeenCalledWith(true);
      await reader.close();
    });
  for (const variant of ['duplicate', 'hash', 'inconsistent'] as const)
    it(`does not return ${variant} rows`, async () => {
      fake.query.mockImplementation(async (sql: string) => {
        if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
        if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
        if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
        if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
        if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
        if (sql.includes('FROM "private_schema".review_runs'))
          return {
            rows:
              variant === 'duplicate'
                ? [row(), row()]
                : [
                    {
                      ...row(),
                      ...(variant === 'hash'
                        ? { content_hash: '0'.repeat(64) }
                        : { consistent: false }),
                    },
                  ],
          };
        return { rows: [] };
      });
      const reader = await openAdmittedCaptureReader({
        connectionString: 'postgres://local',
        schema: 'private_schema',
      });
      await expect(reader.read(request)).rejects.toMatchObject({ reason: 'not_ready' });
      await reader.close();
    });
});
