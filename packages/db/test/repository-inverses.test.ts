import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';

const connectionString = process.env['DATABASE_URL'];
if (process.env['DB_TESTS_REQUIRED'] && !connectionString) {
  throw new Error('DB_TESTS_REQUIRED requires DATABASE_URL');
}

// Each case builds its own preceding catalog and checks both one-step and full rollback.
describe.skipIf(!connectionString)('repository migration inverses', () => {
  for (let version = 1; version <= 14; version++) {
    it(`round trips migration prefix ${String(version).padStart(4, '0')}`, async () => {
      const pool = new Pool({ connectionString });
      const directory = mkdtempSync(join(tmpdir(), 'ctr-repository-inverses-'));
      const source = fileURLToPath(new URL('../migrations/', import.meta.url));
      try {
        const files = readdirSync(source).filter((name) => /^\d{4}_.*\.sql$/.test(name));
        const copyVersion = (number: number) => {
          const prefix = `${String(number).padStart(4, '0')}_`;
          const matches = files.filter((file) => file.startsWith(prefix));
          expect(matches).toHaveLength(2);
          expect(matches.filter((file) => file.endsWith('.down.sql'))).toHaveLength(1);
          for (const name of matches) {
            copyFileSync(join(source, name), join(directory, name));
          }
        };
        for (let number = 1; number < version; number++) copyVersion(number);
        await withMigrationFixture(pool, directory, async (fixture) => {
          const empty = await fixture.catalog();
          if (version > 1) await fixture.up();
          const previous = await fixture.catalog();
          copyVersion(version);
          await fixture.up();
          const applied = await fixture.catalog();
          if (version === 9) {
            await pool.query(
              `INSERT INTO "${fixture.schema}".tenants (slug, name) VALUES ('example', 'Example')`,
            );
            await expect(fixture.down()).rejects.toThrow('contains data');
            await pool.query(`DELETE FROM "${fixture.schema}".tenants`);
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
        if (version >= 4) expect(extension.rows).toEqual([{ nspname: 'public' }]);
      } finally {
        rmSync(directory, { recursive: true, force: true });
        await pool.end();
      }
    });
  }
});
