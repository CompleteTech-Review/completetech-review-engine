import { type Pool, type PoolClient } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadBillingFixtures } from '../src/fixtures/billing-loader.js';
import {
  buildBillingFixtureRows,
  fixtureId,
  fixtureSlug,
} from '../src/fixtures/billing-scenarios.js';
import { hasDatabase, setupBillingFixtures, target } from './support/billing-fixtures.js';

describe.skipIf(!hasDatabase)('billing fixtures against PostgreSQL', () => {
  const context = setupBillingFixtures();
  const { migratedSchema, snapshot, tenantRows, tenantId, accountId, consume } = context;
  let pool: Pool;
  beforeAll(() => {
    pool = context.pool;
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
