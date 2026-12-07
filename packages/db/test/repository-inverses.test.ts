import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverMigrations } from '../src/migrations.js';
import { inverseDiagnostics } from './support/inverse-diagnostics.js';
import { inverseCleanupDiagnostics } from './support/inverse-cleanup-diagnostics.js';
import { validateInverseFiles } from './support/inverse-files.js';
import {
  startSharedMigrationCluster,
  type SharedMigrationCluster,
} from './support/migration-fixture.js';

const fixtureTestsEnabled = Boolean(
  process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS'],
);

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

// Each case gets a fresh template-cloned database, dedicated restricted role, and random
// schema inside one supervised PG16 cluster, checking both one-step and full rollback.
describe.skipIf(!fixtureTestsEnabled)('repository migration inverses', () => {
  let cluster: SharedMigrationCluster | undefined;

  beforeAll(async () => {
    cluster = await startSharedMigrationCluster({ maxConcurrency: 4 });
  }, 30_000);

  afterAll(async () => {
    const active = cluster;
    cluster = undefined;
    await active?.close();
  }, 30_000);

  for (const [index, migration] of migrations.entries()) {
    it.concurrent(
      `round trips migration prefix ${migration.version}`,
      { timeout: 30_000 },
      async ({ expect: testExpect, onTestFailed }) => {
        if (!cluster) throw new Error('shared migration cluster not initialized');
        const diagnostics = inverseDiagnostics(onTestFailed);
        const cleanupDiagnostics = inverseCleanupDiagnostics(onTestFailed);
        const directory = mkdtempSync(join(tmpdir(), 'ctr-repository-inverses-'));
        try {
          const copyMigration = (name: string) => {
            const down = name.replace(/\.sql$/, '.down.sql');
            for (const file of [name, down])
              copyFileSync(join(source, file), join(directory, file));
          };
          for (const earlier of migrations.slice(0, index)) copyMigration(earlier.name);
          await cluster.withFixture(
            directory,
            async (fixture) =>
              diagnostics.callback(async () => {
                diagnostics.setPhase('fixture ready');
                const up = () => diagnostics.run('up', () => fixture.up());
                const down = (steps?: number) => diagnostics.run('down', () => fixture.down(steps));
                const catalog = () => diagnostics.run('catalog', () => fixture.catalog());
                const pool = fixture.pool;
                const empty = await catalog();
                if (index > 0) await up();
                const previous = await catalog();
                copyMigration(migration.name);
                await up();
                const applied = await catalog();
                if (migration.version === '0009') {
                  await diagnostics.run('insert fixture data', () =>
                    pool.query(
                      `INSERT INTO "${fixture.schema}".tenants (slug, name) VALUES ('example', 'Example')`,
                    ),
                  );
                  await diagnostics.run('expected down rejection', () =>
                    testExpect(fixture.down()).rejects.toThrow('contains data'),
                  );
                  await diagnostics.run('delete fixture data', () =>
                    pool.query(`DELETE FROM "${fixture.schema}".tenants`),
                  );
                }
                if (Number(migration.version) >= 15) {
                  const downFile = migration.name.replace(/\.sql$/, '.down.sql');
                  rmSync(join(directory, downFile));
                  await diagnostics.run('expected down rejection', () =>
                    testExpect(fixture.down(1)).rejects.toThrow(downFile),
                  );
                  testExpect(await catalog()).toEqual(applied);
                  copyFileSync(join(source, downFile), join(directory, downFile));
                }
                await down(1);
                testExpect(await catalog()).toEqual(previous);
                await up();
                testExpect(await catalog()).toEqual(applied);
                await down();
                testExpect(await catalog()).toEqual(empty);
                await up();
                testExpect(await catalog()).toEqual(applied);
                await down();
                diagnostics.setPhase('extension check');
                const extension = await fixture.admin.query(
                  "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'btree_gist'",
                );
                testExpect(extension.rows).toEqual([{ nspname: 'public' }]);
              }),
            cleanupDiagnostics,
          );
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
    );
  }
  it.concurrent(
    'round trips the complete actual migration directory',
    { timeout: 30_000 },
    async ({ expect: testExpect, onTestFailed }) => {
      if (!cluster) throw new Error('shared migration cluster not initialized');
      const diagnostics = inverseDiagnostics(onTestFailed);
      const cleanupDiagnostics = inverseCleanupDiagnostics(onTestFailed);
      testExpect(migrations.length).toBeGreaterThan(0);
      await cluster.withFixture(
        source,
        async (fixture) =>
          diagnostics.callback(async () => {
            diagnostics.setPhase('fixture ready');
            const up = () => diagnostics.run('up', () => fixture.up());
            const down = () => diagnostics.run('down', () => fixture.down());
            const catalog = () => diagnostics.run('catalog', () => fixture.catalog());
            const empty = await catalog();
            await up();
            const applied = await catalog();
            await down();
            testExpect(await catalog()).toEqual(empty);
            await up();
            testExpect(await catalog()).toEqual(applied);
            await down();
          }),
        cleanupDiagnostics,
      );
    },
  );
});
