import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSupervisorLifecycle } from './support/fixture-supervisor-lifecycle.mjs';
import { SHUTDOWN_BUDGETS, WATCHDOG_SHUTDOWN_MS } from './support/fixture-shutdown-protocol.mjs';

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());

describe('supervisor shutdown stages', () => {
  it('admits stop immediately and shares the promise even on reentry', async () => {
    const calls: string[] = [];
    let lifecycle: ReturnType<typeof createSupervisorLifecycle>;
    let reentered: Promise<{ complete: boolean }> | undefined;
    lifecycle = createSupervisorLifecycle({
      phase: (name) => {
        calls.push(name);
        if (name === 'pool-start') reentered = lifecycle.stop();
      },
      failure: vi.fn(),
      endPool: () => {},
      stopWatchdog: () => {},
      disconnect: () => {},
    });
    const first = lifecycle.stop();
    expect(lifecycle.stopping).toBe(true);
    expect(lifecycle.stop()).toBe(first);
    lifecycle.finishInitialization();
    expect(await first).toEqual({ complete: true });
    expect(reentered).toBe(first);
    expect(calls).toEqual(['pool-start', 'pool-end', 'shutdown-end']);
  });

  it('reports pending initialization while retaining the real dependency chain', async () => {
    vi.useFakeTimers();
    const endPool = vi.fn();
    const stopWatchdog = vi.fn();
    const failure = vi.fn();
    const lifecycle = createSupervisorLifecycle({
      phase: () => {},
      failure,
      endPool,
      stopWatchdog,
      disconnect: () => {},
    });
    const result = lifecycle.stop();
    await flush();
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.initializationMs);
    expect(await result).toEqual({ complete: false });
    expect(endPool).not.toHaveBeenCalled();
    expect(stopWatchdog).not.toHaveBeenCalled();
    lifecycle.finishInitialization();
    await flush();
    expect(endPool).toHaveBeenCalledOnce();
    expect(stopWatchdog).toHaveBeenCalledOnce();
    expect(failure).toHaveBeenCalledOnce();
  });

  it('observes late pool rejection and waits for actual watchdog exit', async () => {
    vi.useFakeTimers();
    const pool = deferred();
    const exit = deferred();
    const failure = vi.fn();
    const disconnect = vi.fn();
    const stopWatchdog = vi.fn(() => exit.promise);
    const lifecycle = createSupervisorLifecycle({
      phase: () => {},
      failure,
      endPool: () => pool.promise,
      stopWatchdog,
      disconnect,
    });
    lifecycle.finishInitialization();
    const result = lifecycle.stop();
    await flush();
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.setupPoolMs);
    expect(await result).toEqual({ complete: false });
    expect(stopWatchdog).not.toHaveBeenCalled();
    pool.reject(new Error('sensitive pool failure'));
    await flush();
    expect(stopWatchdog).toHaveBeenCalledOnce();
    expect(disconnect).not.toHaveBeenCalled();
    exit.resolve();
    await flush();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(failure).toHaveBeenCalledOnce();
  });

  it('provides the full derived watchdog interval after pool settlement and requires exit', async () => {
    vi.useFakeTimers();
    const pool = deferred();
    const exit = deferred();
    const disconnect = vi.fn();
    const failure = vi.fn();
    const lifecycle = createSupervisorLifecycle({
      phase: () => {},
      failure,
      endPool: () => pool.promise,
      stopWatchdog: () => exit.promise,
      disconnect,
    });
    lifecycle.finishInitialization();
    const result = lifecycle.stop();
    await flush();
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.setupPoolMs - 1);
    pool.resolve();
    await flush();
    await vi.advanceTimersByTimeAsync(WATCHDOG_SHUTDOWN_MS - 1);
    expect(failure).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ complete: false });
    expect(disconnect).not.toHaveBeenCalled();
    exit.resolve();
    await flush();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
