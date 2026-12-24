import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';
import { CONTROLLER_SHUTDOWN_MS, SHUTDOWN_BUDGETS } from './support/fixture-shutdown-protocol.mjs';
import {
  awaitSupervisorShutdown,
  FixtureCleanupOutcome,
  observeSupervisorLifecycle,
  startDisposablePostgres,
} from './support/disposable-postgres.js';

describe('supervisor lifecycle observation', () => {
  function fakeChild(pid: number | undefined = 123) {
    const child = new EventEmitter() as EventEmitter & {
      pid: number | undefined;
      stderr: EventEmitter;
    };
    child.pid = pid;
    child.stderr = new EventEmitter();
    return child;
  }

  it.each([
    'exit',
    'stderrEnd',
    'stderrClose',
    'ipc',
    'serverExit',
    'removeEnd',
    'watchdogExit',
    'rootAbsent',
  ] as const)(
    'keeps fixture completion pending for missing %s and accepts late actual evidence',
    async (missing) => {
      vi.useFakeTimers();
      const root = mkdtempSync(join(tmpdir(), 'ctr-evidence-'));
      try {
        const child = fakeChild();
        Object.assign(child, { exitCode: null, signalCode: null, kill: vi.fn(() => true) });
        const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
        const outcome = new FixtureCleanupOutcome([], lifecycle.errors, lifecycle.evidence);
        const deliver = {
          exit: () => child.emit('exit', 0, null),
          stderrEnd: () => child.stderr.emit('end'),
          stderrClose: () => child.stderr.emit('close'),
          ipc: () => child.emit('disconnect'),
          serverExit: () => lifecycle.evidence.data('CTR_FIXTURE_PHASE watchdog server-exit\n'),
          removeEnd: () => lifecycle.evidence.data('CTR_FIXTURE_PHASE watchdog remove-end\n'),
          watchdogExit: () =>
            lifecycle.evidence.data('CTR_FIXTURE_PHASE supervisor watchdog-exit\n'),
          rootAbsent: () => rmSync(root, { recursive: true }),
        };
        lifecycle.evidence.watchRoot(root);
        const boundedFailures: unknown[] = [];
        const shutdown = awaitSupervisorShutdown(
          child as unknown as ChildProcess,
          lifecycle,
          boundedFailures,
        );
        for (const key of Object.keys(deliver) as (keyof typeof deliver)[])
          if (key !== missing) deliver[key]();
        await vi.advanceTimersByTimeAsync(
          CONTROLLER_SHUTDOWN_MS + 2 * SHUTDOWN_BUDGETS.supervisorExitMs + SHUTDOWN_BUDGETS.stdioMs,
        );
        await shutdown;
        const closeError = new Error('bounded close failed');
        outcome.record(closeError);
        outcome.markCloseSettled([]);
        const lateError = new Error('late process error');
        child.emit('error', lateError);
        let settled = false;
        void outcome.whenSettled().then(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(1000);
        expect(settled).toBe(false);
        expect(outcome.snapshot().complete).toBe(false);
        expect(outcome.snapshot().process[missing]).toBe(false);
        expect(outcome.snapshot().failures).toContain(lateError);
        deliver[missing]();
        await vi.advanceTimersByTimeAsync(200);
        await outcome.whenSettled();
        expect(outcome.snapshot().complete).toBe(true);
        expect(outcome.snapshot().failures).toContain(closeError);
        if (missing === 'stderrEnd')
          expect(outcome.snapshot().failures).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                message: expect.stringContaining('stderr closed before end'),
              }),
            ]),
          );
      } finally {
        rmSync(root, { recursive: true, force: true });
        vi.useRealTimers();
      }
    },
  );

  it('allows normal shutdown after two seconds without signaling or timeout', async () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      const kill = vi.fn((_signal: NodeJS.Signals) => true);
      Object.assign(child, { exitCode: null, signalCode: null, kill });
      const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
      const failures: unknown[] = [];
      const shutdown = awaitSupervisorShutdown(
        child as unknown as ChildProcess,
        lifecycle,
        failures,
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect(kill).not.toHaveBeenCalled();
      expect(failures).toEqual([]);
      child.emit('exit', 0, null);
      child.stderr.emit('end');
      child.stderr.emit('close');
      child.emit('disconnect');
      await shutdown;
      expect(kill).not.toHaveBeenCalled();
      expect(failures).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports missing stream and IPC evidence after a normal exit', async () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      const kill = vi.fn((_signal: NodeJS.Signals) => true);
      Object.assign(child, { exitCode: null, signalCode: null, kill });
      const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
      const failures: unknown[] = [];
      const shutdown = awaitSupervisorShutdown(
        child as unknown as ChildProcess,
        lifecycle,
        failures,
      );
      child.emit('exit', 0, null);
      await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.stdioMs);
      await shutdown;
      expect(kill).not.toHaveBeenCalled();
      expect(failures).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining('exit=true, stderr=false, ipc=false'),
          }),
        ]),
      );
      expect(failures).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringContaining('exit timed out') }),
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('escalates only the owned child and reports missing exit, stderr and IPC evidence', async () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      const kill = vi.fn((_signal: NodeJS.Signals) => true);
      Object.assign(child, { exitCode: null, signalCode: null, kill });
      const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
      const failures: unknown[] = [];
      const shutdown = awaitSupervisorShutdown(
        child as unknown as ChildProcess,
        lifecycle,
        failures,
      );
      await vi.advanceTimersByTimeAsync(CONTROLLER_SHUTDOWN_MS - 1);
      expect(kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(kill.mock.calls).toEqual([['SIGTERM']]);
      await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGETS.supervisorExitMs);
      expect(kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
      await vi.advanceTimersByTimeAsync(
        SHUTDOWN_BUDGETS.supervisorExitMs + SHUTDOWN_BUDGETS.stdioMs,
      );
      await shutdown;
      expect(kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
      expect(failures).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringContaining('exit timed out') }),
          expect.objectContaining({
            message: expect.stringContaining('exit=false, stderr=false, ipc=false'),
          }),
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses actual lifecycle events after escalation', async () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      const kill = vi.fn(() => {
        child.emit('exit', null, 'SIGTERM');
        child.stderr.emit('end');
        child.stderr.emit('close');
        child.emit('disconnect');
        return true;
      });
      Object.assign(child, { exitCode: null, signalCode: null, kill });
      const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
      const failures: unknown[] = [];
      const shutdown = awaitSupervisorShutdown(
        child as unknown as ChildProcess,
        lifecycle,
        failures,
      );
      await vi.advanceTimersByTimeAsync(CONTROLLER_SHUTDOWN_MS);
      await shutdown;
      expect(kill).toHaveBeenCalledTimes(1);
      expect(failures).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringContaining('exit timed out') }),
          expect.objectContaining({ message: expect.stringContaining('SIGTERM') }),
        ]),
      );
      expect(failures).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringContaining('shutdown incomplete') }),
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles after exit, stderr end and close, and disconnect without aggregate close', async () => {
    const child = fakeChild();
    const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
    let settled = false;
    const completion = Promise.all([
      lifecycle.supervisorExited,
      lifecycle.stderrClosed,
      lifecycle.ipcDisconnected,
    ]).then(() => {
      settled = true;
    });
    child.emit('disconnect');
    child.stderr.emit('end');
    child.stderr.emit('close');
    await Promise.resolve();
    expect(settled).toBe(false);
    child.emit('exit', 0, null);
    await completion;
    expect(lifecycle.errors).toEqual([]);
  });

  it('retains premature stderr close and process errors while waiting for exit', async () => {
    const child = fakeChild();
    const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
    const processError = new Error('IPC failure');
    child.stderr.emit('close');
    child.emit('error', processError);
    child.emit('exit', null, 'SIGTERM');
    await Promise.all([lifecycle.stderrClosed, lifecycle.ipcDisconnected]);
    await expect(lifecycle.supervisorExited).resolves.toEqual({ code: null, signal: 'SIGTERM' });
    expect(lifecycle.errors).toContain(processError);
    expect(lifecycle.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('stderr closed before end') }),
      ]),
    );
  });

  it('settles stderr errors and retains the actual error', async () => {
    const child = fakeChild();
    const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
    const error = new Error('stderr read failure');
    child.stderr.emit('error', error);
    child.emit('exit', 0, null);
    child.emit('disconnect');
    await Promise.all([
      lifecycle.stderrClosed,
      lifecycle.ipcDisconnected,
      lifecycle.supervisorExited,
    ]);
    expect(lifecycle.errors).toContain(error);
  });

  it('settles an IPC disconnect failure while still requiring exit and stderr closure', async () => {
    const child = fakeChild();
    const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
    lifecycle.ipcFailed();
    child.emit('exit', 0, null);
    child.stderr.emit('end');
    child.stderr.emit('close');
    await Promise.all([
      lifecycle.stderrClosed,
      lifecycle.ipcDisconnected,
      lifecycle.supervisorExited,
    ]);
  });

  it('settles a spawn failure without waiting for events that cannot occur', async () => {
    const child = fakeChild();
    child.pid = undefined;
    const lifecycle = observeSupervisorLifecycle(child as unknown as ChildProcess);
    const error = new Error('spawn failure');
    child.emit('error', error);
    await Promise.all([
      lifecycle.stderrClosed,
      lifecycle.ipcDisconnected,
      lifecycle.supervisorExited,
    ]);
    expect(lifecycle.errors).toContain(error);
  });
});

const fixtureTestsEnabled = Boolean(
  process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS'],
);

describe.skipIf(!fixtureTestsEnabled)('disposable migration isolation', () => {
  it('settles close after a query and complete owned cleanup', async () => {
    const cluster = await startDisposablePostgres();
    const root = dirname(String(cluster.worker.options.host));
    const limits = await cluster.worker.query<{ locks: number }>(
      "SELECT current_setting('max_locks_per_transaction')::integer AS locks",
    );
    const closing = cluster.close();
    expect(cluster.close()).toBe(closing);
    await closing;
    expect(cluster.close()).toBe(closing);
    await expect(cluster.supervisorExited).resolves.toEqual({ code: 0, signal: null });
    expect(existsSync(root)).toBe(false);
    expect(limits.rows[0]?.locks).toBeGreaterThanOrEqual(256);
    const phases = cluster.cleanupPhases().map(({ phase }) => phase);
    expect(phases).toEqual(
      expect.arrayContaining([
        'watchdog server-exit',
        'watchdog remove-end',
        'supervisor watchdog-exit',
        'supervisor shutdown-end',
      ]),
    );
  });

  it.each([
    ['public schema', 'CREATE TABLE public.escaped (id integer)'],
    ['another schema', 'CREATE SCHEMA escaped'],
    ['roles', 'CREATE ROLE escaped'],
    ['role comments', "COMMENT ON ROLE ctr IS 'fixture comment'"],
    [
      'event triggers',
      'CREATE EVENT TRIGGER escaped ON ddl_command_start EXECUTE FUNCTION public.missing()',
    ],
    ['publications', 'CREATE PUBLICATION escaped'],
    ['database settings', 'ALTER DATABASE postgres SET statement_timeout = 100'],
    ['dynamic SQL', "DO $$ BEGIN EXECUTE 'CREATE TABLE public.escaped (id integer)'; END $$"],
  ])('refuses %s outside the fixture', async (_name, sql) => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-isolation-migration-'));
    writeFileSync(join(directory, '0001_escape.sql'), sql);
    writeFileSync(join(directory, '0001_escape.down.sql'), 'SELECT 1');
    try {
      await withMigrationFixture(directory, async (fixture) => {
        await expect(fixture.up()).rejects.toMatchObject({ cause: { code: '42501' } });
        expect(
          (await fixture.admin.query("SELECT to_regclass('public.escaped') AS object")).rows[0]
            ?.object,
        ).toBeNull();
        expect(
          (await fixture.admin.query("SELECT 1 FROM pg_namespace WHERE nspname = 'escaped'"))
            .rowCount,
        ).toBe(0);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['role setting', "ALTER ROLE CURRENT_USER SET application_name = 'escape'"],
    ['role password', "ALTER ROLE CURRENT_USER PASSWORD 'fixture_only_password'"],
    ['default privileges', 'ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO PUBLIC'],
  ])('rejects changed %s and disposes its cluster', async (_name, sql) => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-isolation-state-'));
    writeFileSync(join(directory, '0001_state.sql'), sql);
    writeFileSync(join(directory, '0001_state.down.sql'), 'SELECT 1');
    try {
      await withMigrationFixture(directory, async (fixture) => {
        await expect(fixture.up()).rejects.toThrow('disposable migration role state changed');
        await expect(fixture.catalog()).rejects.toThrow('isolation preflight');
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses reachable privileged security definer routines before running SQL', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-isolation-definer-'));
    writeFileSync(join(directory, '0001_escape.sql'), 'SELECT public.escape()');
    try {
      await withMigrationFixture(directory, async (fixture) => {
        await fixture.admin.query(
          'CREATE FUNCTION public.escape() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ CREATE TABLE public.escaped (id integer) $$',
        );
        await expect(fixture.up()).rejects.toThrow('isolation preflight');
        expect(
          (await fixture.admin.query("SELECT to_regclass('public.escaped') AS object")).rows[0]
            ?.object,
        ).toBeNull();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses unexpected privileges on another schema before running SQL', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-isolation-grant-'));
    writeFileSync(join(directory, '0001_escape.sql'), 'CREATE TABLE outside.escaped (id integer)');
    try {
      await withMigrationFixture(directory, async (fixture) => {
        await fixture.admin.query('CREATE SCHEMA outside; GRANT CREATE ON SCHEMA outside TO ctr');
        await expect(fixture.up()).rejects.toThrow('isolation preflight');
        expect(
          (await fixture.admin.query("SELECT to_regclass('outside.escaped') AS object")).rows[0]
            ?.object,
        ).toBeNull();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects outside DDL in an inverse and preserves the applied catalog', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-isolation-down-'));
    writeFileSync(join(directory, '0001_item.sql'), 'CREATE TABLE item (id integer)');
    writeFileSync(
      join(directory, '0001_item.down.sql'),
      'CREATE TABLE public.escaped (id integer)',
    );
    try {
      await withMigrationFixture(directory, async (fixture) => {
        await fixture.up();
        const before = await fixture.catalog();
        await expect(fixture.down()).rejects.toThrow();
        expect(await fixture.catalog()).toEqual(before);
        expect(
          (await fixture.admin.query("SELECT to_regclass('public.escaped') AS object")).rows[0]
            ?.object,
        ).toBeNull();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps concurrent owned clusters independent', async () => {
    const [first, second] = await Promise.all([
      startDisposablePostgres(),
      startDisposablePostgres(),
    ]);
    try {
      expect(first.admin.options.host).not.toBe(second.admin.options.host);
      const connection = await first.worker.connect();
      try {
        await connection.query('RESET ROLE');
        const identity = await connection.query('SELECT session_user, current_user');
        expect(identity.rows).toEqual([{ session_user: 'ctr', current_user: 'ctr' }]);
      } finally {
        connection.release();
      }
      await first.worker.query(`CREATE TABLE "${first.schema}".only_first (id integer)`);
      const result = await second.worker.query('SELECT to_regclass($1) AS object', [
        `${first.schema}.only_first`,
      ]);
      expect(result.rows[0]?.object).toBeNull();
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });

  it.each(['admin', 'worker', 'operations'] as const)(
    'allows a checked-out %s client to finish before shutdown',
    async (name) => {
      const cluster = await startDisposablePostgres();
      const client = await cluster[name].connect();
      let ended = false;
      client.once('end', () => {
        ended = true;
      });
      const first = cluster.close();
      expect(cluster.close()).toBe(first);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await client.query('SELECT 1 AS n')).rows[0]?.n).toBe(1);
      client.release();
      await first;
      expect(ended).toBe(true);
      expect(cluster.close()).toBe(first);
    },
  );

  it('stops its cluster even when a fixture client fails to release a connection', async () => {
    const cluster = await startDisposablePostgres();
    const root = dirname(String(cluster.worker.options.host));
    const connection = await cluster.worker.connect();
    try {
      await expect(cluster.close()).rejects.toThrow('fixture connections were not released');
      expect(existsSync(root)).toBe(false);
    } finally {
      connection.release(true);
    }
  });

  it('fails closed when the configured PostgreSQL server binaries are absent', async () => {
    const previous = process.env['CTR_TEST_PG_BINDIR'];
    process.env['CTR_TEST_PG_BINDIR'] = join(tmpdir(), 'ctr-nonexistent-postgresql-binaries');
    try {
      await expect(startDisposablePostgres()).rejects.toThrow();
    } finally {
      if (previous === undefined) delete process.env['CTR_TEST_PG_BINDIR'];
      else process.env['CTR_TEST_PG_BINDIR'] = previous;
    }
  });

  it('supervises teardown after the fixture client is killed', async () => {
    const module = fileURLToPath(new URL('./support/disposable-postgres.ts', import.meta.url));
    const script = `import { startDisposablePostgres } from ${JSON.stringify(module)};
      const cluster = await startDisposablePostgres();
      await cluster.worker.query("ALTER ROLE CURRENT_USER SET application_name = 'killed_client'");
      console.log(cluster.worker.options.host);
      setInterval(() => {}, 1000);`;
    const client = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script],
      {
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const lines = createInterface({ input: client.stdout });
    let root: string | undefined;
    try {
      const socket = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('fixture child startup timed out')),
          10000,
        );
        lines.once('line', (line) => {
          clearTimeout(timeout);
          resolve(line);
        });
        client.once('exit', () => {
          clearTimeout(timeout);
          reject(new Error('fixture child exited early'));
        });
      });
      root = dirname(socket);
      expect(root.startsWith(join(tmpdir(), 'ctrpg-'))).toBe(true);
      client.kill('SIGKILL');
      await new Promise<void>((resolve) => client.once('exit', () => resolve()));
      const deadline = Date.now() + 10000;
      while (existsSync(root) && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50));
      expect(existsSync(root)).toBe(false);
    } finally {
      lines.close();
      if (client.exitCode === null && client.signalCode === null) client.kill('SIGKILL');
    }
  });
});
