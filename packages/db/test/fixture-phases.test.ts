import { fork } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { fixturePhases } from './support/fixture-phases.js';
import { webhookCleanupDiagnostics } from './support/webhook-cleanup-diagnostics.js';

it('filters split and oversized stderr, bounds events, and exposes only fixed labels', () => {
  let time = 0;
  const phases = fixturePhases(() => time);
  phases.add('secret-password\nCTR_FIXTURE_PHASE supervisor pool-');
  time = 5;
  phases.add('start\nCTR_FIXTURE_PHASE watchdog secret-password\n');
  phases.add('x'.repeat(5000));
  phases.add('\nCTR_FIXTURE_PHASE supervisor pool-start\n');
  expect(phases.snapshot()).toEqual([{ phase: 'supervisor pool-start', elapsedMs: 5 }]);
  expect(JSON.stringify(phases.snapshot())).not.toContain('secret-password');
});

it.each(['pool', 'watchdog'])(
  'reports the %s stall while the supervisor is still pending',
  async (fault) => {
    const dir = await mkdtemp(join(tmpdir(), 'ctr-phase-test-'));
    const support = fileURLToPath(
      new URL('./support/disposable-postgres-supervisor.mjs', import.meta.url),
    );
    const release = join(dir, 'release');
    await mkdir(join(dir, 'node_modules', 'pg'), { recursive: true });
    await writeFile(
      join(dir, 'node_modules', 'pg', 'package.json'),
      JSON.stringify({ type: 'module', exports: './index.mjs' }),
    );
    await writeFile(
      join(dir, 'node_modules', 'pg', 'index.mjs'),
      `
    import { access } from 'node:fs/promises'; import { setTimeout as delay } from 'node:timers/promises';
    export default { Pool: class { on() {} async query() {} async end() {
      if (process.env.FAULT === 'pool') for (;;) { try { await access(process.env.RELEASE); return; } catch { await delay(10); } }
    } } };
  `,
    );
    await writeFile(join(dir, 'disposable-postgres-supervisor.mjs'), await readFile(support));
    await writeFile(
      join(dir, 'disposable-postgres-watchdog.mjs'),
      `
    import { access } from 'node:fs/promises'; import { setTimeout as delay } from 'node:timers/promises';
    process.send({host:'/tmp/ctrpg-ABCDE/socket',serverPid:process.pid});
    process.on('disconnect', async () => {
      process.stderr.write('CTR_FIXTURE_PHASE watchdog stop\\n');
      if (process.env.FAULT === 'watchdog') for (;;) { try { await access(process.env.RELEASE); break; } catch { await delay(10); } }
    });
  `,
    );
    const child = fork(join(dir, 'disposable-postgres-supervisor.mjs'), [], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, FAULT: fault, RELEASE: release },
    });
    const phases = fixturePhases();
    child.stderr?.on('data', (chunk: Buffer) => phases.add(chunk.toString()));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    );
    try {
      await Promise.race([
        new Promise<void>((resolve, reject) => {
          child.once('message', (message: { error?: string }) =>
            message.error ? reject(new Error(message.error)) : resolve(),
          );
          child.once('error', reject);
        }),
        delay(5000).then(() => {
          throw new Error('test supervisor startup timed out');
        }),
      ]);
      child.disconnect();
      const expected = fault === 'pool' ? 'supervisor pool-start' : 'watchdog stop';
      const forbidden = fault === 'pool' ? 'supervisor pool-end' : 'supervisor watchdog-exit';
      for (let i = 0; i < 200 && !phases.snapshot().some((event) => event.phase === expected); i++)
        await delay(10);
      expect(phases.snapshot().map((event) => event.phase)).toContain(expected);
      expect(phases.snapshot().map((event) => event.phase)).not.toContain(forbidden);
      const snapshots: unknown[] = [];
      const report = webhookCleanupDiagnostics((snapshot) => snapshots.push(snapshot));
      report.observeSupervisor(exited);
      report.report(true, phases.snapshot);
      expect(snapshots).toEqual([
        expect.objectContaining({
          fixturePhases: expect.arrayContaining([expect.objectContaining({ phase: expected })]),
          phases: [expect.objectContaining({ phase: 'supervisor exit', state: 'pending' })],
        }),
      ]);
      expect(child.exitCode).toBeNull();
    } finally {
      await writeFile(release, 'release');
      const result = await Promise.race([
        exited,
        delay(5000).then(() => {
          throw new Error('test supervisor did not exit');
        }),
      ]);
      expect(result).toEqual({ code: 0, signal: null });
      await rm(dir, { recursive: true, force: true });
    }
  },
  15000,
);
