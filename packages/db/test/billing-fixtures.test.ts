import { randomBytes } from 'node:crypto';
import { type Pool } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadBillingFixtures } from '../src/fixtures/billing-loader.js';
import {
  buildBillingFixtureRows,
  FIXTURE_SCENARIOS,
  FIXTURE_TABLES,
  FIXTURE_TIMELINE,
  fixtureSlug,
} from '../src/fixtures/billing-scenarios.js';
import { cleanupSchemas } from './support/billing-cleanup.js';
import { hasDatabase, setupBillingFixtures, target } from './support/billing-fixtures.js';

const AT_USAGE = FIXTURE_TIMELINE.usageAt;
const AT_ASOF = FIXTURE_TIMELINE.asOf;
const AT_AFTER_CHANGE = '2026-12-02T00:00:00.000Z';

describe.skipIf(!hasDatabase)('billing fixtures against PostgreSQL', () => {
  const context = setupBillingFixtures(true);
  const { schemas, newPool, migratedSchema, count, snapshot, effective, statusAt } = context;
  let pool: Pool;
  let shared: string;
  beforeAll(() => {
    pool = context.pool;
    shared = context.shared;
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
});
