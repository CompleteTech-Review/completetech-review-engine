import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function boundaries(pendingQuery?: number) {
  const stderr = Object.assign(new EventEmitter(), { write: vi.fn() });
  const proc = Object.assign(new EventEmitter(), {
    stderr,
    connected: true,
    exitCode: 0,
    pid: 123,
    send: vi.fn(),
    disconnect: vi.fn(),
  });
  const disconnected = deferred<void>();
  proc.disconnect.mockImplementation(() => {
    proc.connected = false;
    disconnected.resolve();
  });
  const watchdog = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    pid: 456 as number | undefined,
    exitCode: null as number | null,
    signalCode: null as string | null,
    connected: true,
    disconnect: vi.fn(),
  });
  watchdog.disconnect.mockImplementation(() => {
    watchdog.connected = false;
  });
  const queryGate = deferred<void>();
  const endGate = deferred<void>();
  const queryEntered = deferred<void>();
  let queryCount = 0;
  const pool = Object.assign(new EventEmitter(), {
    query: vi.fn((_sql: string) => {
      queryCount += 1;
      if (queryCount === pendingQuery) {
        queryEntered.resolve();
        return queryGate.promise;
      }
      return Promise.resolve();
    }),
    end: vi.fn(() => endGate.promise),
  });
  let client!: EventEmitter;
  const Pool = vi.fn(function (options: { Client: new () => EventEmitter }) {
    client = new options.Client();
    return pool;
  });
  const watchdogForked = deferred<void>();
  const fork = vi.fn(() => {
    // The supervisor registers watchdog listeners synchronously before this promise resumes.
    watchdogForked.resolve();
    return watchdog;
  });
  const fs = { readFile: vi.fn(), rm: vi.fn() };
  vi.resetModules();
  vi.doMock('node:process', () => ({ default: proc }));
  vi.doMock('node:child_process', () => ({ fork }));
  vi.doMock('node:fs/promises', () => fs);
  vi.doMock('pg', () => ({ default: { Pool, Client: EventEmitter } }));
  const admin = {
    host: join(tmpdir(), 'ctrpg-Test123', 'socket'),
    database: 'postgres',
    user: 'admin',
    password: 'fake-admin-secret',
  };
  const start = () => watchdog.emit('message', { type: 'startup', ...admin, serverPid: 789 });
  const exit = () => {
    watchdog.exitCode = 0;
    watchdog.emit('exit', 0, null);
  };
  return {
    proc,
    stderr,
    watchdog,
    pool,
    Pool,
    fork,
    watchdogForked,
    fs,
    admin,
    start,
    exit,
    queryGate,
    queryEntered,
    endGate,
    disconnected,
    endClient: () => client.emit('end'),
    clientError: (error: Error) => client.emit('error', error),
  };
}

afterEach(() => {
  vi.doUnmock('node:process');
  vi.doUnmock('node:child_process');
  vi.doUnmock('node:fs/promises');
  vi.doUnmock('pg');
  vi.resetModules();
  vi.useRealTimers();
});

describe('actual supervisor initialization', () => {
  it('settles a failed fork without inventing a watchdog exit or owned root', async () => {
    const f = boundaries();
    const importing = import('./support/disposable-postgres-supervisor.mjs');
    await f.watchdogForked.promise;
    expect(f.fork).toHaveBeenCalledOnce();
    f.watchdog.pid = undefined;
    f.watchdog.emit('error', new Error('private spawn error'));
    await importing;
    expect(f.fork).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(f.proc.disconnect).toHaveBeenCalledOnce(), { timeout: 500 });
    expect(f.proc.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error' }),
      expect.any(Function),
    );
    expect(f.proc.exitCode).toBe(1);
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE supervisor cleanup failed\n');
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE_PHASE supervisor shutdown-end\n');
    expect(f.stderr.write).not.toHaveBeenCalledWith('CTR_FIXTURE_PHASE supervisor watchdog-exit\n');
    expect(f.Pool).not.toHaveBeenCalled();
    expect(f.fs.readFile).not.toHaveBeenCalled();
    expect(f.fs.rm).not.toHaveBeenCalled();
    expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('private spawn error');
  });

  it('keeps a watchdog with a PID owned after errors until its actual exit', async () => {
    const f = boundaries();
    const importing = import('./support/disposable-postgres-supervisor.mjs');
    await f.watchdogForked.promise;
    expect(f.fork).toHaveBeenCalledOnce();
    f.watchdog.emit('error', new Error('private watchdog error'));
    await importing;
    expect(f.fork).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(f.watchdog.disconnect).toHaveBeenCalledOnce());
    expect(f.proc.disconnect).not.toHaveBeenCalled();
    expect(f.stderr.write).not.toHaveBeenCalledWith('CTR_FIXTURE_PHASE supervisor watchdog-exit\n');
    f.watchdog.emit('error', new Error('private late watchdog error'));
    expect(f.proc.disconnect).not.toHaveBeenCalled();
    f.watchdog.exitCode = 1;
    f.watchdog.emit('exit', 1, null);
    await f.disconnected.promise;
    expect(f.proc.exitCode).toBe(1);
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE supervisor cleanup failed\n');
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE_PHASE supervisor watchdog-exit\n');
    expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('private late watchdog error');
  });

  for (const pending of [1, 2]) {
    for (const trigger of ['disconnect', 'SIGTERM'] as const) {
      it(`stops during ${pending === 1 ? 'readiness' : 'setup'} on ${trigger}`, async () => {
        const f = boundaries(pending);
        const importing = import('./support/disposable-postgres-supervisor.mjs');
        await f.watchdogForked.promise;
        expect(f.fork).toHaveBeenCalledOnce();
        f.start();
        await f.queryEntered.promise;
        expect(f.Pool).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(f.admin));
        expect(f.pool.query.mock.calls[0]?.[0]).toBe('SELECT 1');
        if (pending === 2)
          expect(f.pool.query.mock.calls[1]?.[0]).toMatch(
            /^CREATE ROLE ctr LOGIN PASSWORD '[a-f0-9]{64}'$/,
          );
        if (trigger === 'disconnect') f.proc.connected = false;
        f.proc.emit(trigger);
        expect(f.pool.end).not.toHaveBeenCalled();
        expect(f.watchdog.disconnect).not.toHaveBeenCalled();
        f.queryGate.resolve();
        await importing;
        expect(f.fork).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(f.pool.end).toHaveBeenCalledOnce());
        expect(f.pool.query).toHaveBeenCalledTimes(pending);
        expect(f.proc.send.mock.calls.some(([message]) => message.type === 'startup')).toBe(false);
        expect(f.watchdog.disconnect).not.toHaveBeenCalled();
        f.endGate.resolve();
        f.endClient();
        await vi.waitFor(() => expect(f.watchdog.disconnect).toHaveBeenCalledOnce());
        expect(f.proc.disconnect).not.toHaveBeenCalled();
        expect(f.stderr.write).not.toHaveBeenCalledWith(
          'CTR_FIXTURE_PHASE supervisor shutdown-end\n',
        );
        f.exit();
        await vi.waitFor(() =>
          expect(f.stderr.write).toHaveBeenCalledWith(
            'CTR_FIXTURE_PHASE supervisor shutdown-end\n',
          ),
        );
        if (trigger === 'SIGTERM') await f.disconnected.promise;
        expect(f.fs.rm).not.toHaveBeenCalled();
      });
    }
  }

  it('starts with the expected SQL and shuts down in order', async () => {
    const f = boundaries();
    const importing = import('./support/disposable-postgres-supervisor.mjs');
    await f.watchdogForked.promise;
    expect(f.fork).toHaveBeenCalledOnce();
    f.start();
    await importing;
    expect(f.fork).toHaveBeenCalledOnce();
    expect(f.Pool).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(f.admin));
    const sql = f.pool.query.mock.calls.map(([query]) => query);
    expect(sql).toHaveLength(6);
    expect(sql[0]).toBe('SELECT 1');
    expect(sql[1]).toMatch(/^CREATE ROLE ctr LOGIN PASSWORD '[a-f0-9]{64}'$/);
    expect(sql.slice(2, 5)).toEqual([
      'REVOKE CREATE ON DATABASE postgres FROM PUBLIC',
      'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
      'CREATE EXTENSION btree_gist WITH SCHEMA public',
    ]);
    expect(sql[5]).toMatch(/^CREATE SCHEMA "ctr_fixture_[a-f0-9]{32}" AUTHORIZATION ctr$/);
    expect(f.proc.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'startup',
        admin: f.admin,
        worker: expect.objectContaining({
          ...f.admin,
          user: 'ctr',
          password: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
        schema: expect.stringMatching(/^ctr_fixture_[a-f0-9]{32}$/),
        supervisorPid: 123,
        watchdogPid: 456,
        serverPid: 789,
      }),
    );
    f.proc.emit('SIGTERM');
    await vi.waitFor(() => expect(f.pool.end).toHaveBeenCalledOnce());
    expect(f.watchdog.disconnect).not.toHaveBeenCalled();
    f.endGate.resolve();
    f.endClient();
    await vi.waitFor(() => expect(f.watchdog.disconnect).toHaveBeenCalledOnce());
    expect(f.proc.disconnect).not.toHaveBeenCalled();
    f.exit();
    await f.disconnected.promise;
    expect(f.proc.exitCode).toBe(0);
  });

  it('observes a late pool rejection without leaking it and waits for watchdog exit', async () => {
    vi.useFakeTimers();
    const f = boundaries();
    const importing = import('./support/disposable-postgres-supervisor.mjs');
    await f.watchdogForked.promise;
    expect(f.fork).toHaveBeenCalledOnce();
    f.start();
    await importing;
    expect(f.fork).toHaveBeenCalledOnce();
    f.proc.emit('SIGTERM');
    await vi.waitFor(() => expect(f.pool.end).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE supervisor cleanup failed\n');
    expect(f.proc.exitCode).toBe(1);
    expect(f.watchdog.disconnect).not.toHaveBeenCalled();
    f.endGate.reject(new Error('fake pool secret'));
    f.endClient();
    await vi.waitFor(() => expect(f.watchdog.disconnect).toHaveBeenCalledOnce());
    expect(f.proc.disconnect).not.toHaveBeenCalled();
    expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('fake pool secret');
    expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('fake pool secret');
    f.exit();
    await f.disconnected.promise;
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE_PHASE supervisor shutdown-end\n');
    expect(f.proc.exitCode).toBe(1);
  });
});

it('waits for the actual client end after pool.end and records a late client error', async () => {
  const f = boundaries();
  const importing = import('./support/disposable-postgres-supervisor.mjs');
  await f.watchdogForked.promise;
  expect(f.fork).toHaveBeenCalledOnce();
  f.start();
  await importing;
  expect(f.fork).toHaveBeenCalledOnce();
  f.proc.emit('SIGTERM');
  await vi.waitFor(() => expect(f.pool.end).toHaveBeenCalledOnce());
  f.endGate.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(f.watchdog.disconnect).not.toHaveBeenCalled();
  f.clientError(new Error('private late error'));
  f.pool.emit('error', new Error('private pool error'));
  expect(f.proc.exitCode).toBe(1);
  expect(f.watchdog.disconnect).not.toHaveBeenCalled();
  f.endClient();
  await vi.waitFor(() => expect(f.watchdog.disconnect).toHaveBeenCalledOnce());
  f.exit();
  await f.disconnected.promise;
  expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('private late error');
  expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('private pool error');
  expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('private late error');
  expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('private pool error');
});

it('records a nonzero watchdog exit after setup clients end', async () => {
  const f = boundaries();
  const importing = import('./support/disposable-postgres-supervisor.mjs');
  await f.watchdogForked.promise;
  expect(f.fork).toHaveBeenCalledOnce();
  f.start();
  await importing;
  expect(f.fork).toHaveBeenCalledOnce();
  f.proc.emit('SIGTERM');
  await vi.waitFor(() => expect(f.pool.end).toHaveBeenCalledOnce());
  f.endGate.resolve();
  f.endClient();
  await vi.waitFor(() => expect(f.watchdog.disconnect).toHaveBeenCalledOnce());
  f.watchdog.exitCode = 1;
  f.watchdog.emit('exit', 1, null);
  await f.disconnected.promise;
  expect(f.proc.exitCode).toBe(1);
  expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE_PHASE supervisor watchdog-exit\n');
  expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE_PHASE supervisor shutdown-end\n');
});
