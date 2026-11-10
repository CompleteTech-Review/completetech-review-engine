import type { Pool, PoolClient } from 'pg';
import {
  buildBillingFixtureRows,
  FIXTURE_SCENARIOS,
  FIXTURE_TABLES,
  type FixtureRow,
  type FixtureTable,
} from './billing-scenarios.js';

export const FIXTURE_TARGETS = ['development', 'ci'] as const;
export type FixtureTarget = (typeof FIXTURE_TARGETS)[number];

// Serializes fixture loads with each other. The migration runner uses 8675309.
const FIXTURE_LOCK = 8_675_310;
const SCHEMA_PATTERN = /^[a-z_][a-z0-9_]*$/;

export class BillingFixtureError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BillingFixtureError';
  }
}

export interface LoadBillingFixturesOptions {
  /** Declares the environment the caller believes it is loading. Required; no default. */
  readonly target: FixtureTarget;
  /** Schema that already holds the migrated tables. Defaults to `public`. */
  readonly schema?: string;
}

export interface LoadBillingFixturesResult {
  readonly schema: string;
  readonly target: FixtureTarget;
  readonly scenarios: number;
  /** Rows written by this call. Zero means every owned row was already present. */
  readonly rowsInserted: number;
  /** Owned rows checked against their definition after the writes. */
  readonly rowsVerified: number;
}

/**
 * Load the synthetic billing scenarios into a migrated database.
 *
 * All rows are written in one transaction under a transaction-scoped advisory lock, so
 * concurrent loaders serialize and the second one finds the rows already present. Before
 * any write, the loader refuses if a nonfixture row already holds a fixture slug, plan
 * code or fixture tenant. After the writes, every owned row must match its definition.
 * Any mismatch rolls the whole load back. Nothing is updated or deleted, so a re-run is a
 * no-op and drift is reported rather than overwritten. Usage events and settlements are
 * append-only in the schema, so no cleanup path exists or is needed.
 */
export async function loadBillingFixtures(
  pool: Pool,
  options: LoadBillingFixturesOptions,
): Promise<LoadBillingFixturesResult> {
  if (!(FIXTURE_TARGETS as readonly string[]).includes(options.target)) {
    throw new BillingFixtureError(`fixture target must be one of: ${FIXTURE_TARGETS.join(', ')}`);
  }
  const schema = options.schema ?? 'public';
  if (!SCHEMA_PATTERN.test(schema)) {
    throw new BillingFixtureError('schema name is not a valid identifier');
  }

  const rows = buildBillingFixtureRows();
  const client = await pool.connect();
  let discard = false;
  try {
    let counts: { rowsInserted: number; rowsVerified: number };
    try {
      await client.query('BEGIN');
      counts = await writeFixtureRows(client, schema, rows);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {
        // A connection that cannot roll back must not return to the pool.
        discard = true;
      });
      if (error instanceof BillingFixtureError) {
        throw error;
      }
      throw new BillingFixtureError(
        `billing fixture load was rolled back: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    return {
      schema,
      target: options.target,
      scenarios: FIXTURE_SCENARIOS.length,
      ...counts,
    };
  } finally {
    client.release(discard);
  }
}

async function writeFixtureRows(
  client: PoolClient,
  schema: string,
  rows: readonly FixtureRow[],
): Promise<{ rowsInserted: number; rowsVerified: number }> {
  await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [FIXTURE_LOCK]);
  await assertMigratedSchema(client, schema);
  await assertNoForeignRows(client, schema, rows);

  let rowsInserted = 0;
  for (const row of rows) {
    const found = await client.query(`SELECT 1 FROM ${qualify(schema, row.table)} WHERE id = $1`, [
      row.id,
    ]);
    if (found.rowCount === 0) {
      await insertRow(client, schema, row);
      rowsInserted += 1;
    }
  }
  for (const row of rows) {
    await verifyRow(client, schema, row);
  }
  return { rowsInserted, rowsVerified: rows.length };
}

async function assertMigratedSchema(client: PoolClient, schema: string): Promise<void> {
  const result = await client.query<{ relname: string }>(
    `SELECT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname = ANY($2::text[])`,
    [schema, [...FIXTURE_TABLES]],
  );
  const present = new Set(result.rows.map((row) => row.relname));
  const missing = FIXTURE_TABLES.filter((table) => !present.has(table));
  if (missing.length > 0) {
    throw new BillingFixtureError(
      `schema ${schema} is not migrated: missing ${missing.join(', ')}`,
    );
  }
}

/**
 * Preflight: nothing nonfixture may occupy a fixture natural key or sit under a fixture
 * tenant. Runs after the advisory lock, before any write.
 */
async function assertNoForeignRows(
  client: PoolClient,
  schema: string,
  rows: readonly FixtureRow[],
): Promise<void> {
  const idsOf = (table: FixtureTable): string[] =>
    rows.filter((row) => row.table === table).map((row) => row.id);
  const tenantIds = idsOf('tenants');
  const guards: readonly {
    table: FixtureTable;
    column: string;
    cast: 'text' | 'uuid';
    values: readonly string[];
    ids: readonly string[];
  }[] = [
    {
      table: 'plans',
      column: 'code',
      cast: 'text',
      values: rows.filter((row) => row.table === 'plans').map((row) => String(row.insert['code'])),
      ids: idsOf('plans'),
    },
    {
      table: 'tenants',
      column: 'slug',
      cast: 'text',
      values: rows
        .filter((row) => row.table === 'tenants')
        .map((row) => String(row.insert['slug'])),
      ids: tenantIds,
    },
    ...FIXTURE_TABLES.filter((table) => table !== 'plans' && table !== 'tenants').map((table) => ({
      table,
      column: 'tenant_id',
      cast: 'uuid' as const,
      values: tenantIds,
      ids: idsOf(table),
    })),
  ];

  for (const guard of guards) {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM ${qualify(schema, guard.table)}
        WHERE ${quote(guard.column)} = ANY($1::${guard.cast}[])
          AND NOT (id = ANY($2::uuid[]))`,
      [guard.values, guard.ids],
    );
    if ((result.rows[0]?.n ?? 0) > 0) {
      throw new BillingFixtureError(
        `${guard.table} already holds nonfixture data in the fixture namespace; refusing to overwrite it`,
      );
    }
  }
}

async function insertRow(client: PoolClient, schema: string, row: FixtureRow): Promise<void> {
  const columns = Object.keys(row.insert);
  const allColumns = ['id', ...columns];
  await client.query(
    `INSERT INTO ${qualify(schema, row.table)} (${allColumns.map(quote).join(', ')})
     VALUES (${allColumns.map((_, index) => `$${index + 1}`).join(', ')})`,
    [row.id, ...columns.map((column) => row.insert[column] ?? null)],
  );
}

async function verifyRow(client: PoolClient, schema: string, row: FixtureRow): Promise<void> {
  const columns = Object.keys(row.expect);
  const predicate = columns
    .map((column, index) => `${quote(column)} IS NOT DISTINCT FROM $${index + 2}`)
    .join(' AND ');
  const result = await client.query<{ ok: boolean | null }>(
    `SELECT (${predicate}) AS ok FROM ${qualify(schema, row.table)} WHERE id = $1`,
    [row.id, ...columns.map((column) => row.expect[column] ?? null)],
  );
  if (result.rows[0]?.ok !== true) {
    throw new BillingFixtureError(
      `owned fixture row in ${row.table} is missing or differs from its definition; refusing to overwrite it`,
    );
  }
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function qualify(schema: string, table: string): string {
  return `${quote(schema)}.${quote(table)}`;
}
