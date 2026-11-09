import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';

const connectionString = process.env['DATABASE_URL'];
if (process.env['DB_TESTS_REQUIRED'] && !connectionString) {
  throw new Error('DB_TESTS_REQUIRED requires DATABASE_URL');
}

describe.skipIf(!connectionString)('disposable migration fixture', () => {
  it('round trips the catalog and refuses data, pending migrations and checksum drift', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    const write = (name: string, sql: string) => writeFileSync(join(directory, name), sql);
    write('0001_item.sql', 'CREATE TABLE item (id integer PRIMARY KEY);');
    write('0001_item.down.sql', 'DROP TABLE item;');
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        await Promise.all([fixture.up(), fixture.up()]);
        const original = await fixture.catalog();
        await pool.query(`INSERT INTO "${fixture.schema}".item VALUES (1)`);
        await expect(fixture.down()).rejects.toThrow('contains data');
        await pool.query(`DELETE FROM "${fixture.schema}".item`);
        write('0002_other.sql', 'CREATE TABLE other (id integer);');
        write('0002_other.down.sql', 'DROP TABLE other;');
        await expect(fixture.down()).rejects.toThrow('pending migrations or drift');
        await fixture.up();
        write('0001_item.sql', 'CREATE TABLE item (id bigint PRIMARY KEY);');
        await expect(fixture.down()).rejects.toThrow('pending migrations or drift');
        write('0001_item.sql', 'CREATE TABLE item (id integer PRIMARY KEY);');
        rmSync(join(directory, '0002_other.down.sql'));
        await expect(fixture.down()).rejects.toThrow(/0002_other\.down\.sql/);
        const history = await pool.query(
          `SELECT version FROM "${fixture.schema}".schema_migrations ORDER BY version`,
        );
        expect(history.rows.map((row: { version: string }) => row.version)).toEqual([
          '0001',
          '0002',
        ]);
        write('0002_other.down.sql', 'DROP TABLE other;');
        await fixture.down();
        await fixture.up();
        expect(await fixture.catalog()).not.toEqual(original);
        await fixture.down();
        rmSync(join(directory, '0002_other.sql'));
        rmSync(join(directory, '0002_other.down.sql'));
        await fixture.up();
        expect(await fixture.catalog()).toEqual(original);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('rolls back all down statements atomically when one fails', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    writeFileSync(join(directory, '0001_a.sql'), 'CREATE TABLE a (id integer);');
    writeFileSync(join(directory, '0001_a.down.sql'), 'SELECT missing_function();');
    writeFileSync(join(directory, '0002_b.sql'), 'CREATE TABLE b (id integer);');
    writeFileSync(join(directory, '0002_b.down.sql'), 'DROP TABLE b;');
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        await fixture.up();
        const before = await fixture.catalog();
        await expect(fixture.down()).rejects.toThrow();
        expect(await fixture.catalog()).toEqual(before);
        await expect(fixture.up()).resolves.toBeUndefined();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });
  it('restores the shared pool search path after successful and failed forward migrations', async () => {
    const pool = new Pool({ connectionString, max: 1 });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    const file = join(directory, '0001_a.sql');
    writeFileSync(file, 'CREATE TABLE a (id integer);');
    try {
      const before = (await pool.query('SHOW search_path')).rows[0];
      await withMigrationFixture(pool, directory, async (fixture) => {
        await fixture.up();
        expect((await pool.query('SHOW search_path')).rows[0]).toEqual(before);
        writeFileSync(join(directory, '0002_bad.sql'), 'SELECT missing_function();');
        await expect(fixture.up()).rejects.toThrow();
        expect((await pool.query('SHOW search_path')).rows[0]).toEqual(before);
        const resolved = await pool.query('SELECT current_schema() AS schema');
        expect(resolved.rows[0]?.schema).not.toBe(fixture.schema);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('detects changes to individual catalog object kinds and an imperfect inverse', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    const write = (name: string, sql: string) => writeFileSync(join(directory, name), sql);
    write(
      '0001_objects.sql',
      `CREATE TABLE item (id integer PRIMARY KEY, value integer DEFAULT 1 CHECK (value > 0));
      CREATE INDEX item_value_idx ON item(value);
      CREATE FUNCTION touch_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER item_touch BEFORE INSERT ON item FOR EACH ROW EXECUTE FUNCTION touch_item();
      CREATE VIEW item_view AS SELECT id FROM item; CREATE SEQUENCE item_seq;`,
    );
    write(
      '0001_objects.down.sql',
      'DROP VIEW item_view; DROP SEQUENCE item_seq; DROP TABLE item; DROP FUNCTION touch_item();',
    );
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        await fixture.up();
        const baseline = await fixture.catalog();
        const changes = [
          [
            'ALTER TABLE item ALTER COLUMN value SET DEFAULT 2',
            'ALTER TABLE item ALTER COLUMN value SET DEFAULT 1',
          ],
          [
            'ALTER TABLE item DROP CONSTRAINT item_value_check',
            'ALTER TABLE item ADD CONSTRAINT item_value_check CHECK (value > 0)',
          ],
          ['DROP INDEX item_value_idx', 'CREATE INDEX item_value_idx ON item(value)'],
          [
            'CREATE OR REPLACE FUNCTION touch_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$',
            'CREATE OR REPLACE FUNCTION touch_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$',
          ],
          [
            'DROP TRIGGER item_touch ON item',
            'CREATE TRIGGER item_touch BEFORE INSERT ON item FOR EACH ROW EXECUTE FUNCTION touch_item()',
          ],
          ['DROP VIEW item_view', 'CREATE VIEW item_view AS SELECT id FROM item'],
          ['DROP SEQUENCE item_seq', 'CREATE SEQUENCE item_seq'],
        ];
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
          for (const [change, restore] of changes) {
            await client.query(change!);
            expect(await fixture.catalog()).not.toEqual(baseline);
            await client.query(restore!);
            expect(await fixture.catalog()).toEqual(baseline);
          }
        } finally {
          await client.query('RESET search_path');
          client.release();
        }
        await fixture.down();
        await fixture.up();
        expect(await fixture.catalog()).toEqual(baseline);
        write(
          '0001_objects.down.sql',
          'DROP VIEW item_view; DROP SEQUENCE item_seq; DROP TABLE item;',
        );
        await fixture.down();
        await expect(fixture.up()).rejects.toThrow();
        expect(await fixture.catalog()).not.toEqual(baseline);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('serializes down and catalog with the forward runner lock', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    writeFileSync(join(directory, '0001_a.sql'), 'CREATE TABLE a (id integer);');
    writeFileSync(join(directory, '0001_a.down.sql'), 'DROP TABLE a;');
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        await fixture.up();
        const blocker = await pool.connect();
        await blocker.query('SELECT pg_advisory_lock($1::bigint)', [8_675_309]);
        let finished = false;
        const work = fixture.down().then(() => {
          finished = true;
        });
        const snapshot = fixture.catalog();
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(finished).toBe(false);
        await blocker.query('SELECT pg_advisory_unlock($1::bigint)', [8_675_309]);
        blocker.release();
        await Promise.all([work, snapshot]);
        await fixture.up();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });
});
