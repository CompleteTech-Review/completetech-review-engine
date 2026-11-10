import { createHash } from 'node:crypto';

/**
 * Synthetic billing fixtures for development and CI (CTR-REQ-011, CTR-E20-F01-T02).
 *
 * Every value here is test data. Plan names, balances, limits and monetary budgets are
 * not prices or production entitlement policy, and plan prices are zero placeholders.
 * The fixture namespace is owned by this module: each row has a deterministic id derived
 * from `FIXTURE_NAMESPACE`, and each natural key carries the `ctr-fixture` prefix. The
 * loader never writes over a row it cannot match to this definition.
 */

export const FIXTURE_NAMESPACE = 'ctr-billing-fixtures';
export const FIXTURE_VERSION = 'v2';
export const FIXTURE_KEY_PREFIX = `ctr-fixture:${FIXTURE_VERSION}`;
export const FIXTURE_SLUG_PREFIX = 'ctr-fixture-';
export const FIXTURE_CURRENCY = 'USD';
// Domain-separation tag for identifier derivation. Bump it with FIXTURE_VERSION.
const FIXTURE_ID_TAG = `${FIXTURE_NAMESPACE}/id/${FIXTURE_VERSION}`;

// Fixed instants so that a re-run produces identical rows and tests can evaluate
// entitlements at a known reference time. None of these are wall-clock values.
export const FIXTURE_TIMELINE = {
  accountOpenedAt: '2026-10-01T00:00:00.000Z',
  periodStart: '2026-11-01T00:00:00.000Z',
  periodEnd: '2026-12-01T00:00:00.000Z',
  nextPeriodEnd: '2027-01-01T00:00:00.000Z',
  trialEnd: '2026-11-15T00:00:00.000Z',
  cancelledAt: '2026-11-05T00:00:00.000Z',
  pendingChangeAt: '2026-12-01T00:00:00.000Z',
  usageAt: '2026-11-03T12:00:00.000Z',
} as const;

export const FIXTURE_TABLES = [
  'plans',
  'tenants',
  'billing_accounts',
  'billing_channels',
  'subscriptions',
  'entitlements',
  'usage_ledger_accounts',
  'usage_reservations',
  'usage_events',
  'usage_settlements',
] as const;
export type FixtureTable = (typeof FIXTURE_TABLES)[number];

export type FixtureValue = string | number | boolean | null | Record<string, unknown>;

/**
 * One owned row. `insert` holds the values written by the loader. `expect` holds the
 * values the row must have once the whole load has run; they differ only where a
 * database trigger changes the row (ledger balances and reservation status).
 */
export interface FixtureRow {
  readonly table: FixtureTable;
  readonly id: string;
  readonly insert: Readonly<Record<string, FixtureValue>>;
  readonly expect: Readonly<Record<string, FixtureValue>>;
}

export const FIXTURE_PLANS = {
  free: { code: 'ctr-fixture-free', name: 'Fixture free plan (synthetic)', tier: 'free' },
  paid: { code: 'ctr-fixture-paid', name: 'Fixture paid plan (synthetic)', tier: 'paid' },
} as const;
export type FixturePlanKey = keyof typeof FIXTURE_PLANS;

export type FixtureScenarioKey = 'paid' | 'free' | 'trial' | 'pending-change' | 'cancelled';

/**
 * A subscription period starts at its `effectiveFrom`; every fixture period is anchored
 * that way, so the start is not stored separately.
 */
export interface SubscriptionSpec {
  readonly key: 'current' | 'pending';
  readonly plan: FixturePlanKey;
  readonly status: 'trialing' | 'active' | 'pending_change' | 'cancelled';
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly periodEnd: string | null;
  readonly cancelAt: string | null;
}

export interface EntitlementSpec {
  readonly subscription: SubscriptionSpec['key'];
  readonly key: 'review_units_per_period' | 'repository_limit';
  readonly value: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

export interface UsageEventSpec {
  readonly kind: 'model' | 'tool' | 'review';
  readonly units: number;
  readonly costMicros: number;
}

export interface ReservationSpec {
  readonly key: string;
  readonly requestedUnits: number;
  readonly requestedCostMicros: number;
  /** A settled reservation has a settlement row; an unsettled one is still in flight. */
  readonly settled: boolean;
  readonly occurredAt: string;
  readonly events: readonly UsageEventSpec[];
}

export interface ScenarioSpec {
  readonly key: FixtureScenarioKey;
  readonly subscriptions: readonly SubscriptionSpec[];
  readonly entitlements: readonly EntitlementSpec[];
  /** Opening review-unit and monetary budget. Settlements reduce it to the final balance. */
  readonly grantedUnits: number;
  readonly grantedMicros: number;
  readonly reservations: readonly ReservationSpec[];
}

const T = FIXTURE_TIMELINE;

const sub = (
  key: SubscriptionSpec['key'],
  plan: FixturePlanKey,
  status: SubscriptionSpec['status'],
  effectiveFrom: string,
  effectiveTo: string | null,
  periodEnd: string | null,
  cancelAt: string | null = null,
): SubscriptionSpec => ({ key, plan, status, effectiveFrom, effectiveTo, periodEnd, cancelAt });

const ent = (
  subscription: SubscriptionSpec['key'],
  key: EntitlementSpec['key'],
  value: number,
  effectiveFrom: string,
  effectiveTo: string | null = null,
): EntitlementSpec => ({ subscription, key, value, effectiveFrom, effectiveTo });

const event = (
  kind: UsageEventSpec['kind'],
  units: number,
  costMicros: number,
): UsageEventSpec => ({
  kind,
  units,
  costMicros,
});

const reservation = (
  key: string,
  requestedUnits: number,
  requestedCostMicros: number,
  events: readonly UsageEventSpec[],
  settled = true,
): ReservationSpec => ({
  key,
  requestedUnits,
  requestedCostMicros,
  settled,
  occurredAt: T.usageAt,
  events,
});

export const FIXTURE_SCENARIOS: readonly ScenarioSpec[] = [
  {
    key: 'paid',
    subscriptions: [sub('current', 'paid', 'active', T.periodStart, null, T.periodEnd)],
    entitlements: [
      ent('current', 'review_units_per_period', 500, T.periodStart),
      ent('current', 'repository_limit', 25, T.periodStart),
    ],
    grantedUnits: 500,
    grantedMicros: 5_000_000,
    reservations: [
      reservation('review-1', 20, 20_000, [event('model', 12, 12_000), event('tool', 3, 3_000)]),
      reservation('review-2', 5, 5_000, [], false),
    ],
  },
  {
    key: 'free',
    subscriptions: [sub('current', 'free', 'active', T.periodStart, null, T.periodEnd)],
    entitlements: [
      ent('current', 'review_units_per_period', 10, T.periodStart),
      ent('current', 'repository_limit', 1, T.periodStart),
    ],
    grantedUnits: 10,
    grantedMicros: 10_000,
    reservations: [reservation('review-1', 4, 4_000, [event('model', 3, 3_000)])],
  },
  {
    key: 'trial',
    subscriptions: [sub('current', 'paid', 'trialing', T.periodStart, null, T.trialEnd)],
    entitlements: [
      ent('current', 'review_units_per_period', 50, T.periodStart, T.trialEnd),
      ent('current', 'repository_limit', 3, T.periodStart, T.trialEnd),
    ],
    grantedUnits: 50,
    grantedMicros: 50_000,
    reservations: [reservation('review-1', 10, 10_000, [event('review', 8, 8_000)])],
  },
  {
    key: 'pending-change',
    subscriptions: [
      sub('current', 'free', 'active', T.periodStart, T.pendingChangeAt, T.periodEnd),
      sub('pending', 'paid', 'pending_change', T.pendingChangeAt, null, T.nextPeriodEnd),
    ],
    entitlements: [
      ent('current', 'review_units_per_period', 10, T.periodStart, T.pendingChangeAt),
      ent('current', 'repository_limit', 1, T.periodStart, T.pendingChangeAt),
      ent('pending', 'review_units_per_period', 500, T.pendingChangeAt),
      ent('pending', 'repository_limit', 25, T.pendingChangeAt),
    ],
    grantedUnits: 10,
    grantedMicros: 10_000,
    reservations: [reservation('review-1', 2, 2_000, [event('model', 2, 2_000)])],
  },
  {
    key: 'cancelled',
    subscriptions: [
      sub('current', 'paid', 'cancelled', T.periodStart, T.cancelledAt, T.periodEnd, T.cancelledAt),
    ],
    entitlements: [
      ent('current', 'review_units_per_period', 25, T.periodStart, T.cancelledAt),
      ent('current', 'repository_limit', 5, T.periodStart, T.cancelledAt),
    ],
    grantedUnits: 25,
    grantedMicros: 25_000,
    reservations: [reservation('review-1', 6, 6_000, [event('model', 4, 4_000)])],
  },
];

/**
 * Deterministic, UUID-shaped identifier for a fixture row. The 128 bits are the first
 * half of a SHA-256 digest over a tagged, NUL-separated input, so distinct (namespace,
 * name) pairs cannot collide by concatenation. The layout follows RFC 9562 version 8
 * (custom): version nibble 8 and the RFC variant bits. It is not an RFC 4122 version 5
 * UUID, which is SHA-1 based.
 */
export function deriveFixtureId(namespace: string, name: string): string {
  const digest = createHash('sha256')
    .update(`${FIXTURE_ID_TAG}\0${namespace}\0${name}`, 'utf8')
    .digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/** Identifier for a fixture row in this fixture namespace, named by its role. */
export function fixtureId(name: string): string {
  return deriveFixtureId(FIXTURE_NAMESPACE, name);
}

export function fixtureSlug(scenario: FixtureScenarioKey): string {
  return `${FIXTURE_SLUG_PREFIX}${scenario}`;
}

export function planId(code: string): string {
  return fixtureId(`plan:${code}`);
}

function keyFor(name: string): string {
  return `${FIXTURE_KEY_PREFIX}:${name}`;
}

/**
 * Build every owned row in dependency order. Pure: the same definitions always yield the
 * same ids, values and ordering, so the loader and its tests share one source of truth.
 */
export function buildBillingFixtureRows(): readonly FixtureRow[] {
  const rows: FixtureRow[] = [];
  const add = (
    table: FixtureTable,
    id: string,
    insert: Record<string, FixtureValue>,
    expect: Record<string, FixtureValue> = insert,
  ): void => {
    rows.push({ table, id, insert, expect });
  };

  for (const plan of Object.values(FIXTURE_PLANS)) {
    add('plans', planId(plan.code), {
      code: plan.code,
      name: plan.name,
      tier: plan.tier,
      monthly_price_cents: 0,
      annual_price_cents: null,
      currency: FIXTURE_CURRENCY,
      is_public: false,
    });
  }

  for (const scenario of FIXTURE_SCENARIOS) {
    const tenantId = fixtureId(`tenant:${scenario.key}`);
    const accountId = fixtureId(`account:${scenario.key}`);
    const ledgerId = fixtureId(`ledger:${scenario.key}`);

    add('tenants', tenantId, {
      slug: fixtureSlug(scenario.key),
      name: `Fixture ${scenario.key} tenant (synthetic)`,
    });
    add('billing_accounts', accountId, { tenant_id: tenantId, status: 'active' });
    add('billing_channels', fixtureId(`channel:${scenario.key}`), {
      tenant_id: tenantId,
      billing_account_id: accountId,
      channel: 'disabled',
      authoritative: true,
      external_ref: null,
      idempotency_key: keyFor(`${scenario.key}:channel:disabled`),
      effective_from: T.accountOpenedAt,
      effective_to: null,
    });

    for (const sub of scenario.subscriptions) {
      add('subscriptions', fixtureId(`subscription:${scenario.key}:${sub.key}`), {
        tenant_id: tenantId,
        billing_account_id: accountId,
        plan_id: planId(FIXTURE_PLANS[sub.plan].code),
        status: sub.status,
        quantity: 1,
        current_period_start: sub.effectiveFrom,
        current_period_end: sub.periodEnd,
        cancel_at: sub.cancelAt,
        effective_from: sub.effectiveFrom,
        effective_to: sub.effectiveTo,
        idempotency_key: keyFor(`${scenario.key}:subscription:${sub.key}`),
      });
    }

    for (const ent of scenario.entitlements) {
      add('entitlements', fixtureId(`entitlement:${scenario.key}:${ent.subscription}:${ent.key}`), {
        tenant_id: tenantId,
        billing_account_id: accountId,
        subscription_id: fixtureId(`subscription:${scenario.key}:${ent.subscription}`),
        key: ent.key,
        value: { limit: ent.value },
        source: 'plan',
        effective_from: ent.effectiveFrom,
        effective_to: ent.effectiveTo,
      });
    }

    const settledEvents = scenario.reservations
      .filter((reservation) => reservation.settled)
      .flatMap((reservation) => reservation.events);
    const settledUnits = settledEvents.reduce((sum, usage) => sum + usage.units, 0);
    const settledMicros = settledEvents.reduce((sum, usage) => sum + usage.costMicros, 0);
    const ledgerBase = {
      tenant_id: tenantId,
      billing_account_id: accountId,
      currency: FIXTURE_CURRENCY,
      safety_reserve_units: 1,
      safety_reserve_micros: 0,
    };
    add(
      'usage_ledger_accounts',
      ledgerId,
      {
        ...ledgerBase,
        review_unit_balance: scenario.grantedUnits,
        monetary_balance_micros: scenario.grantedMicros,
      },
      {
        ...ledgerBase,
        review_unit_balance: scenario.grantedUnits - settledUnits,
        monetary_balance_micros: scenario.grantedMicros - settledMicros,
      },
    );

    for (const reservation of scenario.reservations) {
      const reservationId = fixtureId(`reservation:${scenario.key}:${reservation.key}`);
      const base = {
        tenant_id: tenantId,
        account_id: ledgerId,
        review_run_id: null,
        idempotency_key: keyFor(`${scenario.key}:reservation:${reservation.key}`),
        requested_units: reservation.requestedUnits,
        requested_cost_micros: reservation.requestedCostMicros,
      };
      add(
        'usage_reservations',
        reservationId,
        { ...base, status: 'reserved' },
        {
          ...base,
          reserved_units: reservation.requestedUnits,
          reserved_cost_micros: reservation.requestedCostMicros,
          status: reservation.settled ? 'settled' : 'reserved',
        },
      );
      for (const usage of reservation.events) {
        add('usage_events', fixtureId(`event:${scenario.key}:${reservation.key}:${usage.kind}`), {
          tenant_id: tenantId,
          reservation_id: reservationId,
          review_run_id: null,
          kind: usage.kind,
          units: usage.units,
          cost_micros: usage.costMicros,
          idempotency_key: keyFor(`${scenario.key}:event:${reservation.key}:${usage.kind}`),
          details: { fixture: FIXTURE_NAMESPACE, scenario: scenario.key, kind: usage.kind },
          occurred_at: reservation.occurredAt,
        });
      }
      if (reservation.settled) {
        const used = reservation.events.reduce((sum, usage) => sum + usage.units, 0);
        const usedMicros = reservation.events.reduce((sum, usage) => sum + usage.costMicros, 0);
        add('usage_settlements', fixtureId(`settlement:${scenario.key}:${reservation.key}`), {
          tenant_id: tenantId,
          reservation_id: reservationId,
          settled_units: used,
          settled_cost_micros: usedMicros,
          released_units: reservation.requestedUnits - used,
          released_cost_micros: reservation.requestedCostMicros - usedMicros,
          overage_units: 0,
          overage_cost_micros: 0,
          currency: FIXTURE_CURRENCY,
          details: { fixture: FIXTURE_NAMESPACE, scenario: scenario.key },
          settled_at: reservation.occurredAt,
        });
      }
    }
  }

  return FIXTURE_TABLES.flatMap((table) => rows.filter((row) => row.table === table));
}
