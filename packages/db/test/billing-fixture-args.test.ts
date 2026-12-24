import { describe, expect, it } from 'vitest';
import {
  buildBillingFixtureRows,
  deriveFixtureId,
  FIXTURE_KEY_PREFIX,
  FIXTURE_PLANS,
  FIXTURE_SCENARIOS,
  FIXTURE_SLUG_PREFIX,
  FIXTURE_TIMELINE,
  fixtureId,
  type FixtureRow,
} from '../src/fixtures/billing-scenarios.js';
import { parseLoadArguments } from '../src/fixtures/load-args.js';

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
    try {
      parseLoadArguments(['--target', 'production']);
      expect.unreachable('an unknown target must be refused');
    } catch (error) {
      expect(String(error)).not.toContain('production');
    }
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

describe('billing fixture identifiers', () => {
  it('derives UUID-shaped version-8 identifiers, not RFC 4122 version 5', () => {
    const rows = buildBillingFixtureRows();
    for (const row of rows) {
      expect(row.id, row.table).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    expect(fixtureId('tenant:paid')).not.toBe(fixtureId('tenant:free'));
  });

  it('matches golden vectors, so any change to the derivation is caught', () => {
    expect(fixtureId('tenant:paid')).toBe('21c96460-487e-81d7-8f86-c3470cb5f3a5');
    expect(fixtureId('plan:ctr-fixture-paid')).toBe('7ee918e7-20e6-8a2f-810f-f139d9cad722');
    expect(fixtureId('subscription:pending-change:successor')).toBe(
      'af3ea210-f231-8128-8bc8-07602476597d',
    );
    expect(fixtureId('settlement:trial:review-1')).toBe('b6d42c69-2e81-8d03-9a33-069541dfa90d');
  });

  it('separates distinct namespaces', () => {
    expect(deriveFixtureId('ctr-billing-fixtures', 'tenant:paid')).toBe(fixtureId('tenant:paid'));
    expect(deriveFixtureId('ctr-billing-fixtures-other', 'tenant:paid')).toBe(
      '594a59c0-a439-8739-bb37-c7bad1849e8c',
    );
    expect(deriveFixtureId('ctr-billing-fixtures-other', 'tenant:paid')).not.toBe(
      fixtureId('tenant:paid'),
    );
  });

  it('keeps distinct input tuples distinct even when a field contains NUL', () => {
    // Under the earlier NUL-separated encoding these pairs collided. Length-prefixed fields
    // keep every tuple distinct.
    expect(deriveFixtureId('a\0b', 'c')).not.toBe(deriveFixtureId('a', 'b\0c'));
    expect(deriveFixtureId('a', '\0b')).not.toBe(deriveFixtureId('a\0', 'b'));
    expect(deriveFixtureId('a', 'b:c')).not.toBe(deriveFixtureId('a:b', 'c'));
    expect(deriveFixtureId('a\0b', 'c')).toBe('b3fd8975-2654-8e40-a504-84a6edc1c70c');
    expect(deriveFixtureId('a', 'b\0c')).toBe('9e16efb5-45db-898c-baa1-21d0f9f49d70');
    expect(deriveFixtureId('a', '\0b')).toBe('1f7df294-9768-852c-b474-296098caed3b');
    expect(deriveFixtureId('a\0', 'b')).toBe('b19f386c-e235-82de-b519-7b1a1ed744db');
  });

  it('rejects empty and malformed (non-round-tripping) fields rather than encoding them ambiguously', () => {
    expect(() => deriveFixtureId('', 'name')).toThrow(/namespace must not be empty/);
    expect(() => deriveFixtureId('ns', '')).toThrow(/name must not be empty/);
    expect(() => deriveFixtureId('ns', 'bad\uD800name')).toThrow(/well-formed Unicode/);
  });
});

describe('billing fixture definitions', () => {
  const rows = buildBillingFixtureRows();
  const byId = new Map<string, FixtureRow>(rows.map((row) => [row.id, row]));

  it('is deterministic and every row id is unique', () => {
    expect(buildBillingFixtureRows()).toEqual(rows);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  it('covers required scenarios and the developer fixture', () => {
    expect(FIXTURE_SCENARIOS.map((scenario) => scenario.key).sort()).toEqual([
      'cancelled',
      'developer',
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

  it('keeps ledger grants non-negative and each reservation consistent with its events', () => {
    for (const row of rows.filter((candidate) => candidate.table === 'usage_ledger_accounts')) {
      expect(row.invariant).toMatchObject({ kind: 'ledger-balance' });
      expect(Number(row.insert['review_unit_balance'])).toBeGreaterThanOrEqual(0);
      expect(Number(row.insert['monetary_balance_micros'])).toBeGreaterThanOrEqual(0);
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

  it('keeps the timeline ordered and every named state in force at the reference instant', () => {
    const t = FIXTURE_TIMELINE;
    const at = (value: string) => Date.parse(value);
    expect(at(t.accountOpenedAt)).toBeLessThan(at(t.periodStart));
    expect(at(t.periodStart)).toBeLessThanOrEqual(at(t.usageAt));
    expect(at(t.usageAt)).toBeLessThan(at(t.cancelledAt));
    // The cancellation has already happened at the reference instant.
    expect(at(t.cancelledAt)).toBeLessThan(at(t.asOf));
    expect(at(t.asOf)).toBeLessThan(at(t.periodEnd));
    expect(at(t.periodStart)).toBeLessThan(at(t.trialEnd));
    expect(at(t.asOf)).toBeLessThan(at(t.trialEnd));
    expect(at(t.periodEnd)).toBeLessThan(at(t.nextPeriodEnd));
    expect(t.pendingChangeAt).toBe(t.periodEnd);
  });

  it('models pending_change as a scheduled downgrade from paid to free', () => {
    const scenario = FIXTURE_SCENARIOS.find((candidate) => candidate.key === 'pending-change');
    const current = scenario?.subscriptions.find((sub) => sub.key === 'current');
    const successor = scenario?.subscriptions.find((sub) => sub.key === 'successor');
    expect(current).toMatchObject({
      plan: 'paid',
      status: 'pending_change',
      effectiveTo: FIXTURE_TIMELINE.pendingChangeAt,
      periodEnd: FIXTURE_TIMELINE.pendingChangeAt,
    });
    expect(successor).toMatchObject({
      plan: 'free',
      status: 'active',
      effectiveFrom: FIXTURE_TIMELINE.pendingChangeAt,
      effectiveTo: null,
    });
  });

  it('ends the trial at its terminal instant, with its subscription and entitlements', () => {
    const trial = FIXTURE_SCENARIOS.find((candidate) => candidate.key === 'trial');
    expect(trial?.subscriptions).toEqual([
      expect.objectContaining({
        status: 'trialing',
        effectiveTo: FIXTURE_TIMELINE.trialEnd,
        periodEnd: FIXTURE_TIMELINE.trialEnd,
      }),
    ]);
    for (const ent of trial?.entitlements ?? []) {
      expect(ent.effectiveTo).toBe(FIXTURE_TIMELINE.trialEnd);
    }
  });

  it('aligns reservation, event and settlement instants with the usage instant', () => {
    const reservations = rows.filter((row) => row.table === 'usage_reservations');
    expect(reservations).toHaveLength(6);
    for (const row of reservations) {
      expect(row.expect['created_at']).toBe(FIXTURE_TIMELINE.usageAt);
    }
    for (const row of rows.filter((candidate) => candidate.table === 'usage_events')) {
      expect(row.insert['occurred_at']).toBe(FIXTURE_TIMELINE.usageAt);
    }
    for (const row of rows.filter((candidate) => candidate.table === 'usage_settlements')) {
      expect(row.insert['settled_at']).toBe(FIXTURE_TIMELINE.usageAt);
    }
  });
});
