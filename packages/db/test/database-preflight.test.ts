import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { requirePublicTestExtension } from './support/database-preflight.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations', import.meta.url));
const probe = process.env['CTR_PREFLIGHT_PROBE'];

if (probe) {
  it('records whether a test worker was started', () => writeFileSync(probe, 'worker ran'));
}

describe.skipIf(!enabled || Boolean(probe))(
  'database extension preflight in an owned cluster',
  () => {
    it('rejects an unprovisioned database before starting test workers', async () => {
      const fixture = await startDisposablePostgres();
      const root = mkdtempSync(join(tmpdir(), 'ctr-preflight-'));
      const marker = join(root, 'worker-started');
      try {
        await fixture.admin.query('DROP EXTENSION btree_gist');
        const options = fixture.admin.options;
        const connectionString = `postgresql://${options.user}:${encodeURIComponent(String(options.password))}@localhost:${options.port}/${options.database}?host=${encodeURIComponent(String(options.host))}`;
        const result = await new Promise<{
          code: number | string | null | undefined;
          output: string;
        }>((resolve) => {
          execFile(
            process.execPath,
            [
              fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)),
              'run',
              'test/database-preflight.test.ts',
              '--maxWorkers',
              '1',
            ],
            {
              cwd: fileURLToPath(new URL('..', import.meta.url)),
              env: {
                ...process.env,
                DATABASE_URL: connectionString,
                CTR_PREFLIGHT_PROBE: marker,
              },
              timeout: 15000,
            },
            (error, stdout, stderr) =>
              resolve({ code: error?.code, output: String(stdout) + String(stderr) }),
          );
        });
        expect(result.code).toBe(1);
        expect(result.output).toContain('Database tests require btree_gist in public');
        expect(existsSync(marker)).toBe(false);
      } finally {
        await fixture.close();
        rmSync(root, { recursive: true, force: true });
      }
    }, 30000);

    it('rejects missing or fixture-owned extensions and preserves the public extension through cleanup', async () => {
      const fixture = await startDisposablePostgres();
      const schema = `extension_${randomUUID().replaceAll('-', '')}`;
      try {
        // This cluster belongs exclusively to this test; no caller database is altered.
        await fixture.admin.query('DROP EXTENSION btree_gist');
        await expect(requirePublicTestExtension(fixture.admin)).rejects.toThrow(
          'require btree_gist in public',
        );
        const absent = await fixture.admin.query(
          "SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'btree_gist'",
        );
        expect(absent.rowCount).toBe(0);

        await fixture.admin.query(`CREATE SCHEMA "${schema}"`);
        await fixture.admin.query(`CREATE EXTENSION btree_gist WITH SCHEMA "${schema}"`);
        await expect(requirePublicTestExtension(fixture.admin)).rejects.toThrow(
          'require btree_gist in public',
        );
        await fixture.admin.query(`DROP SCHEMA "${schema}" CASCADE`);

        await fixture.admin.query('CREATE EXTENSION btree_gist WITH SCHEMA public');
        await requirePublicTestExtension(fixture.admin);
        await fixture.admin.query(`CREATE SCHEMA "${schema}"`);
        await runMigrations(fixture.admin, { directory, schema });
        await fixture.admin.query(`DROP SCHEMA "${schema}" CASCADE`);
        await requirePublicTestExtension(fixture.admin);
        // Prove the extension remains usable, not just present in pg_extension.
        await fixture.admin.query(`CREATE SCHEMA "${schema}"`);
        await fixture.admin.query(`CREATE TABLE "${schema}".probe (id integer)`);
        await fixture.admin.query(`CREATE INDEX ON "${schema}".probe USING gist (id)`);
      } finally {
        await fixture.close();
      }
    }, 30000);
  },
);
