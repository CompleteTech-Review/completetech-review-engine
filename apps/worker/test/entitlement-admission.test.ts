import { type EntitlementInterval } from '@ctr/core';
import { describe, expect, it } from 'vitest';

import {
  decideEntitlementAdmission,
  type EntitlementAdmissionInput,
} from '../src/entitlement-admission.js';

const row = (
  value: number,
  effectiveFrom = 0,
  effectiveTo: number | null = null,
): EntitlementInterval<number> => ({
  tenantId: 'tenant-a',
  key: 'review-units',
  effectiveFrom,
  effectiveTo,
  value,
});
const input = (): EntitlementAdmissionInput => ({
  tenantId: 'tenant-a',
  key: 'review-units',
  at: 99,
  intervals: [row(20, 0, 100), row(10, 100)],
  quote: { formulaVersion: 1, additions: 3, deletions: 2, presetDepthFactor: 2, reviewUnits: 10 },
  usedUnits: 8,
});

describe('offline entitlement admission', () => {
  it('uses the effective interval exactly at a scheduled downgrade', () => {
    expect(decideEntitlementAdmission(input())).toEqual({ allowed: true });
    expect(decideEntitlementAdmission({ ...input(), at: 100 })).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
  });
  it('allows exact remaining capacity and denies any excess', () => {
    expect(decideEntitlementAdmission({ ...input(), usedUnits: 10 })).toEqual({ allowed: true });
    expect(decideEntitlementAdmission({ ...input(), usedUnits: 11 })).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
  });
  it('denies missing and expired entitlements and isolates tenants and keys', () => {
    expect(decideEntitlementAdmission({ ...input(), intervals: [row(20, 0, 99)] })).toEqual({
      allowed: false,
      reason: 'entitlement_missing',
    });
    expect(
      decideEntitlementAdmission({
        ...input(),
        intervals: [
          { ...row(100), tenantId: 'tenant-b' },
          { ...row(100), key: 'other' },
        ],
      }),
    ).toEqual({ allowed: false, reason: 'entitlement_missing' });
    expect(
      decideEntitlementAdmission({
        ...input(),
        intervals: [row(20), { ...row(0), tenantId: 'tenant-b' }],
      }),
    ).toEqual({ allowed: true });
  });
  it('fails closed on ambiguous or invalid inputs', () => {
    const base = input();
    const invalid: EntitlementAdmissionInput[] = [
      { ...base, intervals: [row(20), row(10)] },
      { ...base, intervals: [row(20, 10, 10)] },
      { ...base, intervals: [row(-1)] },
      { ...base, intervals: [row(Number.MAX_SAFE_INTEGER + 1)] },
      { ...base, at: NaN },
      { ...base, tenantId: '' },
      { ...base, usedUnits: -1 },
      { ...base, usedUnits: -0 },
      { ...base, usedUnits: 0.5 },
      { ...base, quote: { ...base.quote, reviewUnits: 0 } },
      { ...base, quote: { ...base.quote, additions: -1 } },
      { ...base, quote: { ...base.quote, formulaVersion: 2 as 1 } },
    ];
    for (const value of invalid)
      expect(decideEntitlementAdmission(value)).toEqual({ allowed: false, reason: 'invalid_data' });
  });
  it('validates limits in every matching interval, including inactive ones', () => {
    const base = input();
    for (const { at, intervals } of [
      { at: 100, intervals: [row(-1, 0, 100), row(20, 100)] },
      { at: 99, intervals: [row(20, 0, 100), row(-1, 100)] },
      { at: 100, intervals: [row(-1, 0, 99)] },
    ]) {
      expect(decideEntitlementAdmission({ ...base, at, intervals })).toEqual({
        allowed: false,
        reason: 'invalid_data',
      });
    }
    expect(
      decideEntitlementAdmission({
        ...base,
        intervals: [row(20), { ...row(-1), tenantId: 'tenant-b' }, { ...row(-1), key: 'other' }],
      }),
    ).toEqual({ allowed: true });
  });
  it('does not mutate supplied data on refusal', () => {
    const value = input();
    const before = structuredClone(value);
    expect(decideEntitlementAdmission({ ...value, usedUnits: 20 }).allowed).toBe(false);
    expect(value).toEqual(before);
  });
});
