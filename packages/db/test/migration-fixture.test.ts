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
        const pool = fixture.pool;
        await Promise.all([fixture.up(), fixture.up()]);
        const original = await fixture.catalog();
        await pool.query(`INSERT INTO "${fixture.schema}".item VALUES (1)`);
        await expect(fixture.down(1)).rejects.toThrow('contains data');
        await pool.query(`DELETE FROM "${fixture.schema}".item`);
        write('0002_other.sql', 'CREATE TABLE other (id integer);');
        write('0002_other.down.sql', 'DROP TABLE other;');
        await expect(fixture.down(1)).rejects.toThrow('pending migrations or drift');
        await fixture.up();
        write('0001_item.sql', 'CREATE TABLE item (id bigint PRIMARY KEY);');
        await expect(fixture.down(1)).rejects.toThrow('pending migrations or drift');
        write('0001_item.sql', 'CREATE TABLE item (id integer PRIMARY KEY);');
        rmSync(join(directory, '0002_other.down.sql'));
        await expect(fixture.down(1)).rejects.toThrow(/0002_other\.down\.sql/);
        const history = await pool.query(
          `SELECT version FROM "${fixture.schema}".schema_migrations ORDER BY version`,
        );
        expect(history.rows.map((row: { version: string }) => row.version)).toEqual([
          '0001',
          '0002',
        ]);
        write('0002_other.down.sql', 'DROP TABLE other;');
        await expect(fixture.down(0)).rejects.toThrow('invalid fixture rollback step count');
        await expect(fixture.down(3)).rejects.toThrow('invalid fixture rollback step count');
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
        const pool = fixture.pool;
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
      ALTER TABLE item ADD CONSTRAINT long_constraint_name_that_exceeds_the_combined_pg_name_limit CHECK (id > 0);
      CREATE INDEX item_value_idx ON item(value);
      CREATE INDEX item_expr_idx ON item ((id + 1));
      CREATE FUNCTION touch_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER item_touch BEFORE INSERT ON item FOR EACH ROW EXECUTE FUNCTION touch_item();
      CREATE VIEW item_view AS SELECT id FROM item; CREATE SEQUENCE item_seq; CREATE TYPE pair AS (a integer);
      REVOKE ALL ON item FROM PUBLIC;
      REVOKE ALL ON FUNCTION touch_item() FROM PUBLIC;`,
    );
    write(
      '0001_objects.down.sql',
      'DROP VIEW item_view; DROP SEQUENCE item_seq; DROP TABLE item; DROP FUNCTION touch_item(); DROP TYPE pair;',
    );
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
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
            'ALTER INDEX item_expr_idx ALTER COLUMN 1 SET STATISTICS 99',
            'ALTER INDEX item_expr_idx ALTER COLUMN 1 SET STATISTICS -1',
          ],
          ['ALTER TABLE item CLUSTER ON item_value_idx', 'ALTER TABLE item SET WITHOUT CLUSTER'],
          [
            'CREATE OR REPLACE FUNCTION touch_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$',
            'CREATE OR REPLACE FUNCTION touch_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$',
          ],
          [
            'DROP TRIGGER item_touch ON item',
            'CREATE TRIGGER item_touch BEFORE INSERT ON item FOR EACH ROW EXECUTE FUNCTION touch_item()',
          ],
          [
            'ALTER TABLE item DISABLE TRIGGER item_touch',
            'ALTER TABLE item ENABLE TRIGGER item_touch',
          ],
          ['DROP VIEW item_view', 'CREATE VIEW item_view AS SELECT id FROM item'],
          ['ALTER SEQUENCE item_seq INCREMENT BY 3', 'ALTER SEQUENCE item_seq INCREMENT BY 1'],
          ['ALTER SEQUENCE item_seq OWNED BY item.value', 'ALTER SEQUENCE item_seq OWNED BY NONE'],
          [
            'ALTER TABLE item ENABLE ROW LEVEL SECURITY',
            'ALTER TABLE item DISABLE ROW LEVEL SECURITY',
          ],
          [
            'ALTER TABLE item FORCE ROW LEVEL SECURITY',
            'ALTER TABLE item NO FORCE ROW LEVEL SECURITY',
          ],
          [
            'CREATE POLICY item_read ON item FOR SELECT USING (value > 0)',
            'DROP POLICY item_read ON item',
          ],
          ['GRANT SELECT ON item TO PUBLIC', 'REVOKE SELECT ON item FROM PUBLIC'],
          [
            'GRANT EXECUTE ON FUNCTION touch_item() TO PUBLIC',
            'REVOKE EXECUTE ON FUNCTION touch_item() FROM PUBLIC',
          ],
          [
            "COMMENT ON CONSTRAINT item_value_check ON item IS 'constraint comment'",
            'COMMENT ON CONSTRAINT item_value_check ON item IS NULL',
          ],
          [
            "COMMENT ON TRIGGER item_touch ON item IS 'trigger comment'",
            'COMMENT ON TRIGGER item_touch ON item IS NULL',
          ],
          [
            "COMMENT ON INDEX item_value_idx IS 'index comment'",
            'COMMENT ON INDEX item_value_idx IS NULL',
          ],
          ['ALTER TABLE item OWNER TO pg_read_all_data', 'ALTER TABLE item OWNER TO CURRENT_USER'],
          ["COMMENT ON TABLE item IS 'test comment'", 'COMMENT ON TABLE item IS NULL'],
          [
            "COMMENT ON COLUMN item.value IS 'column comment'",
            'COMMENT ON COLUMN item.value IS NULL',
          ],
          [
            "COMMENT ON FUNCTION touch_item() IS 'function comment'",
            'COMMENT ON FUNCTION touch_item() IS NULL',
          ],
          ['ALTER TABLE item SET (fillfactor = 80)', 'ALTER TABLE item RESET (fillfactor)'],
          [
            'ALTER FUNCTION touch_item() SET search_path TO pg_catalog',
            'ALTER FUNCTION touch_item() RESET search_path',
          ],
          ['DROP SEQUENCE item_seq', 'CREATE SEQUENCE item_seq'],
          ['ALTER TYPE pair ADD ATTRIBUTE b text', 'ALTER TYPE pair DROP ATTRIBUTE b'],
          [
            'ALTER TABLE item RENAME CONSTRAINT long_constraint_name_that_exceeds_the_combined_pg_name_limit TO long_constraint_name_that_exceeds_the_combined_pg_name_limis',
            'ALTER TABLE item RENAME CONSTRAINT long_constraint_name_that_exceeds_the_combined_pg_name_limis TO long_constraint_name_that_exceeds_the_combined_pg_name_limit',
          ],
        ];
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
          for (const [change, restore] of changes) {
            const ownerChange = change === 'ALTER TABLE item OWNER TO pg_read_all_data';
            if (ownerChange)
              await fixture.admin.query(
                `ALTER TABLE "${fixture.schema}".item OWNER TO pg_read_all_data`,
              );
            else await client.query(change!);
            expect(await fixture.catalog()).not.toEqual(baseline);
            if (ownerChange)
              await fixture.admin.query(`ALTER TABLE "${fixture.schema}".item OWNER TO ctr`);
            else await client.query(restore!);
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

  it('tracks column order, identity, generated expressions, collations and constraint validation', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-column-catalog-'));
    writeFileSync(
      join(directory, '0001_columns.sql'),
      `
      CREATE TABLE ordered (a integer, b text);
      CREATE TABLE dimensions (items integer[]);
      CREATE TABLE parent (id integer PRIMARY KEY);
      CREATE TABLE attributes (
        id integer GENERATED BY DEFAULT AS IDENTITY REFERENCES parent(id) DEFERRABLE,
        label text COLLATE "C",
        computed integer GENERATED ALWAYS AS (id + 1) STORED
      );
      CREATE TABLE generated_flag (constant_value integer GENERATED ALWAYS AS (1) STORED);
      ALTER TABLE ordered ADD CONSTRAINT ordered_positive CHECK (a > 0) NOT VALID;
    `,
    );
    writeFileSync(
      join(directory, '0001_columns.down.sql'),
      'DROP TABLE attributes; DROP TABLE parent; DROP TABLE ordered; DROP TABLE generated_flag; DROP TABLE dimensions;',
    );
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await fixture.up();
        const baseline = await fixture.catalog();
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
          const changes = [
            [
              'ALTER TABLE dimensions ALTER COLUMN items TYPE integer[][]',
              'ALTER TABLE dimensions ALTER COLUMN items TYPE integer[]',
            ],
            [
              'DROP TABLE ordered; CREATE TABLE ordered (b text, a integer); ALTER TABLE ordered ADD CONSTRAINT ordered_positive CHECK (a > 0) NOT VALID',
              'DROP TABLE ordered; CREATE TABLE ordered (a integer, b text); ALTER TABLE ordered ADD CONSTRAINT ordered_positive CHECK (a > 0) NOT VALID',
            ],
            [
              'ALTER TABLE attributes ALTER COLUMN id SET GENERATED ALWAYS',
              'ALTER TABLE attributes ALTER COLUMN id SET GENERATED BY DEFAULT',
            ],
            [
              'ALTER TABLE generated_flag DROP COLUMN constant_value; ALTER TABLE generated_flag ADD COLUMN constant_value integer DEFAULT 1',
              'ALTER TABLE generated_flag DROP COLUMN constant_value; ALTER TABLE generated_flag ADD COLUMN constant_value integer GENERATED ALWAYS AS (1) STORED',
            ],
            [
              'ALTER TABLE attributes DISABLE TRIGGER ALL',
              'ALTER TABLE attributes ENABLE TRIGGER ALL',
            ],
            [
              'ALTER TABLE attributes ALTER CONSTRAINT attributes_id_fkey NOT DEFERRABLE',
              'ALTER TABLE attributes ALTER CONSTRAINT attributes_id_fkey DEFERRABLE INITIALLY IMMEDIATE',
            ],
            [
              'ALTER TABLE attributes ALTER COLUMN label TYPE text COLLATE "POSIX"',
              'ALTER TABLE attributes ALTER COLUMN label TYPE text COLLATE "C"',
            ],
            [
              'ALTER TABLE attributes DROP COLUMN computed; ALTER TABLE attributes ADD COLUMN computed integer GENERATED ALWAYS AS (id + 2) STORED',
              'ALTER TABLE attributes DROP COLUMN computed; ALTER TABLE attributes ADD COLUMN computed integer GENERATED ALWAYS AS (id + 1) STORED',
            ],
            [
              'ALTER TABLE ordered VALIDATE CONSTRAINT ordered_positive',
              'ALTER TABLE ordered DROP CONSTRAINT ordered_positive; ALTER TABLE ordered ADD CONSTRAINT ordered_positive CHECK (a > 0) NOT VALID',
            ],
          ];
          for (const [change, restore] of changes) {
            const systemTrigger = change === 'ALTER TABLE attributes DISABLE TRIGGER ALL';
            if (systemTrigger)
              await fixture.admin.query(
                `ALTER TABLE "${fixture.schema}".attributes DISABLE TRIGGER ALL`,
              );
            else await client.query(change!);
            expect(await fixture.catalog()).not.toEqual(baseline);
            if (systemTrigger)
              await fixture.admin.query(
                `ALTER TABLE "${fixture.schema}".attributes ENABLE TRIGGER ALL`,
              );
            else await client.query(restore!);
            expect(await fixture.catalog()).toEqual(baseline);
          }
        } finally {
          await client.query('RESET search_path');
          client.release();
        }
        await fixture.down();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('refuses unsupported fixture-owned types and aggregates', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-unsupported-catalog-'));
    writeFileSync(join(directory, '0001_item.sql'), 'CREATE TABLE item (id integer);');
    writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await fixture.up();
        const baseline = await fixture.catalog();
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
          await client.query('CREATE TABLE "item.extra" (id integer)');
          await expect(fixture.catalog()).rejects.toThrow(
            /unsupported fixture catalog objects.*ambiguous relation name/,
          );
          await client.query('DROP TABLE "item.extra"');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query("CREATE TYPE unsupported_enum AS ENUM ('one')");
          await expect(fixture.catalog()).rejects.toThrow(
            /unsupported fixture catalog objects.*unsupported_enum/,
          );
          await client.query('DROP TYPE unsupported_enum');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query('CREATE DOMAIN unsupported_domain AS integer');
          await expect(fixture.catalog()).rejects.toThrow(
            /unsupported fixture catalog objects.*unsupported_domain/,
          );
          await client.query('DROP DOMAIN unsupported_domain');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query(
            "CREATE AGGREGATE custom_sum(integer) (SFUNC = int4pl, STYPE = integer, INITCOND = '0')",
          );
          await expect(fixture.catalog()).rejects.toThrow(
            /unsupported fixture catalog objects.*custom_sum/,
          );
          await client.query('DROP AGGREGATE custom_sum(integer)');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query(
            'CREATE FUNCTION standard_body() RETURNS integer LANGUAGE sql RETURN 1',
          );
          await expect(fixture.catalog()).rejects.toThrow(
            /SQL-standard routine body.*standard_body/,
          );
          await client.query('DROP FUNCTION standard_body()');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query(
            'ALTER DEFAULT PRIVILEGES IN SCHEMA "' +
              fixture.schema +
              '" GRANT SELECT ON TABLES TO PUBLIC',
          );
          await expect(fixture.catalog()).rejects.toThrow(
            /disposable migration role failed isolation preflight/,
          );
          await client.query(
            'ALTER DEFAULT PRIVILEGES IN SCHEMA "' +
              fixture.schema +
              '" REVOKE SELECT ON TABLES FROM PUBLIC',
          );
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query(
            `CREATE FUNCTION embeds_schema() RETURNS text LANGUAGE sql AS $$ SELECT '${fixture.schema}' $$`,
          );
          await expect(fixture.catalog()).rejects.toThrow(
            'fixture schema identifier occurs in user-authored catalog text',
          );
          await client.query('DROP FUNCTION embeds_schema()');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query(`COMMENT ON COLUMN item.id IS '${fixture.schema}'`);
          await expect(fixture.catalog()).rejects.toThrow(
            'fixture schema identifier occurs in user-authored catalog text',
          );
          await client.query('COMMENT ON COLUMN item.id IS NULL');
          expect(await fixture.catalog()).toEqual(baseline);
        } finally {
          await client.query('RESET search_path');
          client.release();
        }
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('detects an inverse that leaves expression-index statistics changed', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-index-inverse-'));
    writeFileSync(
      join(directory, '0001_item.sql'),
      'CREATE TABLE item (id integer); CREATE INDEX item_expr ON item ((id + 1));',
    );
    writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await fixture.up();
        const previous = await fixture.catalog();
        writeFileSync(
          join(directory, '0002_statistics.sql'),
          'ALTER INDEX item_expr ALTER COLUMN 1 SET STATISTICS 99;',
        );
        writeFileSync(join(directory, '0002_statistics.down.sql'), 'SELECT 1;');
        await fixture.up();
        await fixture.down(1);
        const broken = await fixture.catalog();
        expect(() => expect(broken).toEqual(previous)).toThrow();
        await pool.query(
          `ALTER INDEX "${fixture.schema}".item_expr ALTER COLUMN 1 SET STATISTICS -1`,
        );
        expect(await fixture.catalog()).toEqual(previous);
        writeFileSync(
          join(directory, '0002_statistics.down.sql'),
          'ALTER INDEX item_expr ALTER COLUMN 1 SET STATISTICS -1;',
        );
        await fixture.up();
        await fixture.down(1);
        expect(await fixture.catalog()).toEqual(previous);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('handles trigger WHEN expressions using NEW and OLD', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-trigger-when-'));
    writeFileSync(
      join(directory, '0001_item.sql'),
      `
      CREATE TABLE item (id integer);
      CREATE FUNCTION keep_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    `,
    );
    writeFileSync(
      join(directory, '0001_item.down.sql'),
      'DROP TABLE item; DROP FUNCTION keep_item();',
    );
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await fixture.up();
        const baseline = await fixture.catalog();
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
          for (const statement of [
            'CREATE TRIGGER item_new BEFORE INSERT ON item FOR EACH ROW WHEN (NEW.id > 0) EXECUTE FUNCTION keep_item()',
            'CREATE TRIGGER item_old_new BEFORE UPDATE ON item FOR EACH ROW WHEN (OLD.id IS DISTINCT FROM NEW.id) EXECUTE FUNCTION keep_item()',
          ]) {
            await client.query(statement);
            expect(await fixture.catalog()).not.toEqual(baseline);
            const name = statement.includes('item_old_new') ? 'item_old_new' : 'item_new';
            await client.query(`DROP TRIGGER ${name} ON item`);
            expect(await fixture.catalog()).toEqual(baseline);
          }
        } finally {
          await client.query('RESET search_path');
          client.release();
        }
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('rejects a literal normalization sentinel in function search_path', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-path-collision-'));
    writeFileSync(
      join(directory, '0001_item.sql'),
      "CREATE TABLE item (id integer); CREATE FUNCTION count_item() RETURNS integer LANGUAGE sql AS 'SELECT count(*)::integer FROM item';",
    );
    writeFileSync(
      join(directory, '0001_item.down.sql'),
      'DROP FUNCTION count_item(); DROP TABLE item;',
    );
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await fixture.up();
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
          await client.query(`ALTER FUNCTION count_item() SET search_path TO '${fixture.schema}'`);
          const before = await fixture.catalog();
          expect((await client.query('SELECT count_item() AS count')).rows[0]?.count).toBe(0);
          await client.query("ALTER FUNCTION count_item() SET search_path TO '<fixture_schema>'");
          await expect(client.query('SELECT count_item()')).rejects.toThrow();
          await expect(fixture.catalog()).rejects.toThrow('reserved fixture schema placeholder');
          await client.query(
            `ALTER FUNCTION count_item() SET search_path TO 'prefix_${fixture.schema}'`,
          );
          await expect(fixture.catalog()).rejects.toThrow(
            'fixture schema identifier occurs in user-authored catalog text',
          );
          await client.query(`ALTER FUNCTION count_item() SET search_path TO '${fixture.schema}'`);
          expect(await fixture.catalog()).toEqual(before);
          expect((await client.query('SELECT count_item() AS count')).rows[0]?.count).toBe(0);
          await client.query('ALTER FUNCTION count_item() RESET search_path');
          await client.query("COMMENT ON TABLE item IS '<fixture_schema>'");
          await expect(fixture.catalog()).rejects.toThrow('reserved fixture schema placeholder');
          await client.query('COMMENT ON TABLE item IS NULL');
        } finally {
          await client.query('RESET search_path');
          client.release();
        }
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('refuses typed tables and explicit extension dependencies', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-catalog-dependencies-'));
    writeFileSync(
      join(directory, '0001_item.sql'),
      'CREATE TYPE pair AS (x integer); CREATE TABLE item (x integer); CREATE FUNCTION test_dependency() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$; CREATE FUNCTION test_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; CREATE TRIGGER item_dep BEFORE INSERT ON item FOR EACH ROW EXECUTE FUNCTION test_trigger();',
    );
    writeFileSync(
      join(directory, '0001_item.down.sql'),
      'DROP FUNCTION test_dependency(); DROP TABLE item; DROP FUNCTION test_trigger(); DROP TYPE pair;',
    );
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await fixture.up();
        const baseline = await fixture.catalog();
        const client = await pool.connect();
        try {
          await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
          await client.query('ALTER TABLE item OF pair');
          await expect(fixture.catalog()).rejects.toThrow(/typed table/);
          await client.query('ALTER TABLE item NOT OF');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query('ALTER FUNCTION test_dependency() DEPENDS ON EXTENSION btree_gist');
          await expect(fixture.catalog()).rejects.toThrow(/extension dependency/);
          await client.query('ALTER FUNCTION test_dependency() NO DEPENDS ON EXTENSION btree_gist');
          expect(await fixture.catalog()).toEqual(baseline);
          await client.query('ALTER TRIGGER item_dep ON item DEPENDS ON EXTENSION btree_gist');
          await expect(fixture.catalog()).rejects.toThrow(/extension dependency/);
          await client.query('ALTER TRIGGER item_dep ON item NO DEPENDS ON EXTENSION btree_gist');
          expect(await fixture.catalog()).toEqual(baseline);
        } finally {
          await client.query('RESET search_path');
          client.release();
        }
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('refuses history metadata changes even though history rows are excluded', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-history-metadata-'));
    writeFileSync(join(directory, '0001_item.sql'), 'CREATE TABLE item (id integer);');
    writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
    try {
      for (const statement of [
        'GRANT SELECT ON schema_migrations TO PUBLIC',
        'REVOKE USAGE ON TYPE schema_migrations FROM PUBLIC',
        'ALTER TABLE schema_migrations ADD COLUMN extra text',
        'ALTER TABLE schema_migrations ALTER COLUMN name TYPE text COLLATE "C"',
        'CREATE INDEX history_extra ON schema_migrations (name)',
        'ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY',
      ]) {
        await withMigrationFixture(pool, directory, async (fixture) => {
          const pool = fixture.pool;
          await fixture.up();
          const baseline = await fixture.catalog();
          const client = await pool.connect();
          try {
            await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
            await client.query(statement);
            await expect(fixture.catalog()).rejects.toThrow(
              'fixture migration history metadata differs',
            );
            if (statement.startsWith('CREATE INDEX')) {
              await client.query('DROP INDEX history_extra');
              expect(await fixture.catalog()).toEqual(baseline);
            }
            if (statement.endsWith('ENABLE ROW LEVEL SECURITY')) {
              await client.query('ALTER TABLE schema_migrations DISABLE ROW LEVEL SECURITY');
              expect(await fixture.catalog()).toEqual(baseline);
            }
          } finally {
            await client.query('RESET search_path');
            client.release();
          }
        });
      }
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
        const pool = fixture.pool;
        await fixture.up();
        const blocker = await pool.connect();
        await blocker.query('SELECT pg_advisory_lock($1::bigint)', [8_675_309]);
        const nextPid = () =>
          new Promise<number>((resolve) => {
            pool.once('acquire', (client) => resolve(client.processID));
          });
        const downPid = nextPid();
        const work = fixture.down();
        const first = await downPid;
        const catalogPid = nextPid();
        const snapshot = fixture.catalog();
        const second = await catalogPid;
        try {
          const deadline = Date.now() + 5000;
          let waiting = 0;
          while (Date.now() < deadline) {
            const result = await blocker.query<{ count: string }>(
              "SELECT count(DISTINCT pid) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = $1 AND pid = ANY($2::int[])",
              [8_675_309, [first, second]],
            );
            waiting = Number(result.rows[0]?.count);
            if (waiting >= 2) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          expect(waiting).toBeGreaterThanOrEqual(2);
        } finally {
          await blocker.query('SELECT pg_advisory_unlock($1::bigint)', [8_675_309]);
          blocker.release();
          await Promise.all([work, snapshot]);
        }
        await fixture.up();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });
  it('preserves a preinstalled extension and refuses an absent extension', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    const file = join(directory, '0001_extension.sql');
    writeFileSync(file, 'CREATE EXTENSION IF NOT EXISTS plpgsql; CREATE TABLE item (id integer);');
    writeFileSync(join(directory, '0001_extension.down.sql'), 'DROP TABLE item;');
    try {
      const original = await pool.query(
        "SELECT oid, extnamespace FROM pg_extension WHERE extname = 'plpgsql'",
      );
      expect(original.rows).toHaveLength(1);
      await withMigrationFixture(pool, directory, async (fixture) => {
        await fixture.up();
        const baseline = await fixture.catalog();
        await fixture.down();
        await fixture.up();
        expect(await fixture.catalog()).toEqual(baseline);
      });
      expect(
        (await pool.query("SELECT oid, extnamespace FROM pg_extension WHERE extname = 'plpgsql'"))
          .rows,
      ).toEqual(original.rows);
      writeFileSync(file, 'CREATE EXTENSION IF NOT EXISTS ctr_nonexistent_fixture_extension;');
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await expect(fixture.up()).rejects.toThrow(
          'extension ctr_nonexistent_fixture_extension must already exist in public or pg_catalog',
        );
        expect(
          (
            await pool.query(
              "SELECT 1 FROM pg_extension WHERE extname = 'ctr_nonexistent_fixture_extension'",
            )
          ).rowCount,
        ).toBe(0);
        expect(
          (
            await pool.query('SELECT to_regclass($1) AS name', [
              `${fixture.schema}.schema_migrations`,
            ])
          ).rows[0]?.name,
        ).toBeNull();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('refuses a fixture-owned extension before disposing its owned cluster', async () => {
    const pool = new Pool({ connectionString, max: 1 });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    writeFileSync(join(directory, '0001_extension.sql'), 'CREATE EXTENSION IF NOT EXISTS hstore;');
    try {
      await expect(
        withMigrationFixture(pool, directory, async (fixture) => {
          const pool = fixture.pool;
          const schema = fixture.schema;
          await fixture.admin.query(`CREATE EXTENSION hstore WITH SCHEMA "${schema}"`);
          await expect(fixture.up()).rejects.toThrow(
            'extension hstore must already exist in public or pg_catalog',
          );
          await pool.query(`SET search_path TO "${schema}", public`);
          const before = (await pool.query('SHOW search_path')).rows[0];
          await expect(fixture.catalog()).rejects.toThrow('fixture owns an extension');
          expect((await pool.query('SHOW search_path')).rows[0]).toEqual(before);
          await pool.query('RESET search_path');
          const result = await fixture.admin.query(
            'SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = $1',
            ['hstore'],
          );
          expect(result.rows[0]?.nspname).toBe(schema);
        }),
      ).rejects.toThrow('fixture owns extension hstore; refusing cleanup');
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('does not resolve a missing down target in another generated schema', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    writeFileSync(join(directory, '0001_a.sql'), 'CREATE TABLE fixture_item (id integer);');
    writeFileSync(join(directory, '0001_a.down.sql'), 'DROP TABLE foreign_item;');
    try {
      await withMigrationFixture(pool, directory, async (other) => {
        await other.pool.query(`CREATE TABLE "${other.schema}".foreign_item (id integer)`);
        await withMigrationFixture(pool, directory, async (fixture) => {
          const pool = fixture.pool;
          await fixture.up();
          await expect(fixture.down()).rejects.toThrow(/foreign_item/);
          expect(
            (
              await other.pool.query('SELECT to_regclass($1) AS name', [
                `${other.schema}.foreign_item`,
              ])
            ).rows[0]?.name,
          ).not.toBeNull();
          const history = await pool.query(
            `SELECT version FROM "${fixture.schema}".schema_migrations`,
          );
          expect(history.rows).toHaveLength(1);
        });
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });
  it('preserves a custom caller path and enforces down transaction settings', async () => {
    const pool = new Pool({ connectionString, max: 1 });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migration-fixture-'));
    const up = join(directory, '0001_a.sql');
    const down = join(directory, '0001_a.down.sql');
    writeFileSync(up, 'CREATE TABLE item (id integer);');
    writeFileSync(down, 'SELECT missing_function();');
    try {
      await withMigrationFixture(pool, directory, async (caller) => {
        await caller.pool.query(`SET search_path TO "${caller.schema}", public`);
        const before = (await caller.pool.query('SHOW search_path')).rows[0];
        const check = async () => {
          expect((await caller.pool.query('SHOW search_path')).rows[0]).toEqual(before);
          expect((await caller.pool.query('SELECT current_schema() AS name')).rows[0]?.name).toBe(
            caller.schema,
          );
        };
        await withMigrationFixture(pool, directory, async (fixture) => {
          await fixture.up();
          await check();
          await fixture.catalog();
          await check();
          await expect(fixture.down()).rejects.toThrow();
          await check();
          writeFileSync(
            down,
            `DO $$ BEGIN
            IF current_setting('search_path') LIKE '%public%' OR current_setting('row_security') <> 'off'
            THEN RAISE EXCEPTION 'unsafe down session'; END IF;
          END $$; DROP TABLE item;`,
          );
          await fixture.down();
          await check();
        });
        await caller.pool.query('RESET search_path');
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });
});
