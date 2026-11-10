import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { discoverMigrations } from '../src/migrations.js';
import { validateInverseFiles } from './support/inverse-files.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const connectionString = process.env['DATABASE_URL'];
if (process.env['DB_TESTS_REQUIRED'] && !connectionString) {
  throw new Error('DB_TESTS_REQUIRED requires DATABASE_URL');
}

const source = fileURLToPath(new URL('../migrations/', import.meta.url));
const migrations = discoverMigrations(source);

it('requires exactly one inverse for each discovered migration', () => {
  validateInverseFiles(source);
  const directory = mkdtempSync(join(tmpdir(), 'ctr-inverse-inventory-'));
  const write = (name: string) => writeFileSync(join(directory, name), '-- fixture');
  try {
    write('0001_first.sql');
    write('0001_first.down.sql');
    expect(() => validateInverseFiles(directory)).not.toThrow();
    write('0021_future.sql');
    expect(() => validateInverseFiles(directory)).toThrow('missing [0021_future.down.sql]');
    write('0021_future.down.sql');
    expect(() => validateInverseFiles(directory)).not.toThrow();
    write('0019_old.down.sql');
    expect(() => validateInverseFiles(directory)).toThrow('orphan [0019_old.down.sql]');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Each case builds its own preceding catalog and checks both one-step and full rollback.
describe.skipIf(!connectionString)('repository migration inverses', () => {
  for (const [index, migration] of migrations.entries()) {
    it(`round trips migration prefix ${migration.version}`, async () => {
      const pool = new Pool({ connectionString });
      const directory = mkdtempSync(join(tmpdir(), 'ctr-repository-inverses-'));
      try {
        const copyMigration = (name: string) => {
          const down = name.replace(/\.sql$/, '.down.sql');
          for (const file of [name, down]) copyFileSync(join(source, file), join(directory, file));
        };
        for (const earlier of migrations.slice(0, index)) copyMigration(earlier.name);
        await withMigrationFixture(pool, directory, async (fixture) => {
          const pool = fixture.pool;
          const empty = await fixture.catalog();
          if (index > 0) await fixture.up();
          const previous = await fixture.catalog();
          copyMigration(migration.name);
          await fixture.up();
          const applied = await fixture.catalog();
          if (migration.version === '0009') {
            await pool.query(
              `INSERT INTO "${fixture.schema}".tenants (slug, name) VALUES ('example', 'Example')`,
            );
            await expect(fixture.down()).rejects.toThrow('contains data');
            await pool.query(`DELETE FROM "${fixture.schema}".tenants`);
          }
          if (Number(migration.version) >= 15) {
            const down = migration.name.replace(/\.sql$/, '.down.sql');
            rmSync(join(directory, down));
            await expect(fixture.down(1)).rejects.toThrow(down);
            expect(await fixture.catalog()).toEqual(applied);
            copyFileSync(join(source, down), join(directory, down));
          }
          await fixture.down(1);
          expect(await fixture.catalog()).toEqual(previous);
          await fixture.up();
          expect(await fixture.catalog()).toEqual(applied);
          await fixture.down();
          expect(await fixture.catalog()).toEqual(empty);
          await fixture.up();
          expect(await fixture.catalog()).toEqual(applied);
          await fixture.down();
        });
        const extension = await pool.query(
          "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'btree_gist'",
        );
        if (Number(migration.version) >= 4) expect(extension.rows).toEqual([{ nspname: 'public' }]);
      } finally {
        rmSync(directory, { recursive: true, force: true });
        await pool.end();
      }
    });
  }
  it('round trips the complete actual migration directory', async () => {
    const pool = new Pool({ connectionString });
    try {
      expect(migrations.length).toBeGreaterThan(0);
      await withMigrationFixture(pool, source, async (fixture) => {
        const empty = await fixture.catalog();
        await fixture.up();
        const applied = await fixture.catalog();
        await fixture.down();
        expect(await fixture.catalog()).toEqual(empty);
        await fixture.up();
        expect(await fixture.catalog()).toEqual(applied);
        await fixture.down();
      });
    } finally {
      await pool.end();
    }
  });
});
