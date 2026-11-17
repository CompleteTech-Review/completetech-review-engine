import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  awaitSupervisorShutdown,
  observeSupervisorLifecycle,
} from './support/disposable-postgres.js';
import { CONTROLLER_SHUTDOWN_MS, SHUTDOWN_BUDGETS } from './support/fixture-shutdown-protocol.mjs';

class ControlledChild extends EventEmitter {
  readonly stderr = new EventEmitter();
  readonly pid = 123;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn((_signal: NodeJS.Signals) => true);
  asChild(): ChildProcess {
    return this as unknown as ChildProcess;
  }
  exit(): void {
    this.exitCode = 0;
    this.emit('exit', 0, null);
  }
  stdioAndIpc(): void {
    this.stderr.emit('end');
    this.stderr.emit('close');
    this.emit('disconnect');
  }
}

function setup() {
  const child = new ControlledChild();
  const lifecycle = observeSupervisorLifecycle(child.asChild());
  const failures: unknown[] = [];
  const shutdown = awaitSupervisorShutdown(child.asChild(), lifecycle, failures);
  return { child, lifecycle, failures, shutdown };
}

afterEach(() => vi.useRealTimers());

describe('actual supervisor controller stage budgets', () => {
  it('allows actual exit after the former 10 second deadline without signaling or failure', async () => {
    vi.useFakeTimers();
    const { child, lifecycle, failures, shutdown } = setup();
    let settled = false;
    void shutdown.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.serverGraceMs + 1);
    expect(settled).toBe(false);
    expect(child.kill).not.toHaveBeenCalled();
    expect(failures).toEqual([]);
    expect(lifecycle.observed.exit).toBe(false);
    child.stdioAndIpc();
    child.exit();
    await shutdown;
    expect(child.kill).not.toHaveBeenCalled();
    expect(failures).toEqual([]);
    expect(lifecycle.observed.exit).toBe(true);
  });

  it('escalates only the owned child at the derived deadline and retains late actual exit', async () => {
    vi.useFakeTimers();
    const { child, lifecycle, failures, shutdown } = setup();
    child.stdioAndIpc();
    await vi.advanceTimersByTimeAsync(CONTROLLER_SHUTDOWN_MS - 1);
    expect(child.kill).not.toHaveBeenCalled();
    expect(failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
    expect(lifecycle.observed.exit).toBe(false);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.supervisorExitMs);
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.supervisorExitMs + SHUTDOWN_BUDGETS.stdioMs);
    await shutdown;
    expect(failures.map(String)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('supervisor exit timed out'),
        expect.stringContaining('shutdown incomplete (exit=false'),
      ]),
    );
    expect(lifecycle.evidence.observed.exit).toBe(false);
    child.exit();
    expect(lifecycle.evidence.observed.exit).toBe(true);
    expect(lifecycle.evidence.observed.rootAbsent).toBe(false);
    expect(lifecycle.evidence.observed.serverExit).toBe(false);
  });

  it.each(['stderr', 'ipc'] as const)(
    'reports incomplete when %s evidence is missing after exit',
    async (missing) => {
      vi.useFakeTimers();
      const { child, lifecycle, failures, shutdown } = setup();
      child.exit();
      if (missing !== 'stderr') {
        child.stderr.emit('end');
        child.stderr.emit('close');
      }
      if (missing !== 'ipc') child.emit('disconnect');
      await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.stdioMs);
      await shutdown;
      expect(child.kill).not.toHaveBeenCalled();
      expect(failures.map(String)).toEqual(
        expect.arrayContaining([expect.stringContaining('supervisor shutdown incomplete')]),
      );
      expect(lifecycle.observed.exit).toBe(true);
      expect(missing === 'stderr' ? lifecycle.observed.stderrClose : lifecycle.observed.ipc).toBe(
        false,
      );
      if (missing === 'stderr') {
        child.stderr.emit('end');
        child.stderr.emit('close');
      } else child.emit('disconnect');
      expect(
        missing === 'stderr'
          ? lifecycle.evidence.observed.stderrClose
          : lifecycle.evidence.observed.ipc,
      ).toBe(true);
      expect(lifecycle.evidence.observed.rootAbsent).toBe(false);
    },
  );
});
