import { describe, expect, it } from 'vitest';
import {
  buildBillingFixtureRows,
  deriveFixtureId,
  FIXTURE_KEY_PREFIX,
  FIXTURE_PLANS,
  FIXTURE_SCENARIOS,
  FIXTURE_SLUG_PREFIX,
  fixtureId,
  type FixtureRow,
} from '../src/fixtures/billing-scenarios.js';
import { assertLocalFixtureDatabase, parseLoadArguments } from '../src/fixtures/load-args.js';

// Pure checks: these run without PostgreSQL, so the fixture contract is verified in every
// environment, not only where DATABASE_URL is set.

describe('billing fixture arguments', () => {
  it('requires an explicit target and accepts both option forms', () => {
    expect(parseLoadArguments(['--target', 'ci'])).toEqual({ target: 'ci' });
    expect(parseLoadArguments(['--target=development', '--schema=ctr_fixture'])).toEqual({
      target: 'development',
      schema: 'ctr_fixture',
    });
  });

  it('refuses a bare invocation, unknown targets and malformed options without echoing values', () => {
    expect(() => parseLoadArguments([])).toThrow(/--target is required/);
    expect(() => parseLoadArguments(['--target', 'production'])).toThrow(
      /expected one of: development, ci/,
    );
    expect(() => parseLoadArguments(['--target', 'production'])).not.toThrow(/production/);
    expect(() => parseLoadArguments(['--target'])).toThrow(/--target requires a value/);
    expect(() => parseLoadArguments(['--target', '--schema', 'x'])).toThrow(
      /--target requires a value/,
    );
    expect(() => parseLoadArguments(['--target', 'ci', '--target', 'ci'])).toThrow(
      /may be specified once/,
    );
    expect(() => parseLoadArguments(['--target', 'ci', '--force'])).toThrow(/unknown argument/);
  });
});

describe('billing fixture connection guard', () => {
  const secret = 'do-not-print-this-password';

  it('accepts loopback hosts and Unix socket directories', () => {
    for (const url of [
      'postgres://ctr:ctr@localhost:5432/ctr',
      'postgres://ctr:ctr@127.0.0.1:5432/ctr',
      'postgresql://ctr:ctr@[::1]:5432/ctr',
      'postgres://ctr:ctr@localhost/ctr?host=/var/run/postgresql',
    ]) {
      expect(() => assertLocalFixtureDatabase(url, {})).not.toThrow();
    }
  });

  it('refuses remote hosts, redirected hosts and production, without printing the URL', () => {
    const remote = `postgres://ctr:${secret}@db.example.com:5432/ctr`;
    expect(() => assertLocalFixtureDatabase(remote, {})).toThrow(/loopback/);
    try {
      assertLocalFixtureDatabase(remote, {});
    } catch (error) {
      expect(String(error)).not.toContain(secret);
      expect(String(error)).not.toContain('db.example.com');
    }

    const redirected = [
      'postgres://ctr:ctr@localhost/ctr?host=db.example.com',
      'postgres://ctr:ctr@localhost/ctr?hostaddr=10.0.0.5',
      'postgres://ctr:ctr@localhost/ctr?host=localhost,db.example.com',
    ];
    for (const url of redirected) {
      expect(() => assertLocalFixtureDatabase(url, {})).toThrow(/loopback/);
    }
    expect(() =>
      assertLocalFixtureDatabase('postgres://ctr:ctr@localhost/ctr', { PGHOST: 'db.example.com' }),
    ).toThrow(/loopback/);
    expect(() =>
      assertLocalFixtureDatabase('postgres://ctr:ctr@localhost/ctr', { NODE_ENV: 'production' }),
    ).toThrow(/NODE_ENV is production/);
  });

  it('refuses missing, malformed and non-PostgreSQL connection strings', () => {
    expect(() => assertLocalFixtureDatabase('', {})).toThrow(/DATABASE_URL is required/);
    expect(() => assertLocalFixtureDatabase(`not a url ${secret}`, {})).toThrow(
      /not a valid PostgreSQL connection URL/,
    );
    try {
      assertLocalFixtureDatabase(`not a url ${secret}`, {});
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
    expect(() => assertLocalFixtureDatabase('mysql://ctr@localhost/ctr', {})).toThrow(/scheme/);
  });
});

describe('billing fixture definitions', () => {
  const rows = buildBillingFixtureRows();
  const byId = new Map<string, FixtureRow>(rows.map((row) => [row.id, row]));

  it('is deterministic and every row id is unique', () => {
    expect(buildBillingFixtureRows()).toEqual(rows);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  it('derives UUID-shaped version-8 identifiers (SHA-256, not RFC 4122 v5)', () => {
    for (const row of rows) {
      expect(row.id, row.table).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    expect(fixtureId('tenant:paid')).not.toBe(fixtureId('tenant:free'));
  });

  it('matches golden identifier vectors, so any change to the derivation is caught', () => {
    expect(fixtureId('tenant:paid')).toBe('805a081d-2fa0-8912-9868-b41ae69185ee');
    expect(fixtureId('plan:ctr-fixture-paid')).toBe('d1b02d1f-e1dc-834c-944d-d31cbcc22fcb');
    expect(fixtureId('subscription:pending-change:pending')).toBe(
      '13bd0ee3-8584-81da-82ea-3ce73b23471c',
    );
    expect(fixtureId('settlement:trial:review-1')).toBe('2bcb9769-de8f-89e6-bdc3-f5c83809fb1b');
  });

  it('is deterministic and separates distinct namespaces and names', () => {
    expect(deriveFixtureId('ctr-billing-fixtures', 'tenant:paid')).toBe(fixtureId('tenant:paid'));
    expect(deriveFixtureId('ctr-billing-fixtures-other', 'tenant:paid')).toBe(
      'b8052259-5767-8b7f-ab11-636b1ac94531',
    );
    expect(deriveFixtureId('ctr-billing-fixtures-other', 'tenant:paid')).not.toBe(
      fixtureId('tenant:paid'),
    );
    // The NUL separator stops (namespace, name) pairs that concatenate alike from colliding.
    expect(deriveFixtureId('a', 'b:c')).not.toBe(deriveFixtureId('a:b', 'c'));
    expect(deriveFixtureId('a', 'b:c')).toBe('d6cd6656-a3a6-8adf-96ab-f24695202fbe');
    expect(deriveFixtureId('a:b', 'c')).toBe('bfd73f35-ad61-8db5-974a-0881c3da6fa7');
  });

  it('keeps the fixture version in its idempotency-key prefix', () => {
    expect(FIXTURE_KEY_PREFIX).toBe('ctr-fixture:v2');
  });

  it('covers all five required scenarios', () => {
    expect(FIXTURE_SCENARIOS.map((scenario) => scenario.key).sort()).toEqual([
      'cancelled',
      'free',
      'paid',
      'pending-change',
      'trial',
    ]);
  });

  it('resolves every foreign key to a fixture row of the referenced table', () => {
    const references: Record<string, string> = {
      tenant_id: 'tenants',
      billing_account_id: 'billing_accounts',
      plan_id: 'plans',
      subscription_id: 'subscriptions',
      account_id: 'usage_ledger_accounts',
      reservation_id: 'usage_reservations',
    };
    for (const row of rows) {
      for (const [column, table] of Object.entries(references)) {
        const value = row.insert[column];
        if (value === undefined || value === null) {
          continue;
        }
        expect(byId.get(String(value))?.table, `${row.table}.${column}`).toBe(table);
      }
    }
  });

  it('uses only synthetic, zero-priced plans and fixture-prefixed natural keys', () => {
    const plans = rows.filter((row) => row.table === 'plans');
    expect(plans).toHaveLength(Object.keys(FIXTURE_PLANS).length);
    for (const plan of plans) {
      expect(plan.insert).toMatchObject({ monthly_price_cents: 0, is_public: false });
      expect(String(plan.insert['code']).startsWith(FIXTURE_SLUG_PREFIX)).toBe(true);
    }
    for (const tenant of rows.filter((row) => row.table === 'tenants')) {
      expect(String(tenant.insert['slug']).startsWith(FIXTURE_SLUG_PREFIX)).toBe(true);
    }
    for (const row of rows) {
      const key = row.insert['idempotency_key'];
      if (typeof key === 'string') {
        expect(key.startsWith(`${FIXTURE_KEY_PREFIX}:`)).toBe(true);
      }
    }
  });

  it('keeps every disabled channel authoritative and open, and no other channel', () => {
    const channels = rows.filter((row) => row.table === 'billing_channels');
    expect(channels).toHaveLength(FIXTURE_SCENARIOS.length);
    for (const channel of channels) {
      expect(channel.insert).toMatchObject({
        channel: 'disabled',
        authoritative: true,
        effective_to: null,
      });
    }
  });

  it('keeps ledger expectations non-negative and reservations consistent with their events', () => {
    for (const row of rows.filter((candidate) => candidate.table === 'usage_ledger_accounts')) {
      expect(Number(row.expect['review_unit_balance'])).toBeGreaterThanOrEqual(0);
      expect(Number(row.expect['monetary_balance_micros'])).toBeGreaterThanOrEqual(0);
    }
    for (const scenario of FIXTURE_SCENARIOS) {
      for (const reservation of scenario.reservations) {
        const units = reservation.events.reduce((sum, event) => sum + event.units, 0);
        const cost = reservation.events.reduce((sum, event) => sum + event.costMicros, 0);
        expect(units).toBeLessThanOrEqual(reservation.requestedUnits);
        expect(cost).toBeLessThanOrEqual(reservation.requestedCostMicros);
      }
    }
  });

  it('keeps entitlement windows non-overlapping per tenant and key', () => {
    for (const scenario of FIXTURE_SCENARIOS) {
      const windows = new Map<string, [number, number][]>();
      for (const ent of scenario.entitlements) {
        const from = Date.parse(ent.effectiveFrom);
        const to =
          ent.effectiveTo === null ? Number.POSITIVE_INFINITY : Date.parse(ent.effectiveTo);
        expect(to).toBeGreaterThan(from);
        const list = windows.get(ent.key) ?? [];
        for (const [start, end] of list) {
          expect(from < end && start < to, `${scenario.key}:${ent.key}`).toBe(false);
        }
        list.push([from, to]);
        windows.set(ent.key, list);
      }
    }
  });
});
