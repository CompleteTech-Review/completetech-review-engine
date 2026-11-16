import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';
import { SHUTDOWN_BUDGETS } from './support/fixture-shutdown-protocol.mjs';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

// Never infer ownership from a PID alone: require the exact postgres -D argument.
function ownedCommand(pid: number, data: string): boolean {
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    return args.some((arg, index) => arg === '-D' && args[index + 1] === data);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function processState(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return /^\d+ \(.*\) (\S) /.exec(stat)?.[1];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

describe.skipIf(!enabled)('slow owned postmaster shutdown', () => {
  it('allows the full watchdog grace before killing the stopped postmaster', async () => {
    const cluster = await startDisposablePostgres();
    const root = dirname(String(cluster.worker.options.host));
    const data = join(root, 'data');
    const pid = cluster.serverPid;
    let failure: unknown;
    let failed = false;
    try {
      expect(dirname(root)).toBe(tmpdir());
      expect(root.slice(dirname(root).length + 1)).toMatch(/^ctrpg-[A-Za-z0-9]+$/);
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      expect(ownedCommand(pid, data)).toBe(true);
      process.kill(pid, 'SIGSTOP');

      // Confirm the kernel actually stopped this exact process, with a bounded poll.
      const stopDeadline = Date.now() + 1000;
      while (processState(pid) !== 'T' && Date.now() < stopDeadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(ownedCommand(pid, data)).toBe(true);
      expect(processState(pid)).toBe('T');

      expect(SHUTDOWN_BUDGETS.serverGraceMs).toBe(10000);
      await cluster.close(); // Rejection includes any premature parent timeout.
      const phases = cluster.cleanupPhases();
      const index = (name: string) =>
        phases.findIndex(({ phase }) => phase.endsWith(`watchdog ${name}`));
      const sigint = index('sigint');
      const sigkill = index('sigkill');
      const serverExit = index('server-exit');
      const removeEnd = index('remove-end');
      expect(sigint).toBeGreaterThanOrEqual(0);
      expect(sigkill).toBeGreaterThan(sigint);
      expect(serverExit).toBeGreaterThan(sigkill);
      expect(removeEnd).toBeGreaterThan(serverExit);
      // Permit 25ms for scheduling/rounding of independently observed markers.
      expect(phases[sigkill]!.elapsedMs - phases[sigint]!.elapsedMs).toBeGreaterThanOrEqual(
        SHUTDOWN_BUDGETS.serverGraceMs - 25,
      );
      await expect(cluster.supervisorExited).resolves.toEqual({ code: 0, signal: null });
      const outcome = cluster.cleanupOutcome.snapshot();
      expect(outcome.complete).toBe(true);
      expect(outcome.closeSettled).toBe(true);
      expect(outcome.failures).toEqual([]);
      expect(Object.values(outcome.process).every(Boolean)).toBe(true);
      expect(existsSync(root)).toBe(false);
      const state = processState(pid);
      expect(state === undefined || state === 'Z').toBe(true);
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      try {
        // Recheck immediately before SIGCONT; never signal a reused or ambient PID.
        if (ownedCommand(pid, data)) process.kill(pid, 'SIGCONT');
        await cluster.close();
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }
    if (failed) throw failure;
  });
});
