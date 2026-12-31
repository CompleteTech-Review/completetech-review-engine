import { describe, expect, it } from 'vitest';

import { auditEntitlementWindow } from '../src/entitlement-window-audit.js';
import { selectEntitlementAt, type EntitlementInterval } from '../src/entitlement-interval.js';

type Row = EntitlementInterval<string>;

const row = (
  effectiveFrom: number,
  effectiveTo: number | null,
  tenantId = 'tenant-a',
  key = 'reviews',
  value = 'ignored',
): Row => ({ tenantId, key, effectiveFrom, effectiveTo, value });

const audit = (intervals: readonly Row[], from = 0, to = 20) =>
  auditEntitlementWindow(intervals, 'tenant-a', 'reviews', from, to);

describe('auditEntitlementWindow', () => {
  it('reports gaps and nested overlaps with multiplicity', () => {
    expect(audit([row(0, 12), row(3, 9), row(5, 7)])).toEqual({
      gaps: [{ from: 12, to: 20 }],
      overlaps: [
        { from: 3, to: 5, multiplicity: 2 },
        { from: 5, to: 7, multiplicity: 3 },
        { from: 7, to: 9, multiplicity: 2 },
      ],
    });
  });

  it('treats adjacent upgrades as a handoff and preserves a cancellation gap before reinstatement', () => {
    expect(audit([row(0, 5), row(5, 8), row(11, null)])).toEqual({
      gaps: [{ from: 8, to: 11 }],
      overlaps: [],
    });
  });

  it('processes simultaneous end and start events without a false overlap', () => {
    expect(audit([row(0, 10), row(2, 10), row(10, 15), row(10, 18)])).toEqual({
      gaps: [{ from: 18, to: 20 }],
      overlaps: [{ from: 2, to: 15, multiplicity: 2 }],
    });
  });

  it('clips spans to the requested window and handles open-ended intervals', () => {
    expect(audit([row(-5, 4), row(8, null)], 2, 12)).toEqual({
      gaps: [{ from: 4, to: 8 }],
      overlaps: [],
    });
  });

  it('ignores unrelated tenant/key rows, including malformed rows', () => {
    expect(audit([row(2, 10), row(8, 7, 'tenant-b'), row(8, 7, 'tenant-a', 'other')])).toEqual({
      gaps: [
        { from: 0, to: 2 },
        { from: 10, to: 20 },
      ],
      overlaps: [],
    });
  });

  it('rejects invalid windows and malformed intervals in scope', () => {
    for (const [from, to] of [
      [0, 0],
      [2, 1],
      [0.5, 2],
      [0, Infinity],
    ]) {
      expect(() => audit([], from, to)).toThrow();
    }
    expect(() => audit([row(4, 4)])).toThrow('Invalid entitlement interval');
    expect(() => audit([row(4, 3)])).toThrow('Invalid entitlement interval');
  });

  it('matches point selection for every instant in exhaustive small schedules', () => {
    const candidates = [row(0, 1), row(0, 2), row(1, 2), row(1, 3), row(2, 3)];
    for (let mask = 0; mask < 1 << candidates.length; mask += 1) {
      const rows = candidates.filter((_, index) => (mask & (1 << index)) !== 0);
      const result = audit(rows, 0, 3);
      for (let instant = 0; instant < 3; instant += 1) {
        const multiplicity = rows.reduce((count, candidate) => {
          return selectEntitlementAt([candidate], 'tenant-a', 'reviews', instant)
            ? count + 1
            : count;
        }, 0);
        const isGap = result.gaps.some(({ from, to }) => from <= instant && instant < to);
        const overlap = result.overlaps.find(({ from, to }) => from <= instant && instant < to);
        if (multiplicity === 0) expect(isGap).toBe(true);
        else expect(isGap).toBe(false);
        if (multiplicity > 1) expect(overlap?.multiplicity).toBe(multiplicity);
        else expect(overlap).toBeUndefined();

        if (multiplicity > 1) {
          expect(() => selectEntitlementAt(rows, 'tenant-a', 'reviews', instant)).toThrow(
            'Ambiguous',
          );
        } else {
          expect(selectEntitlementAt(rows, 'tenant-a', 'reviews', instant) !== undefined).toBe(
            multiplicity === 1,
          );
        }
      }
    }
  });
});
