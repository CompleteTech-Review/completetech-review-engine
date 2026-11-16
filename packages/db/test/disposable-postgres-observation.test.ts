import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';
import { CONTROLLER_SHUTDOWN_MS, SHUTDOWN_BUDGETS } from './support/fixture-shutdown-protocol.mjs';

const boundary = vi.hoisted(() => ({ child: undefined as unknown }));

vi.mock('node:child_process', () => ({ fork: () => boundary.child }));
vi.mock('pg', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  class Client extends Emitter {}
  class Pool extends Emitter {
    end(): Promise<void> {
      return Promise.resolve();
    }
  }
  return { Client, Pool };
});

class ControlledChild extends EventEmitter {
  readonly stderr = new EventEmitter();
  readonly pid = 123;
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn((_signal: NodeJS.Signals) => true);
  readonly disconnect = vi.fn(() => {
    this.connected = false;
  });
}

type Evidence =
  | 'exit'
  | 'stderrEnd'
  | 'stderrClose'
  | 'ipc'
  | 'serverExit'
  | 'removeEnd'
  | 'watchdogExit'
  | 'rootAbsent';

const evidence: Evidence[] = [
  'exit',
  'stderrEnd',
  'stderrClose',
  'ipc',
  'serverExit',
  'removeEnd',
  'watchdogExit',
  'rootAbsent',
];

async function start(root: string) {
  const child = new ControlledChild();
  boundary.child = child;
  const starting = startDisposablePostgres();
  const config = {
    host: join(root, 'socket'),
    database: 'postgres',
    user: 'fixture',
  };
  child.emit('message', {
    type: 'startup',
    admin: config,
    worker: config,
    schema: 'ctr_fixture_0123456789abcdef0123456789abcdef',
    supervisorPid: 123,
    watchdogPid: 124,
    serverPid: 125,
  });
  return { child, fixture: await starting };
}

function deliver(child: ControlledChild, root: string, item: Evidence) {
  switch (item) {
    case 'exit':
      child.exitCode = 0;
      child.emit('exit', 0, null);
      break;
    case 'stderrEnd':
      child.stderr.emit('end');
      break;
    case 'stderrClose':
      child.stderr.emit('close');
      break;
    case 'ipc':
      child.emit('disconnect');
      break;
    case 'serverExit':
      child.stderr.emit('data', Buffer.from('CTR_FIXTURE_PHASE watchdog server-exit\n'));
      break;
    case 'removeEnd':
      child.stderr.emit('data', Buffer.from('CTR_FIXTURE_PHASE watchdog remove-end\n'));
      break;
    case 'watchdogExit':
      child.stderr.emit('data', Buffer.from('CTR_FIXTURE_PHASE supervisor watchdog-exit\n'));
      break;
    case 'rootAbsent':
      rmSync(root, { recursive: true, force: true });
      break;
  }
}

// Deliver telemetry before closing stderr and remove the directory before the
// remove-end marker, except when that evidence is deliberately withheld.
function deliverExcept(child: ControlledChild, root: string, missing?: Evidence) {
  const order: Evidence[] = [
    'rootAbsent',
    'serverExit',
    'removeEnd',
    'watchdogExit',
    'exit',
    'stderrEnd',
    'stderrClose',
    'ipc',
  ];
  for (const item of order) if (item !== missing) deliver(child, root, item);
}

afterEach(() => {
  vi.useRealTimers();
  boundary.child = undefined;
});

describe('actual disposable PostgreSQL close observation', () => {
  it('succeeds only after actual shutdown evidence and root removal', async () => {
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), 'ctr-close-observation-'));
    try {
      const { child, fixture } = await start(root);
      const closing = fixture.close();
      expect(fixture.close()).toBe(closing);
      await vi.advanceTimersByTimeAsync(0);
      expect(child.disconnect).toHaveBeenCalledOnce();
      deliverExcept(child, root);
      await expect(closing).resolves.toBeUndefined();
      await fixture.cleanupOutcome.whenSettled();
      expect(fixture.close()).toBe(closing);
      expect(existsSync(root)).toBe(false);
      expect(fixture.cleanupOutcome.snapshot()).toMatchObject({
        closeSettled: true,
        complete: true,
        failures: [],
        process: Object.fromEntries(evidence.map((item) => [item, true])),
      });
      expect(child.kill).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(evidence)(
    'rejects close with %s missing, while the owner waits for actual late evidence',
    async (missing) => {
      vi.useFakeTimers();
      const root = mkdtempSync(join(tmpdir(), 'ctr-close-observation-'));
      try {
        const { child, fixture } = await start(root);
        const closing = fixture.close();
        expect(fixture.close()).toBe(closing);
        // Attach a rejection handler before advancing the bounded shutdown timers.
        const result = closing.then(
          () => ({ status: 'fulfilled' as const }),
          (error: unknown) => ({ status: 'rejected' as const, error }),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(child.disconnect).toHaveBeenCalledOnce();
        deliverExcept(child, root, missing);
        await vi.advanceTimersByTimeAsync(
          CONTROLLER_SHUTDOWN_MS + 2 * SHUTDOWN_BUDGETS.supervisorExitMs + SHUTDOWN_BUDGETS.stdioMs,
        );
        const closeResult = await result;
        expect(closeResult.status).toBe('rejected');
        if (closeResult.status !== 'rejected') throw new Error('close unexpectedly succeeded');
        expect(closeResult.error).toBeInstanceOf(Error);
        expect(fixture.close()).toBe(closing);
        await expect(fixture.close()).rejects.toBe(closeResult.error);

        let ownerSettled = false;
        void fixture.cleanupOutcome.whenSettled().then(() => {
          ownerSettled = true;
        });
        await vi.advanceTimersByTimeAsync(200);
        const pending = fixture.cleanupOutcome.snapshot();
        expect(pending.closeSettled).toBe(true);
        expect(pending.complete).toBe(false);
        expect(pending.process[missing]).toBe(false);
        expect(ownerSettled).toBe(false);
        expect(existsSync(root)).toBe(missing === 'rootAbsent');
        if (missing === 'exit') {
          expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
          expect(pending.process.exit).toBe(false);
        }

        const lateError = new Error('late controlled child error');
        child.emit('error', lateError);
        expect(fixture.cleanupOutcome.snapshot().failures).toContain(lateError);
        deliver(child, root, missing);
        await vi.advanceTimersByTimeAsync(200);
        await fixture.cleanupOutcome.whenSettled();
        const completed = fixture.cleanupOutcome.snapshot();
        expect(ownerSettled).toBe(true);
        expect(completed.complete).toBe(true);
        expect(completed.process).toEqual(Object.fromEntries(evidence.map((item) => [item, true])));
        expect(completed.failures).toContain(lateError);
        expect(existsSync(root)).toBe(false);
        await expect(fixture.close()).rejects.toBe(closeResult.error);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe('public startup error shutdown observation', () => {
  const budget =
    CONTROLLER_SHUTDOWN_MS + 2 * SHUTDOWN_BUDGETS.supervisorExitMs + SHUTDOWN_BUDGETS.stdioMs;

  function begin() {
    const child = new ControlledChild();
    boundary.child = child;
    const result = startDisposablePostgres().then(
      () => {
        throw new Error('startup unexpectedly succeeded');
      },
      (error: unknown) =>
        error as Error & {
          cleanup: {
            failures: unknown[];
            lifecycleErrors: unknown[];
            evidence: {
              observed: {
                exit: boolean;
                stderrEnd: boolean;
                stderrClose: boolean;
                ipc: boolean;
              };
            };
          };
        },
    );
    child.emit('message', {
      type: 'error',
      error: 'disposable PostgreSQL did not start',
      diagnostics: { phase: 'readiness', spawn: 'spawn' },
    });
    return { child, result };
  }

  it('rejects after bounded escalation when exit never arrives and retains late evidence', async () => {
    vi.useFakeTimers();
    const { child, result } = begin();
    await vi.advanceTimersByTimeAsync(budget);
    const error = await result;
    expect(error.message).toContain('disposable PostgreSQL did not start');
    expect(error.message).toContain('"phase":"readiness"');
    expect(child.disconnect).toHaveBeenCalledOnce();
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    expect(error.cleanup.failures.map(String)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('supervisor exit timed out'),
        expect.stringContaining('supervisor shutdown incomplete'),
      ]),
    );
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: false,
      stderrEnd: false,
      stderrClose: false,
      ipc: false,
    });
    const lateError = new Error('late child error');
    child.emit('error', lateError);
    child.exitCode = 0;
    child.emit('exit', 0, null);
    child.stderr.emit('end');
    child.stderr.emit('close');
    child.emit('disconnect');
    expect(error.cleanup.lifecycleErrors).toContain(lateError);
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: true,
      stderrEnd: true,
      stderrClose: true,
      ipc: true,
    });
    expect(error.cleanup.failures.map(String)).toEqual(
      expect.arrayContaining([expect.stringContaining('supervisor shutdown incomplete')]),
    );
  });

  it('rejects promptly with the startup diagnostic after timely actual exit', async () => {
    vi.useFakeTimers();
    const { child, result } = begin();
    child.exitCode = 0;
    child.emit('exit', 0, null);
    child.stderr.emit('end');
    child.stderr.emit('close');
    child.emit('disconnect');
    const error = await result;
    expect(error.message).toContain('disposable PostgreSQL did not start');
    expect(error.message).toContain('"phase":"readiness"');
    expect(error.cleanup.failures).toEqual([]);
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: true,
      stderrEnd: true,
      stderrClose: true,
      ipc: true,
    });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('preserves the startup error and disconnect failure while attempting cleanup', async () => {
    vi.useFakeTimers();
    const { child, result } = begin();
    const disconnectError = new Error('controlled disconnect failure');
    child.disconnect.mockImplementation(() => {
      throw disconnectError;
    });
    // The startup continuation runs after the message handler resolves.
    await vi.advanceTimersByTimeAsync(budget);
    const error = await result;
    expect(error.message).toContain('disposable PostgreSQL did not start');
    expect(error.message).toContain('"phase":"readiness"');
    expect(error.cleanup.failures).toContain(disconnectError);
    expect(error.cleanup.failures.map(String)).toEqual(
      expect.arrayContaining([expect.stringContaining('supervisor shutdown incomplete')]),
    );
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
  });
});

describe('early child startup events through the public controller', () => {
  const budget =
    CONTROLLER_SHUTDOWN_MS + 2 * SHUTDOWN_BUDGETS.supervisorExitMs + SHUTDOWN_BUDGETS.stdioMs;

  function begin() {
    const child = new ControlledChild();
    boundary.child = child;
    let settled = false;
    const result = startDisposablePostgres().then(
      () => {
        throw new Error('startup unexpectedly succeeded');
      },
      (error: unknown) => {
        settled = true;
        return error as Error & {
          cleanup: {
            failures: unknown[];
            lifecycleErrors: unknown[];
            evidence: { observed: Record<Evidence, boolean> };
          };
        };
      },
    );
    return { child, result, isSettled: () => settled };
  }

  it('keeps the original child error through bounded cleanup and late actual events', async () => {
    vi.useFakeTimers();
    const { child, result, isSettled } = begin();
    const original = new Error('controlled child failure');
    const disconnectError = new Error('controlled disconnect failure');
    child.disconnect.mockImplementation(() => {
      throw disconnectError;
    });
    child.emit('error', original);
    await vi.advanceTimersByTimeAsync(0);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(budget);
    const error = await result;
    expect(error).toBe(original);
    expect(error.message).toBe('controlled child failure');
    expect(error.cleanup.lifecycleErrors).toContain(original);
    expect(error.cleanup.failures).toContain(disconnectError);
    expect(error.cleanup.failures.map(String)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('supervisor exit timed out'),
        expect.stringContaining('supervisor shutdown incomplete'),
      ]),
    );
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: false,
      ipc: false,
      rootAbsent: false,
    });
    const lateError = new Error('late child error');
    child.emit('error', lateError);
    child.emit('exit', 0, null);
    child.stderr.emit('end');
    child.stderr.emit('close');
    child.emit('disconnect');
    expect(error.cleanup.lifecycleErrors).toContain(lateError);
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: true,
      stderrEnd: true,
      stderrClose: true,
      ipc: true,
      rootAbsent: false,
    });
  });

  it('waits for pending stderr and IPC after an early exit and retains late evidence', async () => {
    vi.useFakeTimers();
    const { child, result, isSettled } = begin();
    child.exitCode = 1;
    child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.stdioMs);
    const error = await result;
    expect(error.message).toContain('supervisor exited (1)');
    expect(error.message).toContain('startup diagnostics');
    expect(error.cleanup.failures.map(String)).toEqual(
      expect.arrayContaining([expect.stringContaining('supervisor shutdown incomplete')]),
    );
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: true,
      stderrEnd: false,
      stderrClose: false,
      ipc: false,
      rootAbsent: false,
    });
    expect(child.kill).not.toHaveBeenCalled();
    child.stderr.emit('end');
    child.stderr.emit('close');
    child.emit('disconnect');
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: true,
      stderrEnd: true,
      stderrClose: true,
      ipc: true,
      rootAbsent: false,
    });
  });

  it('reports an early child error promptly when actual shutdown evidence is timely', async () => {
    vi.useFakeTimers();
    const { child, result } = begin();
    const original = new Error('early child error with timely exit');
    child.emit('error', original);
    child.exitCode = 0;
    child.emit('exit', 0, null);
    child.stderr.emit('end');
    child.stderr.emit('close');
    child.emit('disconnect');
    const error = await result;
    expect(error).toBe(original);
    expect(error.cleanup.failures).toEqual([]);
    expect(error.cleanup.evidence.observed).toMatchObject({
      exit: true,
      stderrEnd: true,
      stderrClose: true,
      ipc: true,
      rootAbsent: false,
    });
    expect(child.kill).not.toHaveBeenCalled();
  });
});
