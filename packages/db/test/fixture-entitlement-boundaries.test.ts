import { selectEntitlementAt, type EntitlementInterval } from '@ctr/core';
import { describe, expect, it } from 'vitest';

import { FIXTURE_SCENARIOS, FIXTURE_TIMELINE } from '../src/fixtures/billing-scenarios.js';

type QuotaKey = 'review_units_per_period' | 'repository_limit';
type QuotaValues = Readonly<Record<QuotaKey, number>>;

const quotaKeys: readonly QuotaKey[] = ['review_units_per_period', 'repository_limit'];
const cancelledAt = Date.parse(FIXTURE_TIMELINE.cancelledAt);
const pendingChangeAt = Date.parse(FIXTURE_TIMELINE.pendingChangeAt);
const nextPeriodEnd = Date.parse(FIXTURE_TIMELINE.nextPeriodEnd);

function rowsForScenario(key: 'cancelled' | 'pending-change'): EntitlementInterval<number>[] {
  const scenario = FIXTURE_SCENARIOS.find((candidate) => candidate.key === key);
  if (!scenario) throw new Error(`Missing ${key} fixture`);
  return scenario.entitlements.map((entitlement) => ({
    tenantId: `fixture-${key}`,
    key: entitlement.key,
    value: entitlement.value,
    effectiveFrom: Date.parse(entitlement.effectiveFrom),
    effectiveTo: entitlement.effectiveTo === null ? null : Date.parse(entitlement.effectiveTo),
  }));
}

function interleave<T>(left: readonly T[], right: readonly T[]): T[] {
  return left
    .flatMap((row, index) => (right[index] === undefined ? [row] : [row, right[index]!]))
    .concat(left.length < right.length ? right.slice(left.length) : []);
}

function selectedQuotas(
  rows: readonly EntitlementInterval<number>[],
  tenantId: string,
  at: number,
): Partial<Record<QuotaKey, number>> {
  return Object.fromEntries(
    quotaKeys.flatMap((key) => {
      const selected = selectEntitlementAt(rows, tenantId, key, at);
      return selected === undefined ? [] : [[key, selected.value]];
    }),
  );
}

describe('fixture entitlement cancellation and scheduled-change boundaries', () => {
  it('evaluates both fixture quotas at cancellation, change, and successor period boundaries', () => {
    const cancelledRows = rowsForScenario('cancelled');
    const pendingRows = rowsForScenario('pending-change');
    const rows = interleave(cancelledRows, pendingRows);
    const reverseRows = [...rows].reverse();

    const expectations: readonly {
      tenantId: string;
      at: number;
      quotas: QuotaValues | Record<string, never>;
    }[] = [
      {
        tenantId: 'fixture-cancelled',
        at: cancelledAt - 1,
        quotas: { review_units_per_period: 25, repository_limit: 5 },
      },
      { tenantId: 'fixture-cancelled', at: cancelledAt, quotas: {} },
      { tenantId: 'fixture-cancelled', at: cancelledAt + 1, quotas: {} },
      {
        tenantId: 'fixture-pending-change',
        at: pendingChangeAt - 1,
        quotas: { review_units_per_period: 500, repository_limit: 25 },
      },
      {
        tenantId: 'fixture-pending-change',
        at: pendingChangeAt,
        quotas: { review_units_per_period: 10, repository_limit: 1 },
      },
      {
        tenantId: 'fixture-pending-change',
        at: pendingChangeAt + 1,
        quotas: { review_units_per_period: 10, repository_limit: 1 },
      },
      {
        tenantId: 'fixture-pending-change',
        at: nextPeriodEnd - 1,
        quotas: { review_units_per_period: 10, repository_limit: 1 },
      },
      {
        tenantId: 'fixture-pending-change',
        at: nextPeriodEnd,
        quotas: { review_units_per_period: 10, repository_limit: 1 },
      },
      {
        tenantId: 'fixture-pending-change',
        at: nextPeriodEnd + 1,
        quotas: { review_units_per_period: 10, repository_limit: 1 },
      },
    ];

    for (const { tenantId, at, quotas } of expectations) {
      expect(selectedQuotas(rows, tenantId, at), `${tenantId} at ${at}`).toEqual(quotas);
      expect(selectedQuotas(reverseRows, tenantId, at), `reversed ${tenantId} at ${at}`).toEqual(
        quotas,
      );
    }
  });

  it('keeps a gap absent and rejects overlapping intervals as negative controls', () => {
    const gap: EntitlementInterval<number>[] = [
      {
        tenantId: 'gap',
        key: 'review_units_per_period',
        value: 25,
        effectiveFrom: 0,
        effectiveTo: 10,
      },
      {
        tenantId: 'gap',
        key: 'review_units_per_period',
        value: 10,
        effectiveFrom: 20,
        effectiveTo: null,
      },
    ];
    expect(selectEntitlementAt(gap, 'gap', 'review_units_per_period', 15)).toBeUndefined();

    const overlap: EntitlementInterval<number>[] = [
      {
        tenantId: 'overlap',
        key: 'review_units_per_period',
        value: 25,
        effectiveFrom: 0,
        effectiveTo: 20,
      },
      {
        tenantId: 'overlap',
        key: 'review_units_per_period',
        value: 10,
        effectiveFrom: 10,
        effectiveTo: null,
      },
    ];
    expect(() => selectEntitlementAt(overlap, 'overlap', 'review_units_per_period', 15)).toThrow(
      'Ambiguous active entitlement intervals',
    );
  });

  it('does not mutate fixture rows or combine old and successor quota values on repeat evaluation', () => {
    const rows = interleave(rowsForScenario('cancelled'), rowsForScenario('pending-change'));
    const original = structuredClone(rows);
    for (let pass = 0; pass < 3; pass += 1) {
      expect(selectedQuotas(rows, 'fixture-pending-change', pendingChangeAt - 1)).toEqual({
        review_units_per_period: 500,
        repository_limit: 25,
      });
      expect(selectedQuotas(rows, 'fixture-pending-change', pendingChangeAt)).toEqual({
        review_units_per_period: 10,
        repository_limit: 1,
      });
      expect(rows).toEqual(original);
    }
  });
});
