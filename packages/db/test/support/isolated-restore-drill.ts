import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Pool } from 'pg';
import type { DisposablePostgres } from './disposable-postgres.js';

const COMMAND_TIMEOUT_MS = 30_000;

export interface RestoreDrillMeasurement {
  recoveryPointGapSeconds: number;
  restoreAndVerificationSeconds: number;
  recoveredMarker: string;
  laterMarkerAbsent: true;
  relatedRows: number;
  constraintsVerified: true;
}

function binary(name: string): string {
  const directory = process.env['CTR_TEST_PG_BINDIR'];
  return directory ? join(directory, name) : name;
}

function connectionArgs(pool: Pool): string[] {
  const config = pool.options;
  if (!config.host || !config.port || !config.database || !config.user || !config.password)
    throw new Error('owned PostgreSQL fixture connection details unavailable');
  return [
    '--host',
    String(config.host),
    '--port',
    String(config.port),
    '--username',
    config.user,
    '--dbname',
    config.database,
  ];
}

function run(command: string, args: string[], password: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, PGPASSWORD: password },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.once('error', (error) => finish(error));
    child.once('close', (code, signal) =>
      code === 0
        ? finish()
        : finish(new Error(`${command} failed (${code ?? signal}): ${stderr.trim()}`)),
    );
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      const killTimer = setTimeout(() => child.kill('SIGKILL'), 1000);
      killTimer.unref();
      finish(new Error(`${command} timed out after ${COMMAND_TIMEOUT_MS} ms`));
    }, COMMAND_TIMEOUT_MS);
    timer.unref();
  });
}

async function seed(source: DisposablePostgres): Promise<string> {
  const schema = `"${source.schema}"`;
  await source.worker.query(`
    CREATE TABLE ${schema}.drill_parent (
      id integer PRIMARY KEY,
      label text NOT NULL UNIQUE
    );
    CREATE TABLE ${schema}.drill_child (
      id integer PRIMARY KEY,
      parent_id integer NOT NULL REFERENCES ${schema}.drill_parent(id),
      quantity integer NOT NULL CHECK (quantity > 0)
    );
    CREATE TABLE ${schema}.drill_marker (
      marker text PRIMARY KEY,
      committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
  `);
  await source.worker.query('BEGIN');
  try {
    await source.worker.query(`INSERT INTO ${schema}.drill_parent VALUES (1, 'synthetic-parent')`);
    await source.worker.query(`INSERT INTO ${schema}.drill_child VALUES (10, 1, 3), (11, 1, 5)`);
    await source.worker.query(
      `INSERT INTO ${schema}.drill_marker(marker) VALUES ('recovery-point')`,
    );
    await source.worker.query('COMMIT');
  } catch (error) {
    await source.worker.query('ROLLBACK');
    throw error;
  }
  const marker = await source.worker.query<{ committed_at: Date }>(
    `SELECT committed_at FROM ${schema}.drill_marker WHERE marker = 'recovery-point'`,
  );
  const backupMarker = marker.rows[0]?.committed_at;
  if (!backupMarker) throw new Error('committed recovery marker was not readable');
  return backupMarker.toISOString();
}

export function assertDrillConstraints(
  rows: { table_name: string; constraint_type: string }[],
): void {
  const actual = rows.map((row) => `${row.table_name}:${row.constraint_type}`).sort();
  const expected = [
    'drill_child:c',
    'drill_child:f',
    'drill_child:p',
    'drill_parent:p',
    'drill_parent:u',
  ];
  if (actual.length !== expected.length || actual.some((value, index) => value !== expected[index]))
    throw new Error('required constraints missing after restore');
}

async function verify(
  target: DisposablePostgres,
  sourceSchema: string,
): Promise<{ relatedRows: number }> {
  const schema = `"${sourceSchema}"`;
  const marker = await target.admin.query<{ marker: string }>(
    `SELECT marker FROM ${schema}.drill_marker WHERE marker = 'recovery-point'`,
  );
  if (marker.rowCount !== 1) throw new Error('recovery marker missing after restore');
  const later = await target.admin.query(
    `SELECT 1 FROM ${schema}.drill_marker WHERE marker = 'after-backup'`,
  );
  if (later.rowCount !== 0) throw new Error('post-backup marker unexpectedly restored');
  const related = await target.admin.query<{ count: string }>(`
    SELECT count(*)::text AS count
    FROM ${schema}.drill_child c
    JOIN ${schema}.drill_parent p ON p.id = c.parent_id
    WHERE p.label = 'synthetic-parent'
  `);
  if (related.rows[0]?.count !== '2') throw new Error('related fixture rows did not restore');
  const constraints = await target.admin.query<{ table_name: string; constraint_type: string }>(
    `
    SELECT r.relname AS table_name, c.contype::text AS constraint_type
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
    WHERE n.nspname = $1 AND r.relname IN ('drill_parent', 'drill_child')
      AND c.contype IN ('p', 'u', 'f', 'c')
  `,
    [sourceSchema],
  );
  assertDrillConstraints(constraints.rows);
  return { relatedRows: 2 };
}

export async function runIsolatedRestoreDrill(
  source: DisposablePostgres,
  target: DisposablePostgres,
  options: { backupPath?: string } = {},
): Promise<RestoreDrillMeasurement> {
  const temporary = await mkdtemp(join(tmpdir(), 'ctr-restore-drill-'));
  const backupPath = join(temporary, 'fixture.dump');
  try {
    const backupMarker = await seed(source);
    await run(
      binary('pg_dump'),
      [
        ...connectionArgs(source.worker),
        '--format=custom',
        '--schema',
        source.schema,
        '--file',
        backupPath,
      ],
      String(source.worker.options.password),
    );
    await source.worker.query(
      `INSERT INTO "${source.schema}".drill_marker(marker) VALUES ('after-backup')`,
    );
    const incidentAt = new Date();
    const start = performance.now();
    await run(
      binary('pg_restore'),
      [
        ...connectionArgs(target.admin),
        '--no-owner',
        '--no-privileges',
        options.backupPath ?? backupPath,
      ],
      String(target.admin.options.password),
    );
    const verified = await verify(target, source.schema);
    const restoreAndVerificationSeconds = (performance.now() - start) / 1000;
    const recoveryPointGapSeconds = Math.max(
      0,
      (incidentAt.getTime() - Date.parse(backupMarker)) / 1000,
    );
    return {
      recoveryPointGapSeconds,
      restoreAndVerificationSeconds,
      recoveredMarker: backupMarker,
      laterMarkerAbsent: true,
      relatedRows: verified.relatedRows,
      constraintsVerified: true,
    };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
