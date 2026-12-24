import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { type FixtureTarget, loadBillingFixtures } from '../../src/fixtures/billing-loader.js';
import { buildBillingFixtureRows, FIXTURE_TABLES } from '../../src/fixtures/billing-scenarios.js';
import { runMigrations } from '../../src/index.js';
import { cleanupSchemas, closePools } from './billing-cleanup.js';

const connectionString = process.env['DATABASE_URL'];
export const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;
// Required database runs must fail rather than silently skip these suites.
if (process.env['DB_TESTS_REQUIRED'] && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: billing fixture tests must not be skipped',
  );
}
const migrationsDirectory = fileURLToPath(new URL('../../migrations', import.meta.url));
export const target: FixtureTarget = 'ci';

/** Each suite owns its pools and schemas; only the reference suite needs a seeded schema. */
export function setupBillingFixtures(seedShared = false) {
  let pool: Pool;
  let shared: string;
  const schemas: string[] = [];
  const pools: Pool[] = [];

  function newPool(max: number, options?: string): Pool {
    const created =
      options === undefined
        ? new Pool({ connectionString, max })
        : new Pool({ connectionString, max, options });
    pools.push(created);
    return created;
  }

  async function migratedSchema(): Promise<string> {
    const schema = `fixtures_${randomBytes(8).toString('hex')}`;
    schemas.push(schema);
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await runMigrations(pool, { directory: migrationsDirectory, schema });
    return schema;
  }

  async function count(schema: string, table: string): Promise<number> {
    const result = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "${schema}"."${table}"`,
    );
    return result.rows[0]?.n ?? -1;
  }

  async function snapshot(schema: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const table of FIXTURE_TABLES) {
      counts[table] = await count(schema, table);
    }
    return counts;
  }

  /** Exact JSON of every row of a table that belongs to one tenant, for before/after checks. */
  async function tenantRows(schema: string, tenantId: string): Promise<string> {
    const parts: string[] = [];
    for (const table of [
      'tenants',
      'organizations',
      'billing_accounts',
      'billing_channels',
      'subscriptions',
      'entitlements',
      'usage_ledger_accounts',
      'usage_reservations',
      'usage_events',
      'usage_settlements',
    ]) {
      const column = table === 'tenants' ? 'id' : 'tenant_id';
      const result = await pool.query<{ json: string | null }>(
        `SELECT json_agg(x ORDER BY x.id)::text AS json FROM "${schema}"."${table}" x WHERE x.${column} = $1`,
        [tenantId],
      );
      parts.push(`${table}=${result.rows[0]?.json ?? ''}`);
    }
    return parts.join('\n');
  }

  async function tenantId(schema: string, slug: string): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `SELECT id FROM "${schema}".tenants WHERE slug = $1`,
      [slug],
    );
    return result.rows[0]?.id ?? '';
  }

  async function accountId(schema: string, slug: string): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `SELECT a.id FROM "${schema}".usage_ledger_accounts a
         JOIN "${schema}".tenants t ON t.id = a.tenant_id WHERE t.slug = $1`,
      [slug],
    );
    return result.rows[0]?.id ?? '';
  }

  /** Runtime-style consumption: admit, record usage and settle through the schema's own triggers. */
  async function consume(
    schema: string,
    slug: string,
    key: string,
    units: number,
    micros: number,
    settle: boolean,
  ): Promise<string> {
    const account = await accountId(schema, slug);
    const tenant = await tenantId(schema, slug);
    const reservation = await pool.query<{ id: string }>(
      `SELECT "${schema}".reserve_usage($1, $2, NULL, $3, $4, $5)::text AS id`,
      [tenant, account, key, units, micros],
    );
    const reservationId = reservation.rows[0]?.id ?? '';
    if (settle) {
      await pool.query(
        `INSERT INTO "${schema}".usage_events (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
         VALUES ($1, $2, 'model', $3, $4, $5)`,
        [tenant, reservationId, units, micros, `${key}:event`],
      );
      await pool.query(
        `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency) VALUES ($1, $2, 'USD')`,
        [tenant, reservationId],
      );
    }
    return reservationId;
  }

  async function effective(slug: string, at: string): Promise<Record<string, number>> {
    const result = await pool.query<{ key: string; limit: number }>(
      `SELECT e.key, (e.value->>'limit')::int AS limit
         FROM "${shared}".entitlements e
         JOIN "${shared}".tenants t ON t.id = e.tenant_id
        WHERE t.slug = $1 AND e.effective_from <= $2
          AND (e.effective_to IS NULL OR e.effective_to > $2)`,
      [slug, at],
    );
    return Object.fromEntries(result.rows.map((row) => [row.key, row.limit]));
  }

  async function statusAt(slug: string, at: string) {
    return (
      await pool.query<{ status: string; code: string }>(
        `SELECT s.status, p.code
           FROM "${shared}".subscriptions s
           JOIN "${shared}".tenants t ON t.id = s.tenant_id
           JOIN "${shared}".plans p ON p.id = s.plan_id
          WHERE t.slug = $1 AND s.effective_from <= $2
            AND (s.effective_to IS NULL OR s.effective_to > $2)`,
        [slug, at],
      )
    ).rows;
  }

  beforeAll(async () => {
    pool = newPool(4);
    if (seedShared) {
      shared = await migratedSchema();
      const first = await loadBillingFixtures(pool, { target, schema: shared });
      expect(first.rowsInserted).toBe(buildBillingFixtureRows().length);
    }
  });

  afterEach(async () => {
    await cleanupSchemas(pool, schemas, shared);
  });

  afterAll(async () => {
    const errors: unknown[] = [];
    try {
      await cleanupSchemas(pool, schemas);
    } catch (error) {
      errors.push(error);
    }
    try {
      await closePools(pools);
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, 'Billing fixture teardown failed');
  });

  return {
    get pool() {
      return pool;
    },
    get shared() {
      return shared;
    },
    schemas,
    newPool,
    migratedSchema,
    count,
    snapshot,
    tenantRows,
    tenantId,
    accountId,
    consume,
    effective,
    statusAt,
  };
}
