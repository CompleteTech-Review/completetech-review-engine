import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BillingFixtureError,
  type FixtureTarget,
  loadBillingFixtures,
} from '../src/fixtures/billing-loader.js';
import {
  buildBillingFixtureRows,
  FIXTURE_SCENARIOS,
  FIXTURE_TABLES,
  FIXTURE_TIMELINE,
  fixtureSlug,
} from '../src/fixtures/billing-scenarios.js';
import { runMigrations } from '../src/index.js';

const connectionString = process.env['DATABASE_URL'];
const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;
// The dedicated database CI job sets DB_TESTS_REQUIRED so a missing DATABASE_URL fails
// loudly instead of silently skipping these tests behind the required database check.
const databaseTestsRequired = Boolean(process.env['DB_TESTS_REQUIRED']);
const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));

if (databaseTestsRequired && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: billing fixture tests must not be skipped',
  );
}

// The reference instant is fixed, not the wall clock, so entitlement expectations are stable.
const AT_USAGE = FIXTURE_TIMELINE.usageAt;
const AT_CURRENT = '2026-11-10T00:00:00.000Z';
const AT_AFTER_CHANGE = '2026-12-02T00:00:00.000Z';

describe.skipIf(!hasDatabase)('billing fixtures against PostgreSQL', () => {
  let pool: Pool;
  let shared: string;
  const schemas: string[] = [];
  const pools: Pool[] = [];
  const target: FixtureTarget = 'ci';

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

  beforeAll(async () => {
    pool = new Pool({ connectionString, max: 4 });
    pools.push(pool);
    shared = await migratedSchema();
    const first = await loadBillingFixtures(pool, { target, schema: shared });
    expect(first.rowsInserted).toBe(buildBillingFixtureRows().length);
  });

  afterAll(async () => {
    for (const schema of schemas) {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
    for (const extra of pools) {
      await extra.end();
    }
  });

  it('loads every owned row for all five scenarios into a migrated schema', async () => {
    const rows = buildBillingFixtureRows();
    for (const table of FIXTURE_TABLES) {
      const expected = rows.filter((row) => row.table === table).length;
      expect(await count(shared, table), table).toBe(expected);
    }
    expect(FIXTURE_SCENARIOS).toHaveLength(5);
  });

  it('gives each fixture tenant one open authoritative disabled channel and no live channel', async () => {
    const result = await pool.query<{
      slug: string;
      channels: number;
      open_disabled: number;
    }>(
      `SELECT t.slug,
              count(c.id)::int AS channels,
              count(c.id) FILTER (
                WHERE c.authoritative AND c.effective_to IS NULL AND c.channel = 'disabled'
              )::int AS open_disabled
         FROM "${shared}".tenants t
         LEFT JOIN "${shared}".billing_channels c ON c.tenant_id = t.id
        WHERE t.slug LIKE 'ctr-fixture-%'
        GROUP BY t.slug`,
    );
    expect(result.rows).toHaveLength(5);
    for (const row of result.rows) {
      expect(row, row.slug).toMatchObject({ channels: 1, open_disabled: 1 });
    }

    const plans = await pool.query<{
      is_public: boolean;
      monthly_price_cents: number;
      annual: unknown;
    }>(
      `SELECT is_public, monthly_price_cents, annual_price_cents AS annual FROM "${shared}".plans`,
    );
    expect(plans.rows).toHaveLength(2);
    for (const plan of plans.rows) {
      expect(plan).toMatchObject({ is_public: false, monthly_price_cents: 0, annual: null });
    }
  });

  it('joins every entitlement to a subscription, billing account and tenant that agree', async () => {
    const result = await pool.query<{ joined: number; total: number }>(
      `SELECT count(*) FILTER (
                WHERE s.id IS NOT NULL AND a.id = s.billing_account_id
                  AND s.tenant_id = e.tenant_id AND a.tenant_id = e.tenant_id
              )::int AS joined,
              count(*)::int AS total
         FROM "${shared}".entitlements e
         LEFT JOIN "${shared}".subscriptions s
           ON s.id = e.subscription_id AND s.tenant_id = e.tenant_id
         JOIN "${shared}".billing_accounts a ON a.id = e.billing_account_id`,
    );
    expect(result.rows[0]).toMatchObject({ joined: 12, total: 12 });
  });

  it('resolves effective-dated plans and entitlements per scenario at fixed instants', async () => {
    expect(await effective(fixtureSlug('paid'), AT_USAGE)).toEqual({
      review_units_per_period: 500,
      repository_limit: 25,
    });
    expect(await effective(fixtureSlug('free'), AT_USAGE)).toEqual({
      review_units_per_period: 10,
      repository_limit: 1,
    });
    expect(await effective(fixtureSlug('trial'), AT_USAGE)).toEqual({
      review_units_per_period: 50,
      repository_limit: 3,
    });
    // The trial window is half-open: it has ended at its end instant.
    expect(await effective(fixtureSlug('trial'), FIXTURE_TIMELINE.trialEnd)).toEqual({});
    expect(await effective(fixtureSlug('cancelled'), AT_USAGE)).toEqual({
      review_units_per_period: 25,
      repository_limit: 5,
    });
    expect(await effective(fixtureSlug('cancelled'), AT_CURRENT)).toEqual({});

    // A pending change keeps the free limits until the change instant, then the paid ones.
    const pending = fixtureSlug('pending-change');
    expect(await effective(pending, AT_USAGE)).toEqual({
      review_units_per_period: 10,
      repository_limit: 1,
    });
    expect(await effective(pending, FIXTURE_TIMELINE.pendingChangeAt)).toEqual({
      review_units_per_period: 500,
      repository_limit: 25,
    });
    expect(await effective(pending, AT_AFTER_CHANGE)).toEqual({
      review_units_per_period: 500,
      repository_limit: 25,
    });
  });

  it('reports the subscription status and plan in force at the reference instant', async () => {
    const statusAt = async (slug: string, at: string) =>
      (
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

    expect(await statusAt(fixtureSlug('trial'), AT_CURRENT)).toEqual([
      { status: 'trialing', code: 'ctr-fixture-paid' },
    ]);
    expect(await statusAt(fixtureSlug('cancelled'), AT_CURRENT)).toEqual([]);
    expect(await statusAt(fixtureSlug('pending-change'), AT_CURRENT)).toEqual([
      { status: 'active', code: 'ctr-fixture-free' },
    ]);
    expect(await statusAt(fixtureSlug('pending-change'), AT_AFTER_CHANGE)).toEqual([
      { status: 'pending_change', code: 'ctr-fixture-paid' },
    ]);
  });

  it('reconciles usage: balances equal the grant less settled usage, and events fit their reservations', async () => {
    for (const scenario of FIXTURE_SCENARIOS) {
      const slug = fixtureSlug(scenario.key);
      const ledger = await pool.query<{ balance: string; micros: string; open: string }>(
        `SELECT a.review_unit_balance::text AS balance,
                a.monetary_balance_micros::text AS micros,
                COALESCE((
                  SELECT sum(r.reserved_units) FROM "${shared}".usage_reservations r
                   WHERE r.account_id = a.id AND r.status = 'reserved'
                ), 0)::text AS open
           FROM "${shared}".usage_ledger_accounts a
           JOIN "${shared}".tenants t ON t.id = a.tenant_id
          WHERE t.slug = $1`,
        [slug],
      );
      const settledUnits = scenario.reservations
        .filter((r) => r.settled)
        .flatMap((r) => r.events)
        .reduce((sum, event) => sum + event.units, 0);
      const settledMicros = scenario.reservations
        .filter((r) => r.settled)
        .flatMap((r) => r.events)
        .reduce((sum, event) => sum + event.costMicros, 0);
      expect(ledger.rows[0], slug).toMatchObject({
        balance: `${scenario.grantedUnits - settledUnits}.0000`,
        micros: String(scenario.grantedMicros - settledMicros),
      });
    }

    // Every settlement agrees with its events, and released = requested - used.
    const settlements = await pool.query<{
      ok: boolean;
      settled_units: string;
      released_units: string;
      requested_units: string;
    }>(
      `SELECT (s.settled_units = COALESCE(e.used, 0)
               AND s.released_units = r.requested_units - COALESCE(e.used, 0)
               AND s.currency = a.currency) AS ok,
              s.settled_units::text, s.released_units::text, r.requested_units::text AS requested_units
         FROM "${shared}".usage_settlements s
         JOIN "${shared}".usage_reservations r ON r.id = s.reservation_id AND r.tenant_id = s.tenant_id
         JOIN "${shared}".usage_ledger_accounts a ON a.id = r.account_id
         LEFT JOIN (
           SELECT reservation_id, sum(units) AS used
             FROM "${shared}".usage_events GROUP BY reservation_id
         ) e ON e.reservation_id = r.id`,
    );
    expect(settlements.rows).toHaveLength(5);
    expect(settlements.rows.every((row) => row.ok)).toBe(true);

    // The paid tenant keeps one in-flight reservation: it is open, unsettled and counted.
    const open = await pool.query<{ status: string; settlements: number }>(
      `SELECT r.status, (SELECT count(*)::int FROM "${shared}".usage_settlements s WHERE s.reservation_id = r.id) AS settlements
         FROM "${shared}".usage_reservations r
         JOIN "${shared}".tenants t ON t.id = r.tenant_id
        WHERE t.slug = $1 AND r.status = 'reserved'`,
      [fixtureSlug('paid')],
    );
    expect(open.rows).toEqual([{ status: 'reserved', settlements: 0 }]);
    const available = await pool.query<{ available: string }>(
      `SELECT (a.review_unit_balance - COALESCE(sum(r.reserved_units), 0) - a.safety_reserve_units)::text AS available
         FROM "${shared}".usage_ledger_accounts a
         JOIN "${shared}".tenants t ON t.id = a.tenant_id
         LEFT JOIN "${shared}".usage_reservations r ON r.account_id = a.id AND r.status = 'reserved'
        WHERE t.slug = $1
        GROUP BY a.review_unit_balance, a.safety_reserve_units`,
      [fixtureSlug('paid')],
    );
    expect(available.rows[0]?.available).toBe('479.0000');
  });

  it('is a no-op when repeated: nothing is inserted, updated or deleted', async () => {
    const before = await snapshot(shared);
    const balances = await pool.query<{ json: string }>(
      `SELECT json_agg(a.* ORDER BY a.id)::text AS json FROM "${shared}".usage_ledger_accounts a`,
    );
    const again = await loadBillingFixtures(pool, { target, schema: shared });
    expect(again.rowsInserted).toBe(0);
    expect(again.rowsVerified).toBe(buildBillingFixtureRows().length);
    expect(await snapshot(shared)).toEqual(before);
    const balancesAfter = await pool.query<{ json: string }>(
      `SELECT json_agg(a.* ORDER BY a.id)::text AS json FROM "${shared}".usage_ledger_accounts a`,
    );
    expect(balancesAfter.rows[0]?.json).toBe(balances.rows[0]?.json);
  });

  it('lets concurrent loaders converge: every owned row is inserted exactly once', async () => {
    const schema = await migratedSchema();
    const loaders = [0, 1, 2].map(() => {
      const loaderPool = new Pool({ connectionString, max: 1 });
      pools.push(loaderPool);
      return loaderPool;
    });
    const results = await Promise.all(
      loaders.map((loaderPool) => loadBillingFixtures(loaderPool, { target, schema })),
    );
    const inserted = results.reduce((sum, result) => sum + result.rowsInserted, 0);
    expect(inserted).toBe(buildBillingFixtureRows().length);
    for (const result of results) {
      expect(result.rowsVerified).toBe(buildBillingFixtureRows().length);
    }
    expect(await snapshot(schema)).toEqual(await snapshot(shared));
  });

  it('refuses a nonfixture tenant holding a fixture slug and writes nothing else', async () => {
    const schema = await migratedSchema();
    await pool.query(`INSERT INTO "${schema}".tenants (slug, name) VALUES ($1, 'Customer')`, [
      fixtureSlug('paid'),
    ]);
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toBeInstanceOf(
      BillingFixtureError,
    );
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(/nonfixture/);

    expect(await count(schema, 'tenants')).toBe(1);
    expect(await count(schema, 'plans')).toBe(0);
    expect(await count(schema, 'usage_settlements')).toBe(0);
    const customer = await pool.query<{ name: string }>(
      `SELECT name FROM "${schema}".tenants WHERE slug = $1`,
      [fixtureSlug('paid')],
    );
    expect(customer.rows[0]?.name).toBe('Customer');
  });

  it('refuses a nonfixture plan holding a fixture code and leaves it unchanged', async () => {
    const schema = await migratedSchema();
    await pool.query(
      `INSERT INTO "${schema}".plans (code, name, tier, is_public)
       VALUES ('ctr-fixture-free', 'Customer plan', 'free', true)`,
    );
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(/nonfixture/);
    expect(await count(schema, 'plans')).toBe(1);
    expect(await count(schema, 'tenants')).toBe(0);
    const plan = await pool.query<{ name: string; is_public: boolean }>(
      `SELECT name, is_public FROM "${schema}".plans`,
    );
    expect(plan.rows).toEqual([{ name: 'Customer plan', is_public: true }]);
  });

  it('refuses a foreign row under a fixture tenant and does not remove it', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    const before = await count(schema, 'subscriptions');
    await pool.query(
      `INSERT INTO "${schema}".subscriptions
         (tenant_id, billing_account_id, plan_id, status, current_period_start, idempotency_key)
       SELECT a.tenant_id, a.id, p.id, 'active', now(), 'customer:extra'
         FROM "${schema}".billing_accounts a
         JOIN "${schema}".tenants t ON t.id = a.tenant_id
         JOIN "${schema}".plans p ON p.code = 'ctr-fixture-paid'
        WHERE t.slug = $1`,
      [fixtureSlug('paid')],
    );
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(/nonfixture/);
    expect(await count(schema, 'subscriptions')).toBe(before + 1);
  });

  it('refuses to overwrite drifted fixture data and reports the mismatch', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    await pool.query(
      `UPDATE "${schema}".entitlements e
          SET value = '{"limit": 9999}'::jsonb
         FROM "${schema}".tenants t
        WHERE t.id = e.tenant_id AND t.slug = $1 AND e.key = 'review_units_per_period'`,
      [fixtureSlug('paid')],
    );
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /differs from its definition/,
    );
    const value = await pool.query<{ limit: number }>(
      `SELECT (e.value->>'limit')::int AS limit FROM "${schema}".entitlements e
         JOIN "${schema}".tenants t ON t.id = e.tenant_id
        WHERE t.slug = $1 AND e.key = 'review_units_per_period'`,
      [fixtureSlug('paid')],
    );
    expect(value.rows[0]?.limit).toBe(9999);
  });

  it('rolls the whole load back when a write fails midway, then loads cleanly once fixed', async () => {
    const schema = await migratedSchema();
    // A test-only trigger in this disposable schema fails the trial settlement, after the
    // plans, tenants, accounts, subscriptions, entitlements, reservations and events exist.
    await pool.query(`
      CREATE FUNCTION "${schema}".fail_trial_settlement() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.details->>'scenario' = 'trial' THEN
          RAISE EXCEPTION 'injected settlement failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER fail_trial_settlement BEFORE INSERT ON "${schema}".usage_settlements
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_trial_settlement();
    `);
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /rolled back: injected settlement failure/,
    );
    for (const table of FIXTURE_TABLES) {
      expect(await count(schema, table), table).toBe(0);
    }

    await pool.query(`DROP TRIGGER fail_trial_settlement ON "${schema}".usage_settlements`);
    const retry = await loadBillingFixtures(pool, { target, schema });
    expect(retry.rowsInserted).toBe(buildBillingFixtureRows().length);
  });

  it('rolls back everything when an inserted row fails its own verification', async () => {
    const schema = await migratedSchema();
    // Every write succeeds; a test-only trigger renames each tenant as it is inserted, so
    // only the post-write verification can catch it. Nothing may stay committed.
    await pool.query(`
      CREATE FUNCTION "${schema}".rename_tenant() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        NEW.name := 'Renamed by trigger';
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER rename_tenant BEFORE INSERT ON "${schema}".tenants
        FOR EACH ROW EXECUTE FUNCTION "${schema}".rename_tenant();
    `);
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /differs from its definition/,
    );
    for (const table of FIXTURE_TABLES) {
      expect(await count(schema, table), table).toBe(0);
    }

    await pool.query(`DROP TRIGGER rename_tenant ON "${schema}".tenants`);
    const retry = await loadBillingFixtures(pool, { target, schema });
    expect(retry.rowsInserted).toBe(buildBillingFixtureRows().length);
  });

  it('refuses an unknown target before writing anything', async () => {
    const schema = await migratedSchema();
    await expect(
      loadBillingFixtures(pool, { target: 'production' as FixtureTarget, schema }),
    ).rejects.toThrow(/fixture target must be one of/);
    expect(await count(schema, 'plans')).toBe(0);
  });

  it('refuses an invalid schema identifier without touching the database', async () => {
    await expect(
      loadBillingFixtures(pool, { target, schema: 'public"; DROP SCHEMA public; --' }),
    ).rejects.toThrow(/valid identifier/);
  });

  it('refuses a schema that is not migrated, creating no tables', async () => {
    const schema = `unmigrated_${randomBytes(4).toString('hex')}`;
    schemas.push(schema);
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /is not migrated: missing/,
    );
    const tables = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = $1`,
      [schema],
    );
    expect(tables.rows[0]?.n).toBe(0);
  });
});
