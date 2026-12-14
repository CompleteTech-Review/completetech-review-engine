import { describe, expect, it } from 'vitest';

import { selectEntitlementAt, type EntitlementInterval } from '../src/index.js';

const row = (
  value: string,
  effectiveFrom: number,
  effectiveTo: number | null,
): EntitlementInterval<string> => ({
  tenantId: 'fictional-tenant',
  key: 'fictional-feature',
  value,
  effectiveFrom,
  effectiveTo,
});
const select = (rows: readonly EntitlementInterval<string>[], at: number) =>
  selectEntitlementAt(rows, 'fictional-tenant', 'fictional-feature', at)?.value;

describe('selectEntitlementAt', () => {
  it('switches adjacent fictional plans exactly at the effective instant regardless of order', () => {
    const rows = [row('plan-b', 100, null), row('plan-a', 0, 100)];
    expect(select(rows, -1)).toBeUndefined();
    expect(select(rows, 99)).toBe('plan-a');
    expect(select(rows, 100)).toBe('plan-b');
    expect(select(rows, 101)).toBe('plan-b');
  });

  it('returns no entitlement at cancellation or in a gap', () => {
    const rows = [row('plan-a', 0, 100), row('plan-b', 200, 300)];
    expect(select(rows, 99)).toBe('plan-a');
    expect(select(rows, 100)).toBeUndefined();
    expect(select(rows, 199)).toBeUndefined();
    expect(select(rows, 200)).toBe('plan-b');
    expect(select(rows, 300)).toBeUndefined();
  });

  it('isolates tenant and key and rejects ambiguous active rows', () => {
    const original = row('plan-a', 0, null);
    expect(
      select([original, { ...original, tenantId: 'other' }, { ...original, key: 'other' }], 1),
    ).toBe('plan-a');
    expect(() => select([original, row('plan-b', 1, 10)], 1)).toThrow('Ambiguous');
  });

  it('rejects invalid instants and malformed intervals in the requested scope', () => {
    for (const invalid of [NaN, Infinity, 0.5]) {
      expect(() => select([row('plan-a', 0, null)], invalid)).toThrow();
      expect(() => select([row('plan-a', invalid, null)], 0)).toThrow();
    }
    expect(() => select([row('plan-a', 10, 10)], 0)).toThrow();
    expect(() => select([row('plan-a', 10, 9)], 0)).toThrow();
    expect(() => selectEntitlementAt([], '', 'key', 0)).toThrow();
  });
});
