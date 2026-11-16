import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const fixtureTestsEnabled = Boolean(
  process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS'],
);

describe.skipIf(!fixtureTestsEnabled)('disposable migration isolation', () => {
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
