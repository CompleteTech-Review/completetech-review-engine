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
        await expect(fixture.down()).rejects.toThrow();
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
});
