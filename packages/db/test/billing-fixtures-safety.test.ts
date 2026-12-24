import { randomBytes } from 'node:crypto';
import { type Pool } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BillingFixtureError,
  type FixtureTarget,
  loadBillingFixtures,
} from '../src/fixtures/billing-loader.js';
import {
  buildBillingFixtureRows,
  FIXTURE_TABLES,
  fixtureSlug,
} from '../src/fixtures/billing-scenarios.js';
import { hasDatabase, setupBillingFixtures, target } from './support/billing-fixtures.js';

describe.skipIf(!hasDatabase)('billing fixtures against PostgreSQL', () => {
  const context = setupBillingFixtures();
  const { schemas, migratedSchema, count } = context;
  let pool: Pool;
  beforeAll(() => {
    pool = context.pool;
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
});
