import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/index.js';
import { WRITE_PATH_AUDIT } from '../src/idempotency-audit.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const connectionString = process.env['DATABASE_URL'];
const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;
const databaseTestsRequired = Boolean(process.env['DB_TESTS_REQUIRED']);
const ownedDatabase = Boolean(process.env['CTR_FIXTURE_TESTS']) && !hasDatabase;
const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
const schema = `audit_${Math.random().toString(36).slice(2, 10)}`;

if (databaseTestsRequired && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: idempotency audit must not be skipped',
  );
}

let pool: Pool | undefined;
let postgres: DisposablePostgres | undefined;

function indexColumns(definition: string): string[] {
  const match = /\(([^)]*)\)/.exec(definition);
  if (match?.[1] === undefined) {
    return [];
  }
  return match[1]
    .split(',')
    .map((column) => column.trim().replace(/\s+(?:ASC|DESC).*$/i, ''))
    .filter((column) => column.length > 0);
}

function uniqueCovers(definition: string, keyColumns: readonly string[]): boolean {
  const columns = indexColumns(definition);
  return (
    columns.length === keyColumns.length && keyColumns.every((column) => columns.includes(column))
  );
}

function exclusionCovers(definition: string, keyColumns: readonly string[]): boolean {
  return keyColumns.every((column) => new RegExp(`\\b${column}\\b`).test(definition));
}

function preventsMutation(definition: string): boolean {
  return /BEFORE (?:UPDATE OR )?DELETE/i.test(definition);
}

it('identifies fallback retries by list version and member position', () => {
  expect(WRITE_PATH_AUDIT).toContainEqual(
    expect.objectContaining({
      table: 'model_fallback_list_versions',
      mechanism: 'natural_key',
      keyColumns: ['tenant_id', 'id', 'version'],
    }),
  );
  expect(WRITE_PATH_AUDIT).toContainEqual(
    expect.objectContaining({
      table: 'model_fallback_list_members',
      mechanism: 'natural_key',
      keyColumns: ['tenant_id', 'list_id', 'list_version', 'ordinal'],
    }),
  );
});

describe.skipIf(!hasDatabase && !ownedDatabase)('idempotency audit', () => {
  beforeAll(async () => {
    if (ownedDatabase) {
      postgres = await startDisposablePostgres();
      pool = postgres.admin;
    } else {
      pool = new Pool({ connectionString });
    }
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await runMigrations(pool, { directory: migrationsDirectory, schema });
  });

  afterAll(async () => {
    if (pool !== undefined) {
      try {
        await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        if (postgres !== undefined) await postgres.close();
        else await pool.end();
      }
    }
  });

  it('classifies every migrated table exactly once', async () => {
    const result = await pool!.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = $1
          AND table_type = 'BASE TABLE'
          AND table_name <> 'schema_migrations'`,
      [schema],
    );
    const tables = result.rows.map((row) => row.table_name);
    const auditTables = WRITE_PATH_AUDIT.map((entry) => entry.table);

    expect(new Set(auditTables).size).toBe(auditTables.length);
    expect([...auditTables].sort()).toEqual([...tables].sort());
  });

  it('backs every claimed key and append-only path with the final schema', async () => {
    const columns = await pool!.query<{
      table_name: string;
      column_name: string;
      is_nullable: 'YES' | 'NO';
    }>(
      `SELECT table_name, column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = $1`,
      [schema],
    );
    const columnsByTable = new Map<string, Map<string, boolean>>();
    for (const row of columns.rows) {
      const tableColumns = columnsByTable.get(row.table_name) ?? new Map<string, boolean>();
      tableColumns.set(row.column_name, row.is_nullable === 'NO');
      columnsByTable.set(row.table_name, tableColumns);
    }

    const unique = await pool!.query<{ table_name: string; definition: string }>(
      `SELECT relation.relname AS table_name,
              pg_get_indexdef(index_row.indexrelid) AS definition
         FROM pg_index AS index_row
         JOIN pg_class AS relation ON relation.oid = index_row.indrelid
         JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname = $1
          AND index_row.indisunique
          AND index_row.indpred IS NULL`,
      [schema],
    );
    const uniqueByTable = new Map<string, string[]>();
    for (const row of unique.rows) {
      uniqueByTable.set(row.table_name, [
        ...(uniqueByTable.get(row.table_name) ?? []),
        row.definition,
      ]);
    }

    const exclusions = await pool!.query<{ table_name: string; definition: string }>(
      `SELECT relation.relname AS table_name,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint AS con
         JOIN pg_class AS relation ON relation.oid = con.conrelid
         JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname = $1 AND con.contype = 'x'`,
      [schema],
    );
    const exclusionsByTable = new Map<string, string[]>();
    for (const row of exclusions.rows) {
      exclusionsByTable.set(row.table_name, [
        ...(exclusionsByTable.get(row.table_name) ?? []),
        row.definition,
      ]);
    }

    const triggers = await pool!.query<{ table_name: string; definition: string }>(
      `SELECT relation.relname AS table_name,
              pg_get_triggerdef(trg.oid) AS definition
         FROM pg_trigger AS trg
         JOIN pg_class AS relation ON relation.oid = trg.tgrelid
         JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname = $1 AND NOT trg.tgisinternal`,
      [schema],
    );
    const triggersByTable = new Map<string, string[]>();
    for (const row of triggers.rows) {
      triggersByTable.set(row.table_name, [
        ...(triggersByTable.get(row.table_name) ?? []),
        row.definition,
      ]);
    }

    for (const entry of WRITE_PATH_AUDIT) {
      const tableColumns = columnsByTable.get(entry.table);
      expect(tableColumns, `${entry.table} must exist in the final schema`).toBeDefined();
      for (const column of entry.keyColumns) {
        expect(tableColumns?.has(column), `${entry.table} must expose ${column}`).toBe(true);
      }

      if (entry.mechanism === 'idempotency_key') {
        for (const column of entry.keyColumns) {
          expect(
            tableColumns?.get(column),
            `${entry.table}.${column} must be NOT NULL so a retry cannot skip the key`,
          ).toBe(true);
        }
      }

      if (
        entry.mechanism === 'idempotency_key' ||
        entry.mechanism === 'natural_key' ||
        entry.mechanism === 'singleton'
      ) {
        const uniqueDefinitions = uniqueByTable.get(entry.table) ?? [];
        const exclusionDefinitions = exclusionsByTable.get(entry.table) ?? [];
        expect(
          uniqueDefinitions.some((definition) => uniqueCovers(definition, entry.keyColumns)) ||
            exclusionDefinitions.some((definition) =>
              exclusionCovers(definition, entry.keyColumns),
            ),
          `${entry.table} must enforce a unique/exclusion key on ${entry.keyColumns.join(', ')}`,
        ).toBe(true);
      }

      if (entry.mechanism === 'append_only') {
        expect(
          (triggersByTable.get(entry.table) ?? []).some(preventsMutation),
          `${entry.table} must prevent update/delete`,
        ).toBe(true);
      }
    }
  });
});
