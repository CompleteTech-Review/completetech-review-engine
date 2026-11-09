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

// Check each inverse in isolation as well as the complete prefix round trip.
describe.skipIf(!connectionString)('repository migration inverses', () => {
  it('round trips each supported prefix and preserves the shared extension', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-repository-inverses-'));
    const source = fileURLToPath(new URL('../migrations/', import.meta.url));
    try {
      const files = readdirSync(source).filter((name) => /^000[1-9]_.*\.sql$/.test(name));
      let previous: string | undefined;
      for (let version = 1; version <= 9; version++) {
        const prefix = `000${version}_`;
        for (const name of files.filter((file) => file.startsWith(prefix))) {
          copyFileSync(join(source, name), join(directory, name));
        }
        await withMigrationFixture(pool, directory, async (fixture) => {
          const empty = await fixture.catalog();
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
          expect(await fixture.catalog()).toEqual(previous ?? empty);
          await fixture.up();
          expect(await fixture.catalog()).toEqual(applied);
          await fixture.down();
          expect(await fixture.catalog()).toEqual(empty);
          await fixture.up();
          expect(await fixture.catalog()).toEqual(applied);
          await fixture.down();
          previous = applied;
        });
      }
      const extension = await pool.query(
        "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'btree_gist'",
      );
      expect(extension.rows).toEqual([{ nspname: 'public' }]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });
});
