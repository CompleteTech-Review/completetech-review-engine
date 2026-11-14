import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
  fixtureId,
  fixtureSlug,
} from '../src/fixtures/billing-scenarios.js';
import { runMigrations } from '../src/index.js';
import { cleanupSchemas, closePools } from './support/billing-cleanup.js';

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

// Fixed reference instants; the named states are defined at `asOf`.
const AT_USAGE = FIXTURE_TIMELINE.usageAt;
const AT_ASOF = FIXTURE_TIMELINE.asOf;
const AT_AFTER_CHANGE = '2026-12-02T00:00:00.000Z';
const target: FixtureTarget = 'ci';

describe.skipIf(!hasDatabase)('billing fixtures against PostgreSQL', () => {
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
    shared = await migratedSchema();
    const first = await loadBillingFixtures(pool, { target, schema: shared });
    expect(first.rowsInserted).toBe(buildBillingFixtureRows().length);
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

  it('removes owned schemas after a drop failure and successful retry', async () => {
    const first = `unmigrated_${randomBytes(4).toString('hex')}`;
    const second = `unmigrated_${randomBytes(4).toString('hex')}`;
    schemas.push(first, second);
    await pool.query(`CREATE SCHEMA "${first}"`);
    await pool.query(`CREATE SCHEMA "${second}"`);
    const failure = new Error('injected drop failure');
    let fail = true;
    const failingPool = {
      query: async (sql: string) => {
        if (fail && sql.includes(`"${first}"`)) {
          fail = false;
          throw failure;
        }
        return pool.query(sql);
      },
    } as unknown as Pick<Pool, 'query'>;
    await expect(cleanupSchemas(failingPool, schemas, shared)).rejects.toMatchObject({
      errors: [failure],
    });
    const remaining = () =>
      pool.query<{ nspname: string }>('SELECT nspname FROM pg_namespace WHERE nspname = ANY($1)', [
        [first, second],
      ]);
    expect((await remaining()).rows.map((row) => row.nspname)).toEqual([first]);
    await cleanupSchemas(pool, schemas, shared);
    expect((await remaining()).rows).toEqual([]);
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
    const result = await pool.query<{ slug: string; channels: number; open_disabled: number }>(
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

  it('resolves effective-dated entitlements per scenario at fixed instants', async () => {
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
    // The trial window is half-open: its entitlements end at the trial end instant.
    expect(await effective(fixtureSlug('trial'), FIXTURE_TIMELINE.trialEnd)).toEqual({});
    expect(await effective(fixtureSlug('cancelled'), AT_USAGE)).toEqual({
      review_units_per_period: 25,
      repository_limit: 5,
    });
    expect(await effective(fixtureSlug('cancelled'), AT_ASOF)).toEqual({});

    // The scheduled downgrade keeps paid limits until the change instant, then free ones.
    const pending = fixtureSlug('pending-change');
    expect(await effective(pending, AT_USAGE)).toEqual({
      review_units_per_period: 500,
      repository_limit: 25,
    });
    expect(await effective(pending, FIXTURE_TIMELINE.pendingChangeAt)).toEqual({
      review_units_per_period: 10,
      repository_limit: 1,
    });
    expect(await effective(pending, AT_AFTER_CHANGE)).toEqual({
      review_units_per_period: 10,
      repository_limit: 1,
    });
  });

  it('reports the subscription status and plan in force at the reference instant', async () => {
    expect(await statusAt(fixtureSlug('trial'), AT_ASOF)).toEqual([
      { status: 'trialing', code: 'ctr-fixture-paid' },
    ]);
    // The trial is terminal at its end: no subscription is in force after it.
    expect(await statusAt(fixtureSlug('trial'), FIXTURE_TIMELINE.trialEnd)).toEqual([]);
    expect(await statusAt(fixtureSlug('cancelled'), AT_ASOF)).toEqual([]);
    expect(await statusAt(fixtureSlug('pending-change'), AT_ASOF)).toEqual([
      { status: 'pending_change', code: 'ctr-fixture-paid' },
    ]);
    expect(await statusAt(fixtureSlug('pending-change'), AT_AFTER_CHANGE)).toEqual([
      { status: 'active', code: 'ctr-fixture-free' },
    ]);
  });

  it('reconciles usage: balances equal the grant less settled usage, and events fit their reservations', async () => {
    for (const scenario of FIXTURE_SCENARIOS) {
      const slug = fixtureSlug(scenario.key);
      const ledger = await pool.query<{ balance: string; micros: string }>(
        `SELECT a.review_unit_balance::text AS balance, a.monetary_balance_micros::text AS micros
           FROM "${shared}".usage_ledger_accounts a
           JOIN "${shared}".tenants t ON t.id = a.tenant_id
          WHERE t.slug = $1`,
        [slug],
      );
      const settled = scenario.reservations.filter((r) => r.settled).flatMap((r) => r.events);
      const settledUnits = settled.reduce((sum, event) => sum + event.units, 0);
      const settledMicros = settled.reduce((sum, event) => sum + event.costMicros, 0);
      expect(ledger.rows[0], slug).toMatchObject({
        balance: `${scenario.grantedUnits - settledUnits}.0000`,
        micros: String(scenario.grantedMicros - settledMicros),
      });
    }

    // Every settlement agrees with its events, and released = requested - used.
    const settlements = await pool.query<{ ok: boolean }>(
      `SELECT (s.settled_units = COALESCE(e.used, 0)
               AND s.released_units = r.requested_units - COALESCE(e.used, 0)
               AND s.currency = a.currency) AS ok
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

  it('keeps reservation, event and settlement instants aligned with the usage instant', async () => {
    // Epoch seconds avoid driver and timezone text formats altogether.
    const usageEpoch = Date.parse(FIXTURE_TIMELINE.usageAt) / 1000;
    const result = await pool.query<{
      created: number;
      occurred: number | null;
      settled: number | null;
    }>(
      `SELECT extract(epoch FROM r.created_at)::bigint AS created,
              (SELECT extract(epoch FROM min(e.occurred_at))::bigint FROM "${shared}".usage_events e
                WHERE e.reservation_id = r.id) AS occurred,
              (SELECT extract(epoch FROM s.settled_at)::bigint FROM "${shared}".usage_settlements s
                WHERE s.reservation_id = r.id) AS settled
         FROM "${shared}".usage_reservations r
         JOIN "${shared}".tenants t ON t.id = r.tenant_id
        WHERE t.slug LIKE 'ctr-fixture-%'`,
    );
    expect(result.rows).toHaveLength(6);
    for (const row of result.rows) {
      expect(Number(row.created)).toBe(usageEpoch);
      if (row.occurred !== null) {
        expect(Number(row.occurred)).toBe(usageEpoch);
      }
      if (row.settled !== null) {
        expect(Number(row.settled)).toBe(usageEpoch);
      }
    }
    // closed_at is assigned by the settlement trigger at load time, so it is not a fixture
    // instant. It can only be at or after the reservation was created.
    const closed = await pool.query<{ ok: boolean }>(
      `SELECT (r.closed_at >= r.created_at) AS ok FROM "${shared}".usage_reservations r
         JOIN "${shared}".tenants t ON t.id = r.tenant_id
        WHERE t.slug LIKE 'ctr-fixture-%' AND r.status = 'settled'`,
    );
    expect(closed.rows.every((row) => row.ok)).toBe(true);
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
    const loaders = [0, 1, 2].map(() => newPool(1));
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

  it('lets concurrent loaders converge under a REPEATABLE READ server default', async () => {
    const schema = await migratedSchema();
    const loaders = [0, 1, 2].map(() =>
      newPool(1, '-c default_transaction_isolation=repeatable\\ read'),
    );
    // Prove the premise: the connections really default to REPEATABLE READ.
    for (const loaderPool of loaders) {
      const level = await loaderPool.query<{ level: string }>(
        `SELECT current_setting('default_transaction_isolation') AS level`,
      );
      expect(level.rows[0]?.level).toBe('repeatable read');
    }
    const results = await Promise.all(
      loaders.map((loaderPool) => loadBillingFixtures(loaderPool, { target, schema })),
    );
    expect(results.reduce((sum, result) => sum + result.rowsInserted, 0)).toBe(
      buildBillingFixtureRows().length,
    );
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

  it('refuses a foreign subscription under a fixture tenant and does not remove it', async () => {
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

  it('rolls everything back when an inserted row fails its own verification', async () => {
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

  it('reseeds after runtime consumption without overwriting runtime rows or resetting balances', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    const freeTenant = await tenantId(schema, fixtureSlug('free'));
    await consume(schema, fixtureSlug('free'), 'runtime:mock-review-1', 2, 2000, true);
    const openId = await consume(
      schema,
      fixtureSlug('free'),
      'runtime:mock-review-2',
      1,
      1000,
      false,
    );
    const runtimeBefore = await tenantRows(schema, freeTenant);

    // Settled runtime usage (2) reduces the balance: 10 granted - 3 fixture - 2 runtime = 5.
    const reseed = await loadBillingFixtures(pool, { target, schema });
    expect(reseed.rowsInserted).toBe(0);
    expect(reseed.rowsVerified).toBe(buildBillingFixtureRows().length);
    const balance = await pool.query<{ balance: string }>(
      `SELECT review_unit_balance::text AS balance FROM "${schema}".usage_ledger_accounts WHERE tenant_id = $1`,
      [freeTenant],
    );
    expect(balance.rows[0]?.balance).toBe('5.0000');
    // The monetary budget follows the same rule: 10000 granted, less 3000 fixture and 2000 runtime, leaves 5000.
    const micros = await pool.query<{ micros: string }>(
      `SELECT monetary_balance_micros::text AS micros FROM "${schema}".usage_ledger_accounts WHERE tenant_id = $1`,
      [freeTenant],
    );
    expect(micros.rows[0]?.micros).toBe('5000');
    expect(await tenantRows(schema, freeTenant)).toBe(runtimeBefore);

    // Releasing the open runtime reservation is legitimate consumption too.
    await pool.query(
      `UPDATE "${schema}".usage_reservations SET status = 'released', closed_at = now() WHERE id = $1`,
      [openId],
    );
    await expect(loadBillingFixtures(pool, { target, schema })).resolves.toMatchObject({
      rowsInserted: 0,
    });
  });

  it('refuses a tampered ledger balance: the invariant is a drift safeguard, not a reset', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    const paid = await accountId(schema, fixtureSlug('paid'));
    await pool.query(
      `UPDATE "${schema}".usage_ledger_accounts SET review_unit_balance = 1 WHERE id = $1`,
      [paid],
    );
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /balance does not equal the grant less recorded settlements/,
    );
    const balance = await pool.query<{ balance: string }>(
      `SELECT review_unit_balance::text AS balance FROM "${schema}".usage_ledger_accounts WHERE id = $1`,
      [paid],
    );
    expect(balance.rows[0]?.balance).toBe('1.0000');
  });

  it('refuses a tampered monetary balance on its own, and leaves the monetary budget untouched', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    const free = await accountId(schema, fixtureSlug('free'));
    // Only the monetary column changes; the review-unit balance stays correct.
    await pool.query(
      `UPDATE "${schema}".usage_ledger_accounts SET monetary_balance_micros = monetary_balance_micros - 1 WHERE id = $1`,
      [free],
    );
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /balance does not equal the grant less recorded settlements/,
    );
    const row = await pool.query<{ units: string; micros: string }>(
      `SELECT review_unit_balance::text AS units, monetary_balance_micros::text AS micros
         FROM "${schema}".usage_ledger_accounts WHERE id = $1`,
      [free],
    );
    expect(row.rows[0]).toEqual({ units: '7.0000', micros: '6999' });
  });

  it('refuses a status that disagrees with its settlement record', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    const openPaid = fixtureId('reservation:paid:review-2');
    // Bypass the transition triggers in this disposable schema to mark an unsettled
    // reservation settled without a settlement row. The loader must see the disagreement.
    const client: PoolClient = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(
        `UPDATE "${schema}".usage_reservations SET status = 'settled' WHERE id = $1`,
        [openPaid],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /status does not agree with the settlement record/,
    );
  });

  it('refuses a nonfixture usage row that carries a fixture idempotency key', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    await consume(
      schema,
      fixtureSlug('paid'),
      'ctr-fixture:v3:paid:reservation:rogue',
      1,
      1000,
      false,
    );
    await expect(loadBillingFixtures(pool, { target, schema })).rejects.toThrow(
      /usage_reservations uses fixture idempotency keys/,
    );
  });

  it('keeps unrelated customer tenants, plans, accounts and channels byte-identical across loads', async () => {
    const schema = await migratedSchema();
    const client = await pool.connect();
    let customerTenant!: string;
    try {
      await client.query('BEGIN');
      const tenant = await client.query<{ id: string }>(
        `INSERT INTO "${schema}".tenants (slug, name) VALUES ('acme-customer', 'Acme (customer)') RETURNING id`,
      );
      customerTenant = tenant.rows[0]?.id ?? '';
      await client.query(
        `INSERT INTO "${schema}".organizations (tenant_id, github_org_id, login) VALUES ($1, 4242, 'acme')`,
        [customerTenant],
      );
      await client.query(
        `INSERT INTO "${schema}".plans (code, name, tier, monthly_price_cents, is_public)
         VALUES ('customer-plan', 'Customer plan', 'paid', 4900, true)`,
      );
      const account = await client.query<{ id: string }>(
        `INSERT INTO "${schema}".billing_accounts (tenant_id, status) VALUES ($1, 'active') RETURNING id`,
        [customerTenant],
      );
      await client.query(
        `INSERT INTO "${schema}".billing_channels (tenant_id, billing_account_id, channel, authoritative, external_ref)
         VALUES ($1, $2, 'stripe', true, 'cus_customer_1')`,
        [customerTenant, account.rows[0]?.id],
      );
      await client.query(
        `INSERT INTO "${schema}".subscriptions (tenant_id, billing_account_id, plan_id, status, current_period_start)
         SELECT $1, $2, p.id, 'active', now() FROM "${schema}".plans p WHERE p.code = 'customer-plan'`,
        [customerTenant, account.rows[0]?.id],
      );
      await client.query(
        `INSERT INTO "${schema}".usage_ledger_accounts
           (tenant_id, billing_account_id, review_unit_balance, monetary_balance_micros, currency)
         VALUES ($1, $2, 100, 100000, 'USD')`,
        [customerTenant, account.rows[0]?.id],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await consume(schema, 'acme-customer', 'customer:review-1', 3, 3000, true);
    const planBefore = await pool.query<{ json: string }>(
      `SELECT row_to_json(p)::text AS json FROM "${schema}".plans p WHERE code = 'customer-plan'`,
    );
    const customerBefore = await tenantRows(schema, customerTenant);

    const first = await loadBillingFixtures(pool, { target, schema });
    expect(first.rowsInserted).toBe(buildBillingFixtureRows().length);
    expect(await tenantRows(schema, customerTenant)).toBe(customerBefore);
    const planAfter = await pool.query<{ json: string }>(
      `SELECT row_to_json(p)::text AS json FROM "${schema}".plans p WHERE code = 'customer-plan'`,
    );
    expect(planAfter.rows[0]?.json).toBe(planBefore.rows[0]?.json);

    const second = await loadBillingFixtures(pool, { target, schema });
    expect(second.rowsInserted).toBe(0);
    expect(await tenantRows(schema, customerTenant)).toBe(customerBefore);
  });

  it('documents its scope: rows in tables outside the billing and ledger set are not its concern', async () => {
    const schema = await migratedSchema();
    await loadBillingFixtures(pool, { target, schema });
    const paid = await tenantId(schema, fixtureSlug('paid'));
    await pool.query(
      `INSERT INTO "${schema}".organizations (tenant_id, github_org_id, login) VALUES ($1, 9001, 'stray-org')`,
      [paid],
    );
    await expect(loadBillingFixtures(pool, { target, schema })).resolves.toMatchObject({
      rowsInserted: 0,
    });
  });

  it('reports stale rows from an earlier fixture version and deletes none of them', async () => {
    const schema = await migratedSchema();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tenant = await client.query<{ id: string }>(
        `INSERT INTO "${schema}".tenants (slug, name) VALUES ($1, 'Stale fixture tenant') RETURNING id`,
        [fixtureSlug('paid')],
      );
      const account = await client.query<{ id: string }>(
        `INSERT INTO "${schema}".billing_accounts (tenant_id, status) VALUES ($1, 'active') RETURNING id`,
        [tenant.rows[0]?.id],
      );
      await client.query(
        `INSERT INTO "${schema}".billing_channels
           (tenant_id, billing_account_id, channel, authoritative, idempotency_key)
         VALUES ($1, $2, 'disabled', true, 'ctr-fixture:v2:paid:channel:disabled')`,
        [tenant.rows[0]?.id, account.rows[0]?.id],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const before = await snapshot(schema);
    const error = await loadBillingFixtures(pool, { target, schema }).then(
      () => '',
      (caught: unknown) => String(caught),
    );
    expect(error).toMatch(/holds fixture rows from another fixture version \(not ctr-fixture:v3\)/);
    expect(error).toMatch(/pnpm dev:infra:reset/);
    expect(await snapshot(schema)).toEqual(before);
  });
});
