import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { phaseDescendantProbe } from './support/phase-descendant-probe.js';
import {
  runDatabaseVerification,
  assertTemporarySocketRoot,
  type VerificationPorts,
} from './support/database-verification.js';

// Diagnostic boundary tests use real phase subprocesses, but no database server.
const fakeStart: NonNullable<VerificationPorts['start']> = async (options) => {
  const admin = new Pool({
    host: join(options?.temporaryDirectory ?? tmpdir(), 'ctrpg-AAAAAA', 'socket'),
    user: 'diagnostic-probe',
    password: 'test-placeholder',
  });
  return {
    admin,
    worker: admin,
    operations: admin,
    schema: 'unused',
    supervisorPid: 0,
    watchdogPid: 0,
    serverPid: 0,
    supervisorExited: Promise.resolve({ code: 0, signal: null }),
    close: () => admin.end(),
  };
};

async function aggregate(root: string): Promise<Record<string, unknown>> {
  const [run] = await fs.readdir(root);
  return JSON.parse(await fs.readFile(join(root, String(run), 'result.json'), 'utf8'));
}

describe('owned verification diagnostic boundaries without PostgreSQL', () => {
  it('waits for delayed grandchild readiness before successful command exit', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'ctr-diagnostic-'));
    const grandchildMarker = join(root, 'grandchild');
    try {
      await runDatabaseVerification(
        { cwd: process.cwd(), temporaryParent: tmpdir(), evidenceParent: join(root, 'evidence') },
        {
          start: fakeStart,
          executable: process.execPath,
          phases: [
            {
              name: 'probe',
              args: [
                '-e',
                phaseDescendantProbe({
                  childMarker: join(root, 'child'),
                  grandchildMarker,
                  exitOnReady: true,
                  grandchildStartupDelayMs: 500,
                }),
              ],
            },
          ],
        },
      );
      expect(Number(await fs.readFile(grandchildMarker, 'utf8'))).toBeGreaterThan(1);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['EDQUOT: Disk quota exceeded', 'user-quota-exhausted'],
    ['ENOSPC: No space left on device', 'filesystem-capacity-exhausted'],
  ])(
    'preserves child %s classification even when diagnostic output is omitted',
    async (text, category) => {
      const root = await fs.mkdtemp(join(tmpdir(), 'ctr-diagnostic-'));
      try {
        await expect(
          runDatabaseVerification(
            { cwd: process.cwd(), temporaryParent: tmpdir(), evidenceParent: root },
            {
              start: fakeStart,
              executable: process.execPath,
              phases: [
                {
                  name: 'probe',
                  args: [
                    '-e',
                    "const text = process.argv[1]; process.stdout.write(text.slice(0, 3)); setTimeout(() => {process.stdout.write(text.slice(3) + 'x'.repeat(100000)); process.exitCode=1;}, 10);",
                    text,
                  ],
                },
              ],
            },
          ),
        ).rejects.toThrow(String(category));
        expect(await aggregate(root)).toMatchObject({ passed: false, failureCategory: category });
        const [run] = await fs.readdir(root);
        const phase = JSON.parse(await fs.readFile(join(root, String(run), 'probe.json'), 'utf8'));
        expect(phase).toMatchObject({ passed: false, truncated: true, failureCategory: category });
        expect(await fs.readFile(join(root, String(run), 'probe.log'), 'utf8')).toContain(
          'output omitted',
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );

  it('reports a missing executable as a launch failure rather than cancellation', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'ctr-diagnostic-'));
    try {
      await expect(
        runDatabaseVerification(
          { cwd: process.cwd(), temporaryParent: tmpdir(), evidenceParent: root },
          {
            start: fakeStart,
            executable: '/ctr-no-such-verification-command',
            phases: [{ name: 'probe', args: [] }],
          },
        ),
      ).rejects.toThrow('phase-launch-failed');
      expect(await aggregate(root)).toMatchObject({
        passed: false,
        failureCategory: 'phase-launch-failed',
      });
      const [run] = await fs.readdir(root);
      expect(
        JSON.parse(await fs.readFile(join(root, String(run), 'probe.json'), 'utf8')),
      ).toMatchObject({ spawnFailed: true, supervisorStopReason: 'spawn-failed' });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects cancellation delivered during the final asynchronous result write', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'ctr-diagnostic-'));
    const cancellation = new AbortController();
    const original = fs.writeFile;
    fs.writeFile = async (...args) => {
      if (String(args[0]).endsWith('/result.json')) cancellation.abort();
      return original(...args);
    };
    syncBuiltinESMExports();
    try {
      await expect(
        runDatabaseVerification(
          {
            cwd: process.cwd(),
            temporaryParent: tmpdir(),
            evidenceParent: root,
            signal: cancellation.signal,
          },
          { start: fakeStart, phases: [] },
        ),
      ).rejects.toThrow('cancelled');
      expect(await aggregate(root)).toMatchObject({ passed: false, failureCategory: 'cancelled' });
    } finally {
      fs.writeFile = original;
      syncBuiltinESMExports();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it.each([32, 33, 49])(
    'budgets full-gate nesting for a %i-byte canonical parent without filesystem I/O',
    (length) => {
      const parent = '/' + 'v'.repeat(length - 1);
      const outer = () => assertTemporarySocketRoot(parent, 2);
      const nested = () => assertTemporarySocketRoot(join(parent, 'ctrverify-XXXXXX'), 1);
      if (length === 32) {
        expect(outer).not.toThrow();
        expect(nested).not.toThrow();
      } else {
        expect(outer).toThrow('temporary root is too long');
        expect(nested).toThrow('temporary root is too long');
      }
    },
  );
});
