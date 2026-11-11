import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('fixture review regressions', () => {
  it('rolls back the inverse when a history deletion is suppressed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-history-delete-'));
    try {
      writeFileSync(join(dir, '0001_item.sql'), 'CREATE TABLE item(id integer)');
      writeFileSync(join(dir, '0001_item.down.sql'), 'DROP TABLE item');
      await withMigrationFixture(dir, async (fixture) => {
        await fixture.up();
        await fixture.worker.query(
          `CREATE FUNCTION "${fixture.schema}".suppress_history_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`,
        );
        await fixture.worker.query(
          `CREATE TRIGGER suppress_history_delete BEFORE DELETE ON "${fixture.schema}".schema_migrations FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".suppress_history_delete()`,
        );
        await expect(fixture.down()).rejects.toThrow('fixture history bookkeeping failed');
        const item = await fixture.admin.query('SELECT to_regclass($1) AS item', [
          `${fixture.schema}.item`,
        ]);
        expect(item.rows[0]?.item).not.toBeNull();
        const history = await fixture.admin.query(
          `SELECT version FROM "${fixture.schema}".schema_migrations`,
        );
        expect(history.rows.map((row: { version: string }) => row.version)).toEqual(['0001']);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('refuses explicit transaction escape in both directions before any DDL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-atomic-'));
    const up = join(dir, '0001_item.sql');
    const down = join(dir, '0001_item.down.sql');
    try {
      writeFileSync(up, 'CREATE TABLE item(id int); COMMIT; SELECT 1/0');
      writeFileSync(down, 'DROP TABLE item');
      await withMigrationFixture(dir, async (fixture) => {
        await expect(fixture.up()).rejects.toThrow('EXECUTE of transaction commands');
        expect(
          (await fixture.admin.query('SELECT to_regclass($1) AS t', [`${fixture.schema}.item`]))
            .rows[0]?.t,
        ).toBeNull();
        writeFileSync(up, 'CREATE TABLE item(id int)');
        await fixture.up();
        const before = await fixture.catalog();
        writeFileSync(down, 'DROP TABLE item; COMMIT; SELECT 1/0');
        await expect(fixture.down()).rejects.toThrow('EXECUTE of transaction commands');
        expect(await fixture.catalog()).toEqual(before);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['up', 'down'] as const)(
    'detects global large objects produced by %s SQL',
    async (direction) => {
      const dir = mkdtempSync(join(tmpdir(), 'ctr-large-object-'));
      try {
        writeFileSync(
          join(dir, '0001_item.sql'),
          direction === 'up' ? 'SELECT lo_create(0)' : 'CREATE TABLE item(id int)',
        );
        writeFileSync(
          join(dir, '0001_item.down.sql'),
          direction === 'down' ? 'SELECT lo_create(0)' : 'SELECT 1',
        );
        await withMigrationFixture(dir, async (fixture) => {
          if (direction === 'up')
            await expect(fixture.up()).rejects.toThrow('unsupported large objects');
          else {
            await fixture.up();
            const before = await fixture.catalog();
            await expect(fixture.down()).rejects.toThrow('unsupported large objects');
            expect(await fixture.catalog()).toEqual(before);
          }
          expect(
            Number(
              (await fixture.admin.query('SELECT count(*) AS n FROM pg_largeobject_metadata'))
                .rows[0]?.n,
            ),
          ).toBe(0);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('refuses catalog and down while a fixture-owned large object exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-large-object-existing-'));
    try {
      writeFileSync(join(dir, '0001_item.sql'), 'CREATE TABLE item(id int)');
      writeFileSync(join(dir, '0001_item.down.sql'), 'DROP TABLE item');
      await withMigrationFixture(dir, async (fixture) => {
        await fixture.up();
        const before = await fixture.catalog();
        await fixture.admin.query(
          'CREATE TEMP VIEW pg_largeobject_metadata AS SELECT * FROM pg_catalog.pg_largeobject_metadata WHERE false',
        );
        const object = await fixture.worker.query<{ oid: number }>('SELECT lo_create(0) AS oid');
        await expect(fixture.catalog()).rejects.toThrow('isolation preflight');
        await expect(fixture.down()).rejects.toThrow('isolation preflight');
        await fixture.worker.query('SELECT lo_unlink($1)', [object.rows[0]?.oid]);
        expect(await fixture.catalog()).toEqual(before);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clears temp relation and session GUC contamination before catalog capture', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-session-'));
    try {
      writeFileSync(
        join(dir, '0001_item.sql'),
        "CREATE TABLE item(t timestamptz DEFAULT '2020-01-01 00:00:00+00'); CREATE POLICY p ON item USING (true); CREATE TEMP VIEW pg_policy AS SELECT * FROM pg_catalog.pg_policy WHERE false; SET TIME ZONE 'Asia/Tokyo'; SET statement_timeout='500ms'",
      );
      writeFileSync(join(dir, '0001_item.down.sql'), 'DROP TABLE item');
      await withMigrationFixture(dir, async (fixture) => {
        await fixture.up();
        const before = await fixture.catalog();
        const client = await fixture.worker.connect();
        await client.query(
          "CREATE TEMP VIEW pg_policy AS SELECT * FROM pg_catalog.pg_policy WHERE false; SET TIME ZONE 'Asia/Tokyo'; SET statement_timeout='1ms'",
        );
        client.release();
        expect(await fixture.catalog()).toEqual(before);
        expect(before).toContain('item.p');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'bounds retained table-lock cleanup (callback failure: %s)',
    async (fails) => {
      const dir = mkdtempSync(join(tmpdir(), 'ctr-held-lock-'));
      let held: PoolClient | undefined;
      let root = '';
      try {
        writeFileSync(join(dir, '0001_item.sql'), 'CREATE TABLE item(id int)');
        const error: unknown = await withMigrationFixture(dir, async (fixture) => {
          root = dirname(String(fixture.worker.options.host));
          await fixture.up();
          held = await fixture.worker.connect();
          await held.query('BEGIN');
          await held.query(`LOCK TABLE "${fixture.schema}".item IN ACCESS SHARE MODE`);
          if (fails) throw new Error('callback failure');
        }).catch((failure: unknown) => failure);
        expect(root.startsWith(join(tmpdir(), 'ctrpg-'))).toBe(true);
        expect(error).toBeInstanceOf(AggregateError);
        const failures = (error as AggregateError).errors.map((failure: unknown) =>
          String(failure),
        );
        expect(failures.some((message: string) => message.includes('lock timeout'))).toBe(true);
        expect(
          failures.some((message: string) => message.includes('connections were not released')),
        ).toBe(true);
        if (fails)
          expect(failures.some((message: string) => message.includes('callback failure'))).toBe(
            true,
          );
        expect(existsSync(root)).toBe(false);
      } finally {
        held?.release(true);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    15000,
  );

  it('cleans its exact cluster when the supervisor is killed', async () => {
    const cluster = await startDisposablePostgres();
    const root = dirname(String(cluster.worker.options.host));
    await cluster.worker.query('SELECT 1');
    process.kill(cluster.supervisorPid, 'SIGKILL');
    const deadline = Date.now() + 10000;
    while (existsSync(root) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    expect(existsSync(root)).toBe(false);
    const proc = `/proc/${cluster.serverPid}/stat`;
    expect(!existsSync(proc) || /^\d+ \(.*\) Z /.test(readFileSync(proc, 'utf8'))).toBe(true);
    await expect(cluster.supervisorExited).resolves.toEqual({ code: null, signal: 'SIGKILL' });
    await expect(cluster.close()).rejects.toThrow('supervisor exited early');
  });

  it('stops its postmaster and cleans its exact cluster when the watchdog is killed', async () => {
    const cluster = await startDisposablePostgres();
    const root = dirname(String(cluster.worker.options.host));
    await cluster.worker.query('SELECT 1');
    process.kill(cluster.watchdogPid, 'SIGKILL');
    const deadline = Date.now() + 10000;
    while (existsSync(root) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    expect(existsSync(root)).toBe(false);
    const proc = `/proc/${cluster.serverPid}/stat`;
    expect(!existsSync(proc) || /^\d+ \(.*\) Z /.test(readFileSync(proc, 'utf8'))).toBe(true);
    await expect(cluster.supervisorExited).resolves.toEqual({ code: 1, signal: null });
    await expect(cluster.close()).rejects.toThrow('supervisor exited early');
  });

  it.each([
    ['session authorization', 'SET SESSION AUTHORIZATION ctr_admin'],
    ['set_config authorization', "SELECT set_config('session_authorization', 'ctr_admin', false)"],
    ['set role', 'SET ROLE ctr_admin'],
    [
      'reset authorization',
      'RESET ROLE; RESET SESSION AUTHORIZATION; CREATE TABLE public.escaped(id int)',
    ],
  ])('refuses %s in up and down', async (_label, sql) => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-role-escape-'));
    const up = join(dir, '0001_item.sql');
    const down = join(dir, '0001_item.down.sql');
    try {
      writeFileSync(up, sql);
      writeFileSync(down, 'DROP TABLE item');
      await withMigrationFixture(dir, async (fixture) => {
        await expect(fixture.up()).rejects.toMatchObject({ cause: { code: '42501' } });
        writeFileSync(up, 'CREATE TABLE item(id int)');
        await fixture.up();
        const before = await fixture.catalog();
        writeFileSync(down, sql);
        await expect(fixture.down()).rejects.toMatchObject({ code: '42501' });
        expect(await fixture.catalog()).toEqual(before);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
