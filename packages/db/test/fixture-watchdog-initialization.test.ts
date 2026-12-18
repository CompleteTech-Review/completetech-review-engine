import { EventEmitter } from 'node:events';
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

// Only imported process, filesystem and child-process boundaries are substituted.
// In particular, the watchdog, lifecycle, protocol and diagnostics are real modules.
function boundaries() {
  const root = '/owned/watchdog-root';
  const stderr = Object.assign(new EventEmitter(), { write: vi.fn() });
  const proc = Object.assign(new EventEmitter(), {
    stderr,
    env: { CTR_TEST_PG_BINDIR: '/postgres/bin' },
    connected: true,
    exitCode: 0,
    send: vi.fn(),
    disconnect: vi.fn(),
  });
  proc.disconnect.mockImplementation(() => {
    proc.connected = false;
  });
  const mkdirGate = deferred<void>();
  const mkdirEntered = deferred<void>();
  const execEntered = deferred<void>();
  const removed = deferred<void>();
  const disconnected = deferred<void>();
  const ownedChild = { kill: vi.fn() };
  const unrelatedChild = { kill: vi.fn() };
  const server = Object.assign(new EventEmitter(), {
    pid: 1234,
    exitCode: null as number | null,
    signalCode: null as string | null,
    kill: vi.fn(),
  });
  let completeExec!: (error: Error | null, stdout?: string) => void;
  const fs = {
    mkdtemp: vi.fn(async () => root),
    mkdir: vi.fn(async () => {}),
    writeFile: vi.fn(async () => {}),
    unlink: vi.fn(async () => {}),
    rm: vi.fn(async () => {
      removed.resolve();
    }),
  };
  proc.disconnect.mockImplementation(() => {
    proc.connected = false;
    disconnected.resolve();
  });
  const execFile = vi.fn(
    (_file: string, _args: string[], _options: object, callback: typeof completeExec) => {
      completeExec = callback;
      execEntered.resolve();
      return ownedChild;
    },
  );
  const spawn = vi.fn(() => server);
  vi.resetModules();
  vi.doMock('node:process', () => ({ default: proc }));
  vi.doMock('node:fs/promises', () => fs);
  vi.doMock('node:child_process', () => ({ execFile, spawn }));
  return {
    root,
    proc,
    stderr,
    fs,
    mkdirGate,
    mkdirEntered,
    execEntered,
    removed,
    disconnected,
    ownedChild,
    unrelatedChild,
    server,
    execFile,
    spawn,
    completeExec: (error: Error | null) => completeExec(error, ''),
  };
}

// Vitest itself observes unhandled rejections; these tests do not install or alter
// any handlers on the runner's global process. Awaiting disconnect also establishes
// that the actual asynchronous shutdown has completed, rather than merely started.
afterEach(() => {
  vi.doUnmock('node:process');
  vi.doUnmock('node:fs/promises');
  vi.doUnmock('node:child_process');
  vi.resetModules();
  vi.useRealTimers();
});

describe('actual watchdog initialization', () => {
  it('cancels only the pending initdb child and never spawns after stop', async () => {
    const f = boundaries();
    const importing = import('./support/disposable-postgres-watchdog.mjs');
    await f.execEntered.promise;
    expect(f.execFile).toHaveBeenCalledOnce();
    const firstCall = f.execFile.mock.calls[0];
    if (!firstCall) {
      throw new Error('Expected an initdb call');
    }
    expect(firstCall[0]).toBe('/postgres/bin/initdb');
    f.proc.emit('SIGTERM');
    f.proc.emit('disconnect');
    expect(f.ownedChild.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(f.unrelatedChild.kill).not.toHaveBeenCalled();
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.fs.rm).not.toHaveBeenCalled();
    // Even a successful callback after cancellation must not resume startup.
    f.completeExec(null);
    await importing;
    await f.disconnected.promise;
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.fs.unlink).not.toHaveBeenCalled();
    expect(f.fs.rm).toHaveBeenCalledExactlyOnceWith(f.root, { recursive: true, force: true });
    expect(f.proc.send).toHaveBeenCalledWith({ type: 'error' }, expect.any(Function));
    expect(f.proc.exitCode).toBe(1);
  });

  it('retains late failed mkdir until settlement and reports only fixed diagnostics', async () => {
    vi.useFakeTimers();
    const f = boundaries();
    f.fs.mkdir.mockImplementation(() => {
      f.mkdirEntered.resolve();
      return f.mkdirGate.promise;
    });
    const importing = import('./support/disposable-postgres-watchdog.mjs');
    await f.mkdirEntered.promise;
    f.proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.fs.rm).not.toHaveBeenCalled();
    expect(f.execFile).not.toHaveBeenCalled();
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE watchdog cleanup failed\n');
    expect(f.proc.exitCode).toBe(1);
    f.mkdirGate.reject(new Error('secret initialization detail'));
    await importing;
    await f.disconnected.promise;
    expect(f.fs.rm).toHaveBeenCalledExactlyOnceWith(f.root, { recursive: true, force: true });
    expect(f.execFile).not.toHaveBeenCalled();
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.proc.send).toHaveBeenCalledWith({ type: 'error' }, expect.any(Function));
    expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('secret initialization detail');
    expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('secret initialization detail');
    expect(f.proc.exitCode).toBe(1);
  });

  it('starts normally and removes the root only after the owned server exits', async () => {
    const f = boundaries();
    const importing = import('./support/disposable-postgres-watchdog.mjs');
    await f.execEntered.promise;
    f.completeExec(null);
    await importing;
    expect(f.spawn).toHaveBeenCalledOnce();
    // The disposable cluster runs non-durable: no fsync, async commit, no full-page writes.
    const serverArgs = (f.spawn.mock.calls[0] as unknown as [string, string[]])[1];
    for (const setting of ['fsync=off', 'synchronous_commit=off', 'full_page_writes=off']) {
      expect(serverArgs[serverArgs.indexOf(setting) - 1]).toBe('-c');
    }
    expect(f.proc.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'startup',
        host: `${f.root}/socket`,
        serverPid: 1234,
      }),
    );
    f.proc.emit('SIGINT');
    await vi.waitFor(() => expect(f.server.kill).toHaveBeenCalledWith('SIGINT'));
    expect(f.fs.rm).not.toHaveBeenCalled();
    f.server.signalCode = 'SIGINT';
    f.server.emit('exit', null, 'SIGINT');
    await f.disconnected.promise;
    expect(f.fs.rm).toHaveBeenCalledExactlyOnceWith(f.root, { recursive: true, force: true });
    expect(f.ownedChild.kill).not.toHaveBeenCalled();
    expect(f.unrelatedChild.kill).not.toHaveBeenCalled();
    expect(f.proc.exitCode).toBe(0);
  });
});

describe('actual watchdog postmaster error ownership', () => {
  it('owns repeated live and late errors until and after actual exit', async () => {
    vi.useFakeTimers();
    const f = boundaries();
    const importing = import('./support/disposable-postgres-watchdog.mjs');
    await f.execEntered.promise;
    f.completeExec(null);
    await importing;
    expect(f.spawn).toHaveBeenCalledOnce();
    f.server.emit('spawn');
    expect(() => f.server.emit('error', new Error('secret first error'))).not.toThrow();
    expect(() => f.server.emit('error', new Error('secret second error'))).not.toThrow();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(() => f.server.emit('error', new Error('secret late error'))).not.toThrow();
    expect(f.proc.exitCode).toBe(1);
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE watchdog cleanup failed\n');
    expect(f.fs.rm).not.toHaveBeenCalled();
    expect(f.proc.disconnect).not.toHaveBeenCalled();
    expect(f.stderr.write).not.toHaveBeenCalledWith('CTR_FIXTURE_PHASE watchdog server-exit\n');
    expect(f.proc.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'telemetry', event: 'exit' }),
      expect.anything(),
    );
    expect(f.server.kill).toHaveBeenCalledWith('SIGINT');
    expect(f.ownedChild.kill).not.toHaveBeenCalled();
    expect(f.unrelatedChild.kill).not.toHaveBeenCalled();
    expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('secret');

    f.server.signalCode = 'SIGKILL';
    f.server.emit('exit', null, 'SIGKILL');
    await f.disconnected.promise;
    expect(() => f.server.emit('error', new Error('secret after exit'))).not.toThrow();
    expect(f.proc.send).toHaveBeenCalledWith(
      { type: 'telemetry', event: 'exit', code: null, signal: 'SIGKILL' },
      expect.any(Function),
    );
    expect(f.stderr.write).toHaveBeenCalledWith('CTR_FIXTURE_PHASE watchdog server-exit\n');
    expect(f.fs.rm).toHaveBeenCalledExactlyOnceWith(f.root, { recursive: true, force: true });
    expect(f.fs.rm.mock.invocationCallOrder[0]).toBeLessThan(
      f.proc.disconnect.mock.invocationCallOrder[0]!,
    );
    expect(
      f.stderr.write.mock.invocationCallOrder[
        f.stderr.write.mock.calls.findIndex(
          ([value]) => value === 'CTR_FIXTURE_PHASE watchdog server-exit\n',
        )
      ],
    ).toBeLessThan(f.fs.rm.mock.invocationCallOrder[0]!);
    expect(f.proc.exitCode).toBe(1);
    expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('secret');
  });

  it('settles a failed spawn without a pid without fabricating an exit', async () => {
    const f = boundaries();
    Object.defineProperty(f.server, 'pid', { value: undefined });
    const importing = import('./support/disposable-postgres-watchdog.mjs');
    await f.execEntered.promise;
    f.completeExec(null);
    await importing;
    expect(f.spawn).toHaveBeenCalledOnce();
    expect(() => f.server.emit('error', new Error('secret spawn failure'))).not.toThrow();
    await f.disconnected.promise;
    expect(() => f.server.emit('error', new Error('secret late spawn failure'))).not.toThrow();
    expect(f.proc.send).toHaveBeenCalledWith(
      { type: 'telemetry', event: 'spawn-error' },
      expect.any(Function),
    );
    expect(f.proc.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'telemetry', event: 'exit' }),
      expect.anything(),
    );
    expect(f.stderr.write).not.toHaveBeenCalledWith('CTR_FIXTURE_PHASE watchdog server-exit\n');
    expect(f.server.kill).not.toHaveBeenCalled();
    expect(f.unrelatedChild.kill).not.toHaveBeenCalled();
    expect(f.fs.rm).toHaveBeenCalledExactlyOnceWith(f.root, { recursive: true, force: true });
    expect(f.fs.rm.mock.invocationCallOrder[0]).toBeLessThan(
      f.proc.disconnect.mock.invocationCallOrder[0]!,
    );
    expect(f.proc.exitCode).toBe(1);
    expect(JSON.stringify(f.proc.send.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(f.stderr.write.mock.calls)).not.toContain('secret');
  });
});
