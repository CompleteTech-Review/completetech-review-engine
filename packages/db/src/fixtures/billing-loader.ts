import type { Pool, PoolClient } from 'pg';
import {
  buildBillingFixtureRows,
  FIXTURE_KEY_PREFIX,
  FIXTURE_SCENARIOS,
  FIXTURE_TABLES,
  type FixtureRow,
  type FixtureTable,
  fixtureSlug,
} from './billing-scenarios.js';

export const FIXTURE_TARGETS = ['development', 'ci'] as const;
export type FixtureTarget = (typeof FIXTURE_TARGETS)[number];

// Serializes fixture loads with each other. The migration runner uses 8675309.
const FIXTURE_LOCK = 8_675_310;
const SCHEMA_PATTERN = /^[a-z_][a-z0-9_]*$/;
const FIXTURE_KEY_SCHEME = 'ctr-fixture:';

// Tables whose rows carry fixture idempotency keys. Only the keys are probed here.
const KEYED_TABLES: readonly FixtureTable[] = [
  'billing_channels',
  'subscriptions',
  'usage_reservations',
  'usage_events',
];

export class BillingFixtureError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BillingFixtureError';
  }
}

export interface LoadBillingFixturesOptions {
  /** Declares the environment the caller expects. Required; there is no default. */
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
  /** Owned rows checked after the writes. */
  readonly rowsVerified: number;
}

/**
 * Load the synthetic billing scenarios into a migrated database.
 *
 * The load runs in one `READ COMMITTED` transaction under a transaction-scoped advisory
 * lock. Explicit isolation keeps concurrent loaders correct even when the server or role
 * defaults to a stricter level: each statement after the lock sees the winner's commit.
 *
 * Before any write, the loader refuses if another fixture version occupies the namespace,
 * if a nonfixture configuration row (plan, tenant, account, channel, subscription or
 * entitlement) holds a fixture key or sits under a fixture tenant, or if a nonfixture usage
 * row carries a fixture idempotency key. Runtime usage activity under a fixture tenant is
 * accepted: runtime reservations, events and settlements are consumption, not conflicts.
 *
 * After the writes, each owned row must keep its identity and terms, and each owned ledger
 * account's balance must equal its grant less every settlement recorded against it, runtime
 * settlements included. Each owned fixture reservation's status must agree with whether a
 * settlement exists. Runtime reservations are preserved but not individually audited, and
 * `closed_at` is trigger-assigned and not checked. Any mismatch rolls the whole load back.
 * Nothing is updated or deleted.
 *
 * Targeting (loopback hosts, NODE_ENV) is enforced by the CLI only (`load-args.ts`). This
 * function trusts the Pool it is given, so programmatic callers own their targeting.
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
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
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
  await assertNoOtherFixtureVersion(client, schema, rows);
  await assertNoForeignConfiguration(client, schema, rows);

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
 * Refuse a namespace that holds rows from another fixture version. Those rows keep their
 * old identifiers and keys, so the loader cannot adopt them. It also cannot delete them:
 * the message names the reset that clears a local database.
 */
async function assertNoOtherFixtureVersion(
  client: PoolClient,
  schema: string,
  rows: readonly FixtureRow[],
): Promise<void> {
  const tenantIds = rows.filter((row) => row.table === 'tenants').map((row) => row.id);
  const slugs = FIXTURE_SCENARIOS.map((scenario) => fixtureSlug(scenario.key));
  for (const table of KEYED_TABLES) {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM ${qualify(schema, table)} x
        WHERE starts_with(x.idempotency_key, $1)
          AND NOT starts_with(x.idempotency_key, $2)
          AND (
            x.tenant_id = ANY($3::uuid[])
            OR x.tenant_id IN (SELECT t.id FROM ${qualify(schema, 'tenants')} t WHERE t.slug = ANY($4::text[]))
          )`,
      [FIXTURE_KEY_SCHEME, FIXTURE_KEY_PREFIX, tenantIds, slugs],
    );
    if ((result.rows[0]?.n ?? 0) > 0) {
      throw new BillingFixtureError(
        `${table} holds fixture rows from another fixture version (not ${FIXTURE_KEY_PREFIX}). ` +
          'The loader does not delete or overwrite them. To clear a local database, run ' +
          'pnpm dev:infra:reset (this deletes its volumes), then rerun pnpm seed.',
      );
    }
  }
}

/**
 * Preflight for configuration. Plans and tenants are matched on their natural keys. Billing
 * accounts, channels, subscriptions, entitlements and the ledger account are matched by
 * tenant: any row under a fixture tenant that the fixture does not own is a conflict. Usage
 * rows are not matched by tenant, since runtime activity legitimately lands there. A
 * nonfixture usage row that carries a fixture idempotency key is still refused.
 */
async function assertNoForeignConfiguration(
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
    ...(
      [
        'billing_accounts',
        'billing_channels',
        'subscriptions',
        'entitlements',
        'usage_ledger_accounts',
      ] as const
    ).map((table) => ({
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

  for (const table of ['usage_reservations', 'usage_events'] as const) {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM ${qualify(schema, table)}
        WHERE starts_with(idempotency_key, $1)
          AND NOT (id = ANY($2::uuid[]))`,
      [FIXTURE_KEY_PREFIX, idsOf(table)],
    );
    if ((result.rows[0]?.n ?? 0) > 0) {
      throw new BillingFixtureError(
        `${table} uses fixture idempotency keys for rows the fixture does not own; refusing to overwrite it`,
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

/**
 * Verify one owned row: its identity and terms exactly, then its invariant. A missing row
 * or any difference is a conflict, so drift is reported and never overwritten.
 */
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
    throw drift(row);
  }

  const invariant = row.invariant;
  if (invariant?.kind === 'ledger-balance') {
    const balance = await client.query<{ ok: boolean | null }>(
      `SELECT (a.review_unit_balance = $2::numeric - COALESCE(s.units, 0)
               AND a.monetary_balance_micros = $3::numeric - COALESCE(s.micros, 0)) AS ok
         FROM ${qualify(schema, 'usage_ledger_accounts')} a
         LEFT JOIN (
           SELECT r.account_id,
                  sum(st.settled_units) AS units,
                  sum(st.settled_cost_micros) AS micros
             FROM ${qualify(schema, 'usage_settlements')} st
             JOIN ${qualify(schema, 'usage_reservations')} r
               ON r.id = st.reservation_id AND r.tenant_id = st.tenant_id
            GROUP BY r.account_id
         ) s ON s.account_id = a.id
        WHERE a.id = $1`,
      [row.id, invariant.grantedUnits, invariant.grantedMicros],
    );
    if (balance.rows[0]?.ok !== true) {
      throw drift(row, 'balance does not equal the grant less recorded settlements');
    }
  }
  if (invariant?.kind === 'settlement-matches-status') {
    const status = await client.query<{ ok: boolean | null }>(
      `SELECT ((r.status = 'settled') = EXISTS (
                SELECT 1 FROM ${qualify(schema, 'usage_settlements')} st WHERE st.reservation_id = r.id
              )) AS ok
         FROM ${qualify(schema, 'usage_reservations')} r
        WHERE r.id = $1`,
      [row.id],
    );
    if (status.rows[0]?.ok !== true) {
      throw drift(row, 'status does not agree with the settlement record');
    }
  }
}

function drift(row: FixtureRow, detail?: string): BillingFixtureError {
  const reason = detail === undefined ? 'is missing or differs from its definition' : detail;
  return new BillingFixtureError(
    `owned fixture row in ${row.table} ${reason}; refusing to overwrite it`,
  );
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function qualify(schema: string, table: string): string {
  return `${quote(schema)}.${quote(table)}`;
}
