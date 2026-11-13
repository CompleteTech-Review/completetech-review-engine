import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  runDatabaseVerification,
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
                    `process.stdout.write(${JSON.stringify(text?.slice(0, 3))}); setTimeout(() => {process.stdout.write(${JSON.stringify(text?.slice(3))} + 'x'.repeat(100000)); process.exitCode=1;}, 10);`,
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
    'budgets full-gate nesting for a %i-byte canonical parent',
    async (length) => {
      const parent = await fs.mkdtemp('/tmp/' + 'v'.repeat(length - 11));
      const root = await fs.mkdtemp(join(tmpdir(), 'ctr-diagnostic-'));
      let started = false;
      try {
        expect(Buffer.byteLength(parent)).toBe(length);
        const running = runDatabaseVerification(
          { cwd: process.cwd(), temporaryParent: parent, evidenceParent: root },
          {
            start: async (options) => {
              started = true;
              const nestedSocket = join(
                String(options?.temporaryDirectory),
                'ctrverify-XXXXXX',
                'ctrpg-XXXXXX',
                'socket',
                '.s.PGSQL.5432',
              );
              expect(Buffer.byteLength(nestedSocket)).toBeLessThanOrEqual(100);
              throw new Error('intentional diagnostic start boundary');
            },
          },
        );
        if (length === 32) await expect(running).rejects.toThrow('verification-failed');
        else await expect(running).rejects.toThrow('temporary root is too long');
        expect(started).toBe(length === 32);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
        await fs.rmdir(parent);
      }
    },
  );
});
