import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';
import {
  assertDrillConstraints,
  runIsolatedRestoreDrill,
} from './support/isolated-restore-drill.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);

it('requires the expected constraint types on each restored table', () => {
  const constraints = [
    { table_name: 'drill_parent', constraint_type: 'p' },
    { table_name: 'drill_parent', constraint_type: 'u' },
    { table_name: 'drill_child', constraint_type: 'p' },
    { table_name: 'drill_child', constraint_type: 'f' },
    { table_name: 'drill_child', constraint_type: 'c' },
  ];
  expect(() => assertDrillConstraints(constraints)).not.toThrow();
  expect(() => assertDrillConstraints(constraints.slice(0, 4))).toThrow(
    'required constraints missing after restore',
  );
  expect(() => assertDrillConstraints([...constraints.slice(0, 4), constraints[0]!])).toThrow(
    'required constraints missing after restore',
  );
});

it.skipIf(!enabled)(
  'backs up and verifies an isolated synthetic PostgreSQL recovery point',
  async () => {
    const source = await startDisposablePostgres();
    let target: Awaited<ReturnType<typeof startDisposablePostgres>> | undefined;
    try {
      target = await startDisposablePostgres();
      const measurement = await runIsolatedRestoreDrill(source, target);
      expect(measurement.recoveredMarker).toMatch(/^\d{4}-/);
      expect(measurement.laterMarkerAbsent).toBe(true);
      expect(measurement.relatedRows).toBe(2);
      expect(measurement.constraintsVerified).toBe(true);
      expect(measurement.recoveryPointGapSeconds).toBeGreaterThanOrEqual(0);
      expect(measurement.restoreAndVerificationSeconds).toBeGreaterThan(0);
    } finally {
      if (target) await target.close();
      await source.close();
    }
  },
  120_000,
);

it.skipIf(!enabled)(
  'does not report measurements when the backup is unusable',
  async () => {
    const source = await startDisposablePostgres();
    let target: Awaited<ReturnType<typeof startDisposablePostgres>> | undefined;
    const temporary = await mkdtemp(join(tmpdir(), 'ctr-restore-drill-invalid-'));
    const backupPath = join(temporary, 'invalid.dump');
    try {
      target = await startDisposablePostgres();
      await writeFile(backupPath, 'not a PostgreSQL archive');
      await expect(runIsolatedRestoreDrill(source, target, { backupPath })).rejects.toThrow();
    } finally {
      if (target) await target.close();
      await source.close();
      await rm(temporary, { recursive: true, force: true });
    }
  },
  120_000,
);
