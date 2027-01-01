import { calculateSnapshotReviewUnitsV1, type EntitlementInterval } from '@ctr/core';
import { describe, expect, it } from 'vitest';

import { decideEntitlementAdmission } from '../src/entitlement-admission.js';
import { applyEntitlementPlanChange } from '../src/entitlement-interval-changes.js';

const tenantId = 'fictional-tenant';
const otherTenant = 'fictional-other-tenant';
const key = 'review_units_per_period';
const catalog = [
  { planId: 'fictional-basic', reviewUnitAllowance: 10 },
  { planId: 'fictional-standard', reviewUnitAllowance: 20 },
  { planId: 'fictional-premium', reviewUnitAllowance: 30 },
];
const quote = calculateSnapshotReviewUnitsV1([{ additions: 2, deletions: 2 }], 1);

const apply = (
  intervals: readonly EntitlementInterval<number>[],
  change: Parameters<typeof applyEntitlementPlanChange>[0]['change'],
) => applyEntitlementPlanChange({ intervals, catalog, change });

function admission(
  intervals: readonly EntitlementInterval<number>[],
  at: number,
  usedUnits: number,
) {
  return decideEntitlementAdmission({ tenantId, key, at, intervals, quote, usedUnits });
}

describe('entitlement interval changes', () => {
  it('builds upgrade, scheduled downgrade and cancellation boundaries consumed by admission', () => {
    const initial: EntitlementInterval<number>[] = [
      { tenantId, key, effectiveFrom: 0, effectiveTo: null, value: 20 },
      { tenantId: otherTenant, key, effectiveFrom: 0, effectiveTo: null, value: 999 },
    ];

    const upgraded = apply(initial, {
      kind: 'upgrade',
      tenantId,
      key,
      effectiveAt: 100,
      planId: 'fictional-premium',
    });
    expect(upgraded).toEqual([
      { tenantId, key, effectiveFrom: 0, effectiveTo: 100, value: 20 },
      initial[1],
      { tenantId, key, effectiveFrom: 100, effectiveTo: null, value: 30 },
    ]);
    expect(admission(upgraded, 99, 17)).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    expect(admission(upgraded, 100, 17)).toEqual({ allowed: true });
    expect(admission(upgraded, 101, 17)).toEqual({ allowed: true });
    expect(
      apply(upgraded, {
        kind: 'upgrade',
        tenantId,
        key,
        effectiveAt: 100,
        planId: 'fictional-premium',
      }),
    ).toEqual(upgraded);

    const downgraded = apply(upgraded, {
      kind: 'scheduled_downgrade',
      tenantId,
      key,
      effectiveAt: 200,
      planId: 'fictional-basic',
    });
    expect(admission(downgraded, 199, 8)).toEqual({ allowed: true });
    expect(admission(downgraded, 200, 8)).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    expect(admission(downgraded, 201, 8)).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    expect(admission(downgraded, 200, 6)).toEqual({ allowed: true });

    const cancelled = apply(downgraded, { kind: 'cancellation', tenantId, key, effectiveAt: 300 });
    expect(admission(cancelled, 299, 6)).toEqual({ allowed: true });
    expect(admission(cancelled, 300, 6)).toEqual({ allowed: false, reason: 'entitlement_missing' });
    expect(admission(cancelled, 301, 6)).toEqual({ allowed: false, reason: 'entitlement_missing' });
    expect(apply(cancelled, { kind: 'cancellation', tenantId, key, effectiveAt: 300 })).toEqual(
      cancelled,
    );
  });

  it('preserves unrelated history and isolates a second tenant', () => {
    const rows: EntitlementInterval<number>[] = [
      { tenantId, key, effectiveFrom: 0, effectiveTo: 50, value: 5 },
      { tenantId, key, effectiveFrom: 50, effectiveTo: null, value: 20 },
      { tenantId: otherTenant, key, effectiveFrom: 0, effectiveTo: null, value: 1 },
    ];
    const output = apply(rows, {
      kind: 'upgrade',
      tenantId,
      key,
      effectiveAt: 100,
      planId: 'fictional-premium',
    });
    expect(output.slice(0, 2)).toEqual([
      rows[0],
      { tenantId, key, effectiveFrom: 50, effectiveTo: 100, value: 20 },
    ]);
    expect(output[2]).toEqual({
      tenantId: otherTenant,
      key,
      effectiveFrom: 0,
      effectiveTo: null,
      value: 1,
    });
    expect(
      decideEntitlementAdmission({
        tenantId: otherTenant,
        key,
        at: 100,
        intervals: output,
        quote,
        usedUnits: 0,
      }),
    ).toEqual({ allowed: false, reason: 'insufficient_capacity' });
  });

  it('refuses unknown plans, mismatched classifications, conflicting schedules and ambiguous rows', () => {
    const rows = [{ tenantId, key, effectiveFrom: 0, effectiveTo: null, value: 20 }];
    expect(() =>
      apply(rows, {
        kind: 'upgrade',
        tenantId,
        key,
        effectiveAt: 10,
        planId: 'missing',
      }),
    ).toThrow('Unknown plan');
    expect(() =>
      apply(rows, {
        kind: 'upgrade',
        tenantId,
        key,
        effectiveAt: 10,
        planId: 'fictional-basic',
      }),
    ).toThrow('Plan allowance');
    expect(() =>
      apply(rows, {
        kind: 'scheduled_downgrade',
        tenantId,
        key,
        effectiveAt: 10,
        planId: 'fictional-premium',
      }),
    ).toThrow('Plan allowance');
    expect(() =>
      apply([...rows, { tenantId, key, effectiveFrom: 30, effectiveTo: null, value: 5 }], {
        kind: 'cancellation',
        tenantId,
        key,
        effectiveAt: 10,
      }),
    ).toThrow('Ambiguous');
    expect(() =>
      apply(rows, {
        kind: 'cancellation',
        tenantId,
        key,
        effectiveAt: 10,
      }),
    ).not.toThrow();
    const scheduled = [
      { tenantId, key, effectiveFrom: 0, effectiveTo: 20, value: 20 },
      { tenantId, key, effectiveFrom: 20, effectiveTo: null, value: 10 },
    ];
    expect(() =>
      apply(scheduled, {
        kind: 'upgrade',
        tenantId,
        key,
        effectiveAt: 10,
        planId: 'fictional-premium',
      }),
    ).toThrow('Conflicting future schedule');
  });
});
