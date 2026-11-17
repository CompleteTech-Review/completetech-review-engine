import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('fixture catalog and session boundary', () => {
  it('distinguishes self-referencing foreign key triggers across fresh captures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-catalog-self-fk-'));
    try {
      writeFileSync(
        join(dir, '0001_item.sql'),
        'CREATE TABLE item(id integer PRIMARY KEY, parent_id integer, CONSTRAINT item_parent_fk FOREIGN KEY (parent_id) REFERENCES item(id))',
      );
      const capture = () =>
        withMigrationFixture(dir, async (fixture) => {
          await fixture.up();
          const first = await fixture.catalog();
          expect(await fixture.catalog()).toEqual(first);
          return first;
        });
      const first = await capture();
      expect(await capture()).toEqual(first);
      const records = JSON.parse(first) as { kind: string; name: string; definition: string }[];
      const keys = records.map(({ kind, name }) => JSON.stringify([kind, name]));
      expect(new Set(keys).size).toBe(keys.length);
      const triggers = records.filter(({ kind }) => kind === 'internal_trigger');
      const updates = triggers.filter(({ name }) => {
        const identity = JSON.parse(name) as [string, string, number, string];
        return identity[0] === 'item' && identity[1] === 'item_parent_fk' && identity[2] === 17;
      });
      expect(updates).toHaveLength(2);
      expect(
        updates.map(({ name }) => (JSON.parse(name) as [string, string, number, string])[3]).sort(),
      ).toEqual(['"RI_FKey_check_upd"()', '"RI_FKey_noaction_upd"()']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('detects comment drift despite the reported function overload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-catalog-overload-'));
    try {
      writeFileSync(join(dir, '0001_item.sql'), 'CREATE TABLE item(id integer)');
      await withMigrationFixture(dir, async (fixture) => {
        await fixture.up();
        await fixture.worker.query(
          `CREATE FUNCTION "${fixture.schema}".obj_description(oid, text) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$`,
        );
        const before = await fixture.catalog();
        await fixture.worker.query(`COMMENT ON TABLE "${fixture.schema}".item IS 'changed'`);
        expect(await fixture.catalog()).not.toEqual(before);
        await fixture.worker.query(`COMMENT ON TABLE "${fixture.schema}".item IS NULL`);
        expect(await fixture.catalog()).toEqual(before);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('rejects the reported ambiguous name despite the overload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-catalog-name-'));
    try {
      writeFileSync(join(dir, '0001_item.sql'), 'CREATE TABLE item(id integer)');
      await withMigrationFixture(dir, async (fixture) => {
        await fixture.up();
        const before = await fixture.catalog();
        await fixture.worker.query(
          `CREATE FUNCTION "${fixture.schema}".strpos(name, text) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$`,
        );
        await fixture.worker.query(`CREATE TABLE "${fixture.schema}"."a.b" (id integer)`);
        await expect(fixture.catalog()).rejects.toThrow('ambiguous relation name');
        await fixture.worker.query(`DROP TABLE "${fixture.schema}"."a.b"`);
        await fixture.worker.query(`DROP FUNCTION "${fixture.schema}".strpos(name, text)`);
        expect(await fixture.catalog()).toEqual(before);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('uses the builtin operator for inverse history bookkeeping', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-catalog-operator-'));
    try {
      writeFileSync(
        join(dir, '0001_item.sql'),
        'CREATE TABLE item(id integer); SET search_path FROM CURRENT',
      );
      writeFileSync(join(dir, '0001_item.down.sql'), 'DROP TABLE item');
      await withMigrationFixture(dir, async (fixture) => {
        await fixture.worker.query(
          `CREATE FUNCTION "${fixture.schema}".eq_text(text, text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$`,
        );
        await fixture.worker.query(
          `CREATE OPERATOR "${fixture.schema}".= (FUNCTION = "${fixture.schema}".eq_text, LEFTARG = text, RIGHTARG = text)`,
        );
        await fixture.up();
        expect(
          (await fixture.admin.query(`SELECT version FROM "${fixture.schema}".schema_migrations`))
            .rows,
        ).toHaveLength(1);
        await fixture.down();
        const history = await fixture.admin.query(
          `SELECT version FROM "${fixture.schema}".schema_migrations`,
        );
        expect(history.rows).toHaveLength(0);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('ignores caller PGOPTIONS for timestamp and interval capture', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-catalog-env-'));
    const prior = process.env['PGOPTIONS'];
    try {
      writeFileSync(
        join(dir, '0001_item.sql'),
        "CREATE TABLE item(t timestamptz DEFAULT '2020-01-01 00:00:00+00', i interval DEFAULT '1 day 02:00:00')",
      );
      delete process.env['PGOPTIONS'];
      const capture = () =>
        withMigrationFixture(dir, async (fixture) => {
          await fixture.up();
          return fixture.catalog();
        });
      const clean = await capture();
      process.env['PGOPTIONS'] = '-c TimeZone=Asia/Tokyo -c IntervalStyle=sql_standard';
      expect(await capture()).toEqual(clean);
    } finally {
      if (prior === undefined) delete process.env['PGOPTIONS'];
      else process.env['PGOPTIONS'] = prior;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!enabled)('server-enforced migration atomicity', () => {
  const reported = 'SELECT 1 AS é$$; COMMIT; SELECT 1/0; SELECT 1 AS é$$;';
  it('rolls back ordinary errors after DDL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-server-error-'));
    try {
      writeFileSync(join(dir, '0001_item.sql'), 'CREATE TABLE item(id int); SELECT 1/0');
      await withMigrationFixture(dir, async (fixture) => {
        await expect(fixture.up()).rejects.toThrow('division by zero');
        expect(
          (await fixture.admin.query('SELECT to_regclass($1) AS item', [`${fixture.schema}.item`]))
            .rows[0]?.item,
        ).toBeNull();
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it.each(['up', 'down'] as const)(
    'rolls back the reported transaction case in %s',
    async (direction) => {
      const dir = mkdtempSync(join(tmpdir(), 'ctr-server-atomic-'));
      try {
        writeFileSync(
          join(dir, '0001_item.sql'),
          direction === 'up'
            ? `CREATE TABLE item(id int); ${reported}`
            : 'CREATE TABLE item(id int)',
        );
        writeFileSync(
          join(dir, '0001_item.down.sql'),
          direction === 'down' ? `DROP TABLE item; ${reported}` : 'DROP TABLE item',
        );
        await withMigrationFixture(dir, async (fixture) => {
          if (direction === 'up') {
            await expect(fixture.up()).rejects.toThrow('EXECUTE of transaction commands');
            expect(
              (
                await fixture.admin.query('SELECT to_regclass($1) AS item', [
                  `${fixture.schema}.item`,
                ])
              ).rows[0]?.item,
            ).toBeNull();
          } else {
            await fixture.up();
            const before = await fixture.catalog();
            await expect(fixture.down()).rejects.toThrow('EXECUTE of transaction commands');
            expect(await fixture.catalog()).toEqual(before);
            expect(
              (
                await fixture.admin.query(
                  `SELECT version FROM "${fixture.schema}".schema_migrations`,
                )
              ).rows,
            ).toHaveLength(1);
          }
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it('rolls back the previously reported escaped-string case', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-server-string-'));
    try {
      writeFileSync(
        join(dir, '0001_item.sql'),
        "CREATE DOMAIN ée AS text; CREATE TABLE item(id int); SELECT ée'\\'; COMMIT; SELECT 1/0; --'",
      );
      await withMigrationFixture(dir, async (fixture) => {
        await expect(fixture.up()).rejects.toThrow('EXECUTE of transaction commands');
        expect(
          (await fixture.admin.query('SELECT to_regclass($1) AS item', [`${fixture.schema}.item`]))
            .rows[0]?.item,
        ).toBeNull();
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('rolls back the reported escaped-string case in an inverse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-server-string-down-'));
    try {
      writeFileSync(join(dir, '0001_item.sql'), 'CREATE TABLE item(id int)');
      writeFileSync(
        join(dir, '0001_item.down.sql'),
        "CREATE DOMAIN ée AS text; DROP TABLE item; SELECT ée'\\'; COMMIT; SELECT 1/0; --'",
      );
      await withMigrationFixture(dir, async (fixture) => {
        await fixture.up();
        const before = await fixture.catalog();
        await expect(fixture.down()).rejects.toThrow('EXECUTE of transaction commands');
        expect(await fixture.catalog()).toEqual(before);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('isolates the previously reported client-encoding case between files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-server-encoding-'));
    try {
      writeFileSync(join(dir, '0001_enc.sql'), "SET client_encoding = 'SJIS'");
      writeFileSync(
        join(dir, '0002_item.sql'),
        "CREATE TABLE item(id int); SELECT E'ā\\'; COMMIT; SELECT 1/0; --'",
      );
      await withMigrationFixture(dir, async (fixture) => {
        await expect(fixture.up()).resolves.toBeUndefined();
        const history = await fixture.admin.query(
          `SELECT version FROM "${fixture.schema}".schema_migrations ORDER BY version`,
        );
        expect(history.rows.map((row: { version: string }) => row.version)).toEqual([
          '0001',
          '0002',
        ]);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('pins encoding between consecutive inverse files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-server-encoding-down-'));
    try {
      writeFileSync(
        join(dir, '0001_item.sql'),
        "CREATE TABLE item(id int); COMMENT ON TABLE item IS 'ā'",
      );
      writeFileSync(
        join(dir, '0001_item.down.sql'),
        "DO $$ BEGIN IF obj_description('item'::regclass, 'pg_class') IS DISTINCT FROM 'ā' THEN RAISE EXCEPTION 'inverse encoding mismatch'; END IF; END $$; DROP TABLE item",
      );
      writeFileSync(join(dir, '0002_other.sql'), 'CREATE TABLE other(id int)');
      writeFileSync(
        join(dir, '0002_other.down.sql'),
        "DROP TABLE other; SET client_encoding TO 'SJIS'",
      );
      await withMigrationFixture(dir, async (fixture) => {
        const empty = await fixture.catalog();
        await fixture.up();
        await expect(fixture.down()).resolves.toBeUndefined();
        expect(await fixture.catalog()).toEqual(empty);
        const history = await fixture.admin.query(
          `SELECT version FROM "${fixture.schema}".schema_migrations`,
        );
        expect(history.rows).toHaveLength(0);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
