import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWatchdogLifecycle } from './support/fixture-watchdog-lifecycle.mjs';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function fixture() {
  const phases: string[] = [];
  const failure = vi.fn();
  const remove = vi.fn(async (_root: string) => {});
  const disconnect = vi.fn();
  const actor = createWatchdogLifecycle({
    phase: (name) => phases.push(name),
    failure,
    remove,
    disconnect,
  });
  const exit = deferred<boolean>();
  const child = {
    pid: 123,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
  } as unknown as ChildProcess;
  actor.setRoot('/owned');
  return { actor, phases, failure, remove, disconnect, exit, child };
}
afterEach(() => vi.useRealTimers());

describe('wired watchdog lifecycle', () => {
  it('shares a reentrant stop and removes only after graceful exit', async () => {
    const f = fixture();
    f.actor.setServer(f.child, f.exit.promise);
    f.actor.finishInitialization();
    const first = f.actor.stop();
    expect(f.actor.stop()).toBe(first);
    await vi.waitFor(() => expect(f.child.kill).toHaveBeenCalledWith('SIGINT'));
    expect(f.remove).not.toHaveBeenCalled();
    f.exit.resolve(true);
    await expect(first).resolves.toMatchObject({ complete: true });
    expect(f.phases).toEqual(['stop', 'sigint', 'server-exit', 'remove-start', 'remove-end']);
    expect(f.remove).toHaveBeenCalledWith('/owned');
    expect(f.disconnect).toHaveBeenCalledOnce();
  });

  it('waits the full grace, signals only the owned child, and retains late exit and removal', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const removal = deferred<void>();
    f.remove.mockImplementation(() => removal.promise);
    f.actor.setServer(f.child, f.exit.promise);
    f.actor.finishInitialization();
    const result = f.actor.stop();
    await vi.advanceTimersByTimeAsync(9999);
    expect(f.child.kill).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toMatchObject({ serverExit: 'timeout', complete: false });
    expect(f.remove).not.toHaveBeenCalled();
    f.exit.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.remove).toHaveBeenCalledOnce();
    expect(f.phases).not.toContain('remove-end');
    removal.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.phases).toContain('remove-end');
    expect(f.disconnect).toHaveBeenCalledOnce();
  });

  it('reports pending removal and owns its late failure', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const removal = deferred<void>();
    f.remove.mockImplementation(() => removal.promise);
    f.actor.finishInitialization();
    const result = f.actor.stop();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toMatchObject({ completion: 'timeout', complete: false });
    removal.reject(new Error('private detail'));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.failure).toHaveBeenCalled();
    expect(f.actor.failures).toHaveLength(1);
    expect(f.phases).not.toContain('remove-end');
    expect(f.disconnect).not.toHaveBeenCalled();
  });

  it('marks stop immediately, cancels only the initialization child, and owns late cleanup', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const operation = { kill: vi.fn() } as unknown as ChildProcess;
    f.actor.setOperation(operation);
    const result = f.actor.stop();
    expect(f.actor.stopping).toBe(true);
    expect(operation.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(10000);
    await expect(result).resolves.toMatchObject({ initialization: 'timeout', complete: false });
    expect(f.remove).not.toHaveBeenCalled();
    // Initialization's finally runs only after its cancelled operation settles.
    f.actor.setOperation(undefined);
    f.actor.finishInitialization();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.remove).toHaveBeenCalledWith('/owned');
  });

  it('lost IPC cannot interrupt cleanup and failed spawn is not an exit marker', async () => {
    const f = fixture();
    f.disconnect.mockImplementation(() => {});
    f.actor.setServer(f.child, Promise.resolve(false));
    f.actor.finishInitialization();
    const result = f.actor.stop();
    await expect(result).resolves.toMatchObject({ complete: true });
    expect(f.phases).not.toContain('server-exit');
    expect(f.remove).toHaveBeenCalledOnce();
  });
});
