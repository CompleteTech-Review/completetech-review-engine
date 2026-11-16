import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONTROLLER_SHUTDOWN_MS,
  memoizeShutdown,
  observeWithin,
  SHUTDOWN_BUDGETS,
  SUPERVISOR_SHUTDOWN_MS,
  WATCHDOG_SHUTDOWN_MS,
} from './support/fixture-shutdown-protocol.mjs';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => vi.useRealTimers());

describe('shutdown stage primitives', () => {
  it('freezes named budgets and derives nested totals without stdio', () => {
    const b = SHUTDOWN_BUDGETS;
    expect(Object.isFrozen(b)).toBe(true);
    expect(b).toEqual({
      initializationMs: 10_000,
      setupPoolMs: 1_000,
      serverGraceMs: 10_000,
      serverExitMs: 1_000,
      rootRemovalMs: 1_000,
      watchdogExitMs: 1_000,
      supervisorExitMs: 1_000,
      stdioMs: 1_000,
    });
    expect(WATCHDOG_SHUTDOWN_MS).toBe(
      b.serverGraceMs + b.serverExitMs + b.rootRemovalMs + b.watchdogExitMs,
    );
    expect(SUPERVISOR_SHUTDOWN_MS).toBe(b.initializationMs + b.setupPoolMs + WATCHDOG_SHUTDOWN_MS);
    expect(CONTROLLER_SHUTDOWN_MS).toBe(SUPERVISOR_SHUTDOWN_MS + b.supervisorExitMs);
  });

  it('clears the timer for immediate fulfillment and rejection', async () => {
    vi.useFakeTimers();
    const failures: unknown[] = [];
    const error = new Error('immediate');
    const fulfilled = observeWithin(Promise.resolve('done'), 100, failures);
    const rejected = observeWithin(Promise.reject(error), 100, failures);
    await expect(fulfilled).resolves.toEqual({ status: 'fulfilled', value: 'done' });
    await expect(rejected).resolves.toEqual({ status: 'rejected', reason: error });
    expect(failures).toEqual([error]);
    expect(failures[0]).toBe(error);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps timeout as the result when work later fulfills', async () => {
    vi.useFakeTimers();
    const work = deferred<string>();
    const failures: unknown[] = [];
    const observed = observeWithin(work.promise, 10, failures);
    await vi.advanceTimersByTimeAsync(10);
    await expect(observed).resolves.toEqual({ status: 'timeout' });
    work.resolve('late');
    await Promise.resolve();
    await expect(observed).resolves.toEqual({ status: 'timeout' });
    expect(failures).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([new Error('late'), undefined])(
    'retains a late rejection exactly once: %s',
    async (reason) => {
      vi.useFakeTimers();
      const work = deferred<void>();
      const failures: unknown[] = [];
      const observed = observeWithin(work.promise, 10, failures);
      await vi.advanceTimersByTimeAsync(10);
      await expect(observed).resolves.toEqual({ status: 'timeout' });
      work.reject(reason);
      await Promise.resolve();
      expect(failures).toHaveLength(1);
      expect(failures[0]).toBe(reason);
      await expect(observed).resolves.toEqual({ status: 'timeout' });
    },
  );

  it('rejects invalid budgets with one fixed diagnostic and permits the controller budget', async () => {
    vi.useFakeTimers();
    for (const ms of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, 2_147_483_648]) {
      expect(() => observeWithin(Promise.resolve(), ms, [])).toThrow(
        'shutdown observation budget must be a positive finite safe integer within the timer limit',
      );
    }
    await expect(observeWithin(Promise.resolve(), CONTROLLER_SHUTDOWN_MS, [])).resolves.toEqual({
      status: 'fulfilled',
      value: undefined,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shares the promise before action begins and during reentry', async () => {
    let reentered: Promise<string> | undefined;
    const action = vi.fn(() => {
      reentered = shutdown();
      return 'closed';
    });
    const shutdown = memoizeShutdown(action);
    const first = shutdown();
    expect(shutdown()).toBe(first);
    expect(action).not.toHaveBeenCalled();
    await expect(first).resolves.toBe('closed');
    expect(reentered).toBe(first);
    expect(shutdown()).toBe(first);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('shares a synchronous throw and preserves the error identity', async () => {
    const error = new Error('shutdown failed');
    const action = vi.fn((): never => {
      throw error;
    });
    const shutdown = memoizeShutdown(action);
    const first = shutdown();
    expect(shutdown()).toBe(first);
    await expect(first).rejects.toBe(error);
    expect(shutdown()).toBe(first);
    await expect(shutdown()).rejects.toBe(error);
    expect(action).toHaveBeenCalledTimes(1);
  });
});
