import { fork } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

it.each(['pool', 'watchdog', 'epipe', 'epipe-fallback'])(
  'reports the %s stall while the supervisor is still pending',
  async (fault) => {
    const dir = await mkdtemp(join(tmpdir(), 'ctr-phase-test-'));
    const support = fileURLToPath(
      new URL('./support/disposable-postgres-supervisor.mjs', import.meta.url),
    );
    const release = join(dir, 'release');
    const root = await mkdtemp(join(tmpdir(), 'ctrpg-'));
    const killTrigger = join(dir, 'kill-watchdog');
    const watchdogExit = join(dir, 'watchdog-exited');
    await mkdir(join(dir, 'node_modules', 'pg'), { recursive: true });
    await writeFile(
      join(dir, 'node_modules', 'pg', 'package.json'),
      JSON.stringify({ type: 'module', exports: './index.mjs' }),
    );
    await writeFile(
      join(dir, 'node_modules', 'pg', 'index.mjs'),
      `
    import { EventEmitter } from 'node:events';
    import { access } from 'node:fs/promises'; import { setTimeout as delay } from 'node:timers/promises';
    class Client extends EventEmitter {}
    class Pool extends EventEmitter {
      constructor(options) { super(); this.Client = options.Client; }
      async query() { this.client ??= new this.Client(); }
      async end() {
        const client = this.client;
        void (async () => {
          if (process.env.FAULT !== 'watchdog') for (;;) { try { await access(process.env.RELEASE); break; } catch { await delay(10); } }
          client.emit('end');
        })();
      }
    }
    export default { Client, Pool };
  `,
    );
    await writeFile(join(dir, 'disposable-postgres-supervisor.mjs'), await readFile(support));
    await writeFile(
      join(dir, 'fixture-supervisor-pool.mjs'),
      await readFile(new URL('./support/fixture-supervisor-pool.mjs', import.meta.url)),
    );
    await writeFile(
      join(dir, 'fixture-supervisor-lifecycle.mjs'),
      await readFile(new URL('./support/fixture-supervisor-lifecycle.mjs', import.meta.url)),
    );
    await writeFile(
      join(dir, 'fixture-shutdown-protocol.mjs'),
      await readFile(new URL('./support/fixture-shutdown-protocol.mjs', import.meta.url)),
    );
    await writeFile(
      join(dir, 'disposable-postgres-diagnostics.mjs'),
      await readFile(new URL('./support/disposable-postgres-diagnostics.mjs', import.meta.url)),
    );
    await writeFile(
      join(dir, 'disposable-postgres-watchdog.mjs'),
      `
    import { access } from 'node:fs/promises'; import { setTimeout as delay } from 'node:timers/promises';
    process.send({type:'startup',host:${JSON.stringify(join(root, 'socket'))},serverPid:process.pid});
    if (process.env.FAULT === 'epipe-fallback') {
      const timer = setInterval(async () => { try { await access(process.env.KILL_TRIGGER); clearInterval(timer); process.kill(process.pid, 'SIGKILL'); } catch {} }, 10);
    }
    process.on('disconnect', async () => {
      process.stderr.write('CTR_FIXTURE_PHASE watchdog stop\\n');
      if (process.env.FAULT === 'watchdog') for (;;) { try { await access(process.env.RELEASE); break; } catch { await delay(10); } }
    });
  `,
    );
    const marker = join(dir, 'epipe-injected');
    const preload = join(dir, 'inject.cjs');
    await writeFile(
      preload,
      `
      const fs = require('node:fs');
      const ChildProcess = require('node:child_process').ChildProcess;
      const originalEmit = ChildProcess.prototype.emit;
      ChildProcess.prototype.emit = function(event, ...args) {
        const result = originalEmit.call(this, event, ...args);
        if (event === 'exit' && args[1] === 'SIGKILL') fs.writeFileSync(process.env.WATCHDOG_EXIT, 'exited');
        return result;
      };
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = (chunk, ...args) => {
        if (String(chunk).includes('CTR_FIXTURE_PHASE supervisor pool-end')) {
          process.nextTick(() => {
            fs.writeFileSync(process.env.EPIPE_MARKER, 'injected');
            process.stderr.emit('error', Object.assign(new Error('injected'), { code: 'EPIPE' }));
          });
        }
        return write(chunk, ...args);
      };
    `,
    );
    const child = fork(join(dir, 'disposable-postgres-supervisor.mjs'), [], {
      execArgv: fault.startsWith('epipe') ? ['--require', preload] : [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: {
        ...process.env,
        FAULT: fault,
        RELEASE: release,
        EPIPE_MARKER: marker,
        KILL_TRIGGER: killTrigger,
        WATCHDOG_EXIT: watchdogExit,
      },
    });
    const phases = fixturePhases();
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      phases.add(chunk.toString());
    });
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
      const expected = fault === 'watchdog' ? 'watchdog stop' : 'supervisor pool-start';
      const forbidden = fault === 'watchdog' ? 'supervisor watchdog-exit' : 'supervisor pool-end';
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
      if (fault === 'epipe-fallback') {
        await writeFile(killTrigger, 'kill');
        for (let i = 0; i < 200; i++) {
          try {
            await access(watchdogExit);
            break;
          } catch {
            await delay(10);
          }
        }
        await access(watchdogExit);
      }
    } finally {
      await writeFile(release, 'release');
      const result = await Promise.race([
        exited,
        delay(5000).then(() => {
          throw new Error('test supervisor did not exit');
        }),
      ]);
      // The deliberately killed watchdog is a cleanup failure even after recovery removes the root.
      expect(result).toEqual({ code: fault === 'epipe-fallback' ? 1 : 0, signal: null });
      if (fault.startsWith('epipe')) await expect(access(marker)).resolves.toBeUndefined();
      if (fault === 'epipe-fallback') {
        await expect(access(watchdogExit)).resolves.toBeUndefined();
        expect(stderr).toContain('CTR_FIXTURE supervisor cleanup failed\n');
        expect(phases.snapshot().map((event) => event.phase)).toContain('supervisor watchdog-exit');
        expect(phases.snapshot().map((event) => event.phase)).toContain('supervisor shutdown-end');
        await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
      } else await rm(root, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  },
  15000,
);

it('continues watchdog cleanup when the supervisor stderr reader disappears', async () => {
  const bin = await mkdtemp(join(tmpdir(), 'ctr-phase-watchdog-'));
  const ready = join(bin, 'ready');
  const finished = join(bin, 'finished');
  await writeFile(join(bin, 'initdb'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await writeFile(
    join(bin, 'fake-postgres.cjs'),
    `const fs = require('node:fs');
process.on('SIGINT', () => { fs.writeFileSync(process.env.FAKE_FINISHED, 'done'); process.exit(0); });
fs.writeFileSync(process.env.FAKE_READY, 'ready');
setInterval(() => {}, 1000);
`,
  );
  await writeFile(join(bin, 'postgres'), '#!/bin/sh\nexec "$FAKE_NODE" "$FAKE_SCRIPT"\n', {
    mode: 0o755,
  });
  const script = fileURLToPath(
    new URL('./support/disposable-postgres-watchdog.mjs', import.meta.url),
  );
  const watchdog = fork(script, [], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: {
      ...process.env,
      CTR_TEST_PG_BINDIR: bin,
      FAKE_READY: ready,
      FAKE_FINISHED: finished,
      FAKE_NODE: process.execPath,
      FAKE_SCRIPT: join(bin, 'fake-postgres.cjs'),
    },
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    watchdog.once('exit', (code, signal) => resolve({ code, signal })),
  );
  let result: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  try {
    const startup = await Promise.race([
      new Promise<{ host?: string; error?: string }>((resolve) =>
        watchdog.once('message', resolve),
      ),
      exited.then(() => {
        throw new Error('test watchdog exited before startup');
      }),
      delay(5000).then(() => {
        throw new Error('test watchdog startup timed out');
      }),
    ]);
    if (startup.error || !startup.host) throw new Error('test watchdog startup failed');
    for (let i = 0; i < 500; i++) {
      try {
        await access(ready);
        break;
      } catch {
        if (watchdog.exitCode !== null || watchdog.signalCode !== null)
          throw new Error('fake postmaster exited before readiness');
        await delay(10);
      }
    }
    await access(ready);
    watchdog.stderr?.destroy();
    watchdog.disconnect();
    result = await Promise.race([
      exited,
      delay(5000).then(() => {
        throw new Error('test watchdog did not exit');
      }),
    ]);
    expect(result).toEqual({ code: 0, signal: null });
    await expect(access(finished)).resolves.toBeUndefined();
    await expect(access(dirname(startup.host))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    if (watchdog.connected) watchdog.disconnect();
    result ??= await Promise.race([exited, delay(5000).then(() => undefined)]);
    // Retain the test executable when shutdown cannot be proved.
    if (result?.code === 0 && result.signal === null)
      await rm(bin, { recursive: true, force: true });
  }
}, 15000);
