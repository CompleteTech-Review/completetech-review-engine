import type * as ChildProcess from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const boundary = vi.hoisted(() => ({ preload: '' }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  const supervisor = fileURLToPath(
    new URL('./support/disposable-postgres-supervisor.mjs', import.meta.url),
  );
  const fork: typeof actual.fork = ((
    modulePath: string | URL,
    args: string[],
    options: ChildProcess.ForkOptions,
  ) => {
    if (String(modulePath) !== supervisor || !boundary.preload)
      return actual.fork(modulePath, args, options);
    const env = { ...options.env };
    env.NODE_OPTIONS = [env.NODE_OPTIONS, `--require=${JSON.stringify(boundary.preload)}`]
      .filter(Boolean)
      .join(' ');
    return actual.fork(modulePath, args, { ...options, env });
  }) as typeof actual.fork;
  return { ...actual, fork };
});

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

// This code runs only in the forked actors. The built-in export synchronization
// makes the real watchdog's ESM spawn import see the wrapped CommonJS function.
function preloadSource(marker: string, inject: boolean): string {
  return `
const { basename } = require('node:path');
if (basename(process.argv[1] || '') === 'disposable-postgres-watchdog.mjs') {
  const cp = require('node:child_process');
  const originalSpawn = cp.spawn;
  cp.spawn = function (file, args, options) {
    const child = originalSpawn.apply(this, arguments);
    if (file === 'setpriv' && Array.isArray(args) && args[0] === '--pdeathsig' &&
        args[1] === 'INT' && basename(args[2] || '') === 'postgres' && args[3] === '-D') {
      const originalKill = child.kill;
      let injected = false;
      child.kill = function (signal) {
        if (${inject} && !injected && signal === 'SIGINT') {
          injected = true;
          const delivered = originalKill.call(this, signal);
          if (!delivered) throw new Error('owned postmaster SIGINT was not delivered');
          require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'controlled-watchdog-sigint-failure\\n', { mode: 0o600 });
          throw new Error('controlled watchdog SIGINT reporting failure');
        }
        return originalKill.apply(this, arguments);
      };
    }
    return child;
  };
  require('node:module').syncBuiltinESMExports();
}
`;
}

describe.skipIf(!enabled)('real watchdog failure propagation', () => {
  it.each([false, true])('closes with injected watchdog failure = %s', async (inject) => {
    const privateDir = mkdtempSync(join(tmpdir(), 'ctr-watchdog-fault-'));
    const preload = join(privateDir, 'preload.cjs');
    const marker = join(privateDir, 'fault-marker');
    let cluster: Awaited<ReturnType<typeof startDisposablePostgres>> | undefined;
    let closing: Promise<void> | undefined;
    let failed = false;
    let firstFailure: unknown;
    const record = (error: unknown) => {
      if (!failed) {
        failed = true;
        firstFailure = error;
      }
    };
    try {
      writeFileSync(preload, preloadSource(marker, inject), { mode: 0o600 });
      boundary.preload = preload;
      cluster = await startDisposablePostgres();
      const root = dirname(String(cluster.worker.options.host));
      expect(dirname(root)).toBe(tmpdir());
      expect(basename(root)).toMatch(/^ctrpg-[A-Za-z0-9]+$/);
      expect(
        [cluster.supervisorPid, cluster.watchdogPid, cluster.serverPid].every(
          (pid) => Number.isInteger(pid) && pid > 0,
        ),
      ).toBe(true);
      closing = cluster.close();
      // Attach the rejection assertion immediately; retain it while checking the
      // independently owned cleanup evidence even when the assertion fails.
      try {
        if (inject) await expect(closing).rejects.toThrow(/supervisor exited/);
        else await expect(closing).resolves.toBeUndefined();
      } catch (error) {
        record(error);
      }
      await cluster.cleanupOutcome.whenSettled();
      const outcome = cluster.cleanupOutcome.snapshot();
      expect(outcome.closeSettled).toBe(true);
      expect(outcome.complete).toBe(true);
      expect(Object.values(outcome.process).every(Boolean)).toBe(true);
      expect(existsSync(root)).toBe(false);
      if (inject) {
        expect(readFileSync(marker, 'utf8')).toBe('controlled-watchdog-sigint-failure\n');
        expect(outcome.failures.length).toBeGreaterThan(0);
      } else {
        expect(existsSync(marker)).toBe(false);
        expect(outcome.failures).toEqual([]);
      }
      await expect(cluster.supervisorExited).resolves.toEqual({
        code: inject ? 1 : 0,
        signal: null,
      });
    } catch (error) {
      record(error);
    } finally {
      boundary.preload = '';
      if (cluster) {
        try {
          // A rejected close is expected in the injected case and already observed.
          if (closing && inject) await closing.catch(() => undefined);
          else await cluster.close();
        } catch (error) {
          record(error);
        }
      }
      try {
        rmSync(privateDir, { recursive: true, force: true });
      } catch (error) {
        record(error);
      }
    }
    if (failed) throw firstFailure;
  });
});
