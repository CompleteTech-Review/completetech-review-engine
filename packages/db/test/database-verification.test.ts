import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

async function waitForFile(file: string): Promise<string> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const content = await readFile(file, 'utf8');
      if (content.trim()) return content;
      await new Promise((resolve) => setTimeout(resolve, 25));
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw new Error('owned fixture did not publish its marker');
}

async function expectStopped(pid: number): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('invalid owned process marker');
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    // A killed child may remain a zombie until the host init reaps it.
    try {
      const status = await readFile(`/proc/${pid}/stat`, 'utf8');
      if (
        status
          .slice(status.lastIndexOf(')') + 1)
          .trim()
          .startsWith('Z ')
      )
        return;
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('owned process did not stop');
}
import {
  connectionUrl,
  DATABASE_VERIFICATION_PHASES,
  parseVerificationArguments,
  runDatabaseVerification,
  temporaryCapacity,
} from './support/database-verification.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('owned verification configuration', () => {
  it('preserves every dedicated database gate and first/repeated fixture proof', () => {
    expect(DATABASE_VERIFICATION_PHASES.map(({ name }) => name)).toEqual([
      'inventory',
      'tests',
      'catalog',
      'idempotency',
      'migrations',
      'fixtures-first',
      'fixtures-repeat',
    ]);
    expect(DATABASE_VERIFICATION_PHASES[1]?.args).toContain('--maxWorkers=2');
    expect(
      DATABASE_VERIFICATION_PHASES[5]?.expectedOutput?.test(
        'billing fixtures loaded in schema public (ci target): 57 row(s) inserted',
      ),
    ).toBe(true);
    expect(
      DATABASE_VERIFICATION_PHASES[5]?.expectedOutput?.test(
        'billing fixtures loaded in schema public (ci target): 0 row(s) inserted',
      ),
    ).toBe(false);
  });

  it('accepts only explicit storage options, never a supplied connection or shell command', () => {
    expect(
      parseVerificationArguments(
        ['--temp-root', '/var/tmp', '--archive-dir', '/var/tmp/evidence'],
        '/repo/packages/db',
      ),
    ).toMatchObject({ temporaryParent: '/var/tmp', evidenceParent: '/var/tmp/evidence' });
    for (const args of [
      ['--database-url', 'private'],
      ['--command', 'echo'],
      ['--temp-root'],
      ['--temp-root', '/tmp', '--temp-root', '/var/tmp'],
    ])
      expect(() => parseVerificationArguments(args, '/repo/packages/db')).toThrow('usage:');
  });

  it('reports quota as unmeasured rather than treating statfs free space as quota evidence', async () => {
    const capacity = await temporaryCapacity(tmpdir());
    expect(capacity).toMatchObject({ userQuota: 'not-measured' });
    expect(capacity.filesystemAvailableBytes).toBeGreaterThanOrEqual(0);
    expect(capacity.filesystemAvailableInodes).toBeGreaterThanOrEqual(0);
  });
});

describe.skipIf(!enabled)('owned verification lifecycle', () => {
  it.each([
    { code: 0, large: false, expansion: false },
    { code: 0, large: false, expansion: true },
    { code: 0, large: true },
    { code: 7, large: true },
  ])(
    'disposes owned data and retains bounded redacted evidence: %j',
    async ({ code, large, expansion }) => {
      const root = await mkdtemp(join(tmpdir(), 'ctrverify-test-'));
      const marker = join(root, 'unrelated');
      await writeFile(marker, 'keep me');
      let clusterRoot = '';
      let generatedPassword = '';
      const oldToken = process.env['CTR_LOG_TEST_TOKEN'];
      if (expansion) process.env['CTR_LOG_TEST_TOKEN'] = 's';
      try {
        const result = runDatabaseVerification(
          {
            cwd: process.cwd(),
            temporaryParent: tmpdir(),
            evidenceParent: join(root, 'evidence'),
          },
          {
            start: async (options) => {
              const cluster = await startDisposablePostgres(options);
              clusterRoot = dirname(String(cluster.admin.options.host));
              generatedPassword = String(cluster.admin.options.password);
              // A real pg URL parser/driver must resolve the generated private socket target.
              const { Pool } = await import('pg');
              const check = new Pool({ connectionString: connectionUrl(cluster) });
              try {
                expect((await check.query('SELECT current_user AS name')).rows[0]?.name).toBe(
                  'ctr_admin',
                );
              } finally {
                await check.end();
              }
              return cluster;
            },
            executable: process.execPath,
            phases: [
              {
                name: 'probe',
                args: [
                  '-e',
                  `
          const url = new URL(process.env.DATABASE_URL);
          if (process.env.DB_TESTS_REQUIRED !== '1' || process.env.CTR_FIXTURE_TESTS !== '1') process.exit(9);
          process.stdout.write(${expansion ? "'é'.repeat(30000) + 's'.repeat(5000)" : "'x'.repeat(" + (large ? 100000 : 10) + ')'} + '\\n' + decodeURIComponent(url.password) + '\\n' + url.href);
          process.exit(${code});
        `,
                ],
              },
            ],
          },
        );
        if (code === 0) await expect(result).resolves.toContain('run-');
        else await expect(result).rejects.toThrow('database verification failed');
        expect(existsSync(clusterRoot)).toBe(false);
        expect(await readFile(marker, 'utf8')).toBe('keep me');
        const [run] = await readdir(join(root, 'evidence'));
        const evidence = join(root, 'evidence', String(run));
        const log = await readFile(join(evidence, 'probe.log'), 'utf8');
        expect(log).not.toContain(generatedPassword);
        expect(log).not.toContain('postgres://');
        expect(Buffer.byteLength(log)).toBeLessThanOrEqual(65536);
        expect(JSON.parse(await readFile(join(evidence, 'probe.json'), 'utf8'))).toMatchObject({
          code,
          passed: code === 0,
          truncated: large || Boolean(expansion),
        });
        expect(JSON.parse(await readFile(join(evidence, 'result.json'), 'utf8'))).toMatchObject({
          passed: code === 0,
        });
      } finally {
        if (oldToken === undefined) delete process.env['CTR_LOG_TEST_TOKEN'];
        else process.env['CTR_LOG_TEST_TOKEN'] = oldToken;
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('cancels startup through its IPC owner and confirms disposal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ctrverify-startup-'));
    const cancellation = new AbortController();
    try {
      await expect(
        runDatabaseVerification(
          {
            cwd: process.cwd(),
            evidenceParent: root,
            temporaryParent: tmpdir(),
            signal: cancellation.signal,
          },
          {
            start: async (options) => {
              setTimeout(() => cancellation.abort(), 10);
              return startDisposablePostgres(options);
            },
            executable: process.execPath,
            phases: [{ name: 'unreached', args: ['-e', 'process.exit(0)'] }],
          },
        ),
      ).rejects.toThrow('cancelled');
      const [run] = await readdir(root);
      expect(
        JSON.parse(await readFile(join(root, String(run), 'result.json'), 'utf8')),
      ).toMatchObject({
        passed: false,
        failureCategory: 'cancelled',
        dataRetention: 'owned data disposed',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports cancellation during final database disposal as failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ctrverify-dispose-'));
    const cancellation = new AbortController();
    try {
      await expect(
        runDatabaseVerification(
          {
            cwd: process.cwd(),
            evidenceParent: root,
            temporaryParent: tmpdir(),
            signal: cancellation.signal,
          },
          {
            start: async (options) => {
              const cluster = await startDisposablePostgres(options);
              return {
                ...cluster,
                close: async () => {
                  cancellation.abort();
                  await cluster.close();
                },
              };
            },
            executable: process.execPath,
            phases: [{ name: 'success', args: ['-e', 'process.exit(0)'] }],
          },
        ),
      ).rejects.toThrow('cancelled');
      const [run] = await readdir(root);
      expect(
        JSON.parse(await readFile(join(root, String(run), 'result.json'), 'utf8')),
      ).toMatchObject({
        passed: false,
        failureCategory: 'cancelled',
        dataRetention: 'owned data disposed',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('cancels only its owned child and stops its server before rejecting', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ctrverify-cancel-'));
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    const cancellation = new AbortController();
    let clusterRoot = '';
    try {
      const running = runDatabaseVerification(
        {
          cwd: process.cwd(),
          temporaryParent: tmpdir(),
          evidenceParent: root,
          signal: cancellation.signal,
        },
        {
          start: async (options) => {
            const cluster = await startDisposablePostgres(options);
            clusterRoot = dirname(String(cluster.admin.options.host));
            setTimeout(() => cancellation.abort(), 100);
            return cluster;
          },
          executable: process.execPath,
          phases: [{ name: 'waiting', args: ['-e', 'setInterval(() => {}, 1000)'] }],
        },
      );
      await expect(running).rejects.toThrow('database verification failed');
      expect(existsSync(clusterRoot)).toBe(false);
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
    } finally {
      unrelated.kill('SIGTERM');
      if (unrelated.exitCode === null && unrelated.signalCode === null)
        await new Promise<void>((done) => unrelated.once('close', () => done()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['success', 'timeout', 'cancel'] as const)(
    'stops anchored phase descendants after %s, preserving an unrelated process',
    async (mode) => {
      const root = await mkdtemp(join(tmpdir(), 'ctrverify-tree-'));
      const childMarker = join(root, 'child');
      const grandchildMarker = join(root, 'grandchild');
      const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
        stdio: 'ignore',
      });
      const cancellation = new AbortController();
      const grandchild = `require('node:fs').writeFileSync(${JSON.stringify(grandchildMarker)}, String(process.pid));
      process.on('SIGTERM', () => {}); setTimeout(() => {}, 15000);`;
      const command = `require('node:fs').writeFileSync(${JSON.stringify(childMarker)}, String(process.pid));
      require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {stdio:'inherit'});
      ${mode === 'success' ? 'setTimeout(() => process.exit(0), 200);' : 'setTimeout(() => {}, 15000);'}`;
      const started = Date.now();
      try {
        const running = runDatabaseVerification(
          {
            cwd: process.cwd(),
            temporaryParent: tmpdir(),
            evidenceParent: join(root, 'evidence'),
            signal: cancellation.signal,
            phaseTimeoutMs: mode === 'timeout' ? 1000 : 15000,
          },
          { executable: process.execPath, phases: [{ name: 'tree', args: ['-e', command] }] },
        );
        const childPid = Number(await waitForFile(childMarker));
        const grandchildPid = Number(await waitForFile(grandchildMarker));
        if (mode === 'cancel') cancellation.abort();
        if (mode === 'success') await expect(running).resolves.toContain('run-');
        else await expect(running).rejects.toThrow('database verification failed');
        expect(Date.now() - started).toBeLessThan(10000);
        await expectStopped(childPid);
        await expectStopped(grandchildPid);
        expect(unrelated.exitCode).toBeNull();
        expect(unrelated.signalCode).toBeNull();
      } finally {
        unrelated.kill('SIGTERM');
        if (unrelated.exitCode === null && unrelated.signalCode === null)
          await new Promise<void>((done) => unrelated.once('close', () => done()));
        await rm(root, { recursive: true, force: true });
      }
    },
    30000,
  );

  it('uses the watchdog to dispose its cluster after abrupt launcher death', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ctrverify-death-'));
    const module = fileURLToPath(new URL('./support/database-verification.ts', import.meta.url));
    const nestedMarker = join(root, 'nested.json');
    const descendantMarker = join(root, 'descendant');
    const fixtureModule = fileURLToPath(
      new URL('./support/disposable-postgres.ts', import.meta.url),
    );
    const nestedSource = `import { startDisposablePostgres } from ${JSON.stringify(fixtureModule)};
      import { writeFile, rename } from 'node:fs/promises';
      import { spawn } from 'node:child_process';
      spawn(process.execPath, ['-e', ${JSON.stringify("require('node:fs').writeFileSync(" + JSON.stringify(descendantMarker) + ", String(process.pid)); process.on('SIGTERM', () => {}); setTimeout(() => {}, 15000);")}], {stdio:'ignore'});
      const cluster = await startDisposablePostgres();
      await writeFile(${JSON.stringify(nestedMarker + '.pending')}, JSON.stringify({root:cluster.admin.options.host,pid:cluster.serverPid,phase:process.pid}));
      await rename(${JSON.stringify(nestedMarker + '.pending')}, ${JSON.stringify(nestedMarker)});
      await new Promise(() => {});`;
    const source = `import { runDatabaseVerification } from ${JSON.stringify(module)};
      await runDatabaseVerification({cwd:process.cwd(),evidenceParent:${JSON.stringify(root)},temporaryParent:${JSON.stringify(tmpdir())}},
        {executable:process.execPath,phases:[{name:'waiting',args:['--import','tsx','--input-type=module','-e',${JSON.stringify(nestedSource)}]}]});`;
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', source],
      { stdio: 'ignore' },
    );
    let temporary: string | undefined;
    let owned: { clusterRoot: string; serverPid: number } | undefined;
    try {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && !owned) {
        const [run] = await readdir(root);
        if (run) {
          try {
            owned = JSON.parse(await readFile(join(root, run, 'owned.json'), 'utf8'));
          } catch {
            /* Startup has not published its ownership record yet. */
          }
        }
        if (!owned) await sleep(25);
      }
      expect(owned).toBeDefined();
      temporary = dirname(owned!.clusterRoot);
      const nested = JSON.parse(await waitForFile(nestedMarker)) as {
        root: string;
        pid: number;
        phase: number;
      };
      const descendant = Number(await waitForFile(descendantMarker));
      child.kill('SIGKILL');
      await new Promise<void>((done) => child.once('close', () => done()));
      const stopped = Date.now() + 10000;
      while (existsSync(owned!.clusterRoot) && Date.now() < stopped) await sleep(25);
      expect(existsSync(owned!.clusterRoot)).toBe(false);
      await expectStopped(owned!.serverPid);
      await expectStopped(nested.pid);
      await expectStopped(nested.phase);
      await expectStopped(descendant);
      const nestedRoot = dirname(nested.root);
      const nestedDeadline = Date.now() + 12000;
      while (existsSync(nestedRoot) && Date.now() < nestedDeadline) await sleep(25);
      expect(existsSync(nestedRoot)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (temporary && existsSync(temporary) && (await readdir(temporary)).length === 0)
        await rmdir(temporary);
      await rm(root, { recursive: true, force: true });
    }
  }, 25000);
});
