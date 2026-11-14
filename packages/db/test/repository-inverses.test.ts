import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { freemem, loadavg, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverMigrations } from '../src/migrations.js';
import { validateInverseFiles } from './support/inverse-files.js';
import { withMigrationFixture } from './support/migration-fixture.js';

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

// Keep the active phase visible when Vitest times out while an operation is pending.
// Report only fixed phase names and aggregate resource data, never SQL or connection details.
function inverseDiagnostics(onTestFailed: (callback: () => void) => void) {
  const started = performance.now();
  let active = 'fixture startup';
  let phaseStarted = started;
  const completed: { phase: string; ms: number }[] = [];
  const setPhase = (phase: string) => {
    const now = performance.now();
    completed.push({ phase: active, ms: Math.round(now - phaseStarted) });
    active = phase;
    phaseStarted = now;
  };
  onTestFailed(() => {
    const now = performance.now();
    console.error('Inverse fixture diagnostics:', {
      elapsedMs: Math.round(now - started),
      activePhase: active,
      activeMs: Math.round(now - phaseStarted),
      completed,
      processMemory: process.memoryUsage(),
      processCpu: process.cpuUsage(),
      loadAverage: loadavg(),
      systemMemory: { free: freemem(), total: totalmem() },
    });
  });
  return {
    setPhase,
    async run<T>(phase: string, action: () => Promise<T>): Promise<T> {
      setPhase(phase);
      const result = await action();
      setPhase('between operations');
      return result;
    },
  };
}

// Each case builds its own preceding catalog and checks both one-step and full rollback.
describe.skipIf(!fixtureTestsEnabled)('repository migration inverses', () => {
  for (const [index, migration] of migrations.entries()) {
    it(`round trips migration prefix ${migration.version}`, async ({ onTestFailed }) => {
      const diagnostics = inverseDiagnostics(onTestFailed);
      const directory = mkdtempSync(join(tmpdir(), 'ctr-repository-inverses-'));
      try {
        const copyMigration = (name: string) => {
          const down = name.replace(/\.sql$/, '.down.sql');
          for (const file of [name, down]) copyFileSync(join(source, file), join(directory, file));
        };
        for (const earlier of migrations.slice(0, index)) copyMigration(earlier.name);
        await withMigrationFixture(directory, async (fixture) => {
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
            await pool.query(
              `INSERT INTO "${fixture.schema}".tenants (slug, name) VALUES ('example', 'Example')`,
            );
            await expect(down()).rejects.toThrow('contains data');
            await pool.query(`DELETE FROM "${fixture.schema}".tenants`);
          }
          if (Number(migration.version) >= 15) {
            const downFile = migration.name.replace(/\.sql$/, '.down.sql');
            rmSync(join(directory, downFile));
            await expect(down(1)).rejects.toThrow(downFile);
            expect(await catalog()).toEqual(applied);
            copyFileSync(join(source, downFile), join(directory, downFile));
          }
          await down(1);
          expect(await catalog()).toEqual(previous);
          await up();
          expect(await catalog()).toEqual(applied);
          await down();
          expect(await catalog()).toEqual(empty);
          await up();
          expect(await catalog()).toEqual(applied);
          await down();
          diagnostics.setPhase('extension check');
          const extension = await fixture.admin.query(
            "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'btree_gist'",
          );
          expect(extension.rows).toEqual([{ nspname: 'public' }]);
          diagnostics.setPhase('fixture cleanup');
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
  it('round trips the complete actual migration directory', async ({ onTestFailed }) => {
    const diagnostics = inverseDiagnostics(onTestFailed);
    expect(migrations.length).toBeGreaterThan(0);
    await withMigrationFixture(source, async (fixture) => {
      diagnostics.setPhase('fixture ready');
      const up = () => diagnostics.run('up', () => fixture.up());
      const down = () => diagnostics.run('down', () => fixture.down());
      const catalog = () => diagnostics.run('catalog', () => fixture.catalog());
      const empty = await catalog();
      await up();
      const applied = await catalog();
      await down();
      expect(await catalog()).toEqual(empty);
      await up();
      expect(await catalog()).toEqual(applied);
      await down();
      diagnostics.setPhase('fixture cleanup');
    });
  });
});
