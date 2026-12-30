import { calculateSnapshotReviewUnitsV1, type EntitlementInterval } from '@ctr/core';
import { describe, expect, it } from 'vitest';

import { decideEntitlementAdmission } from '../src/entitlement-admission.js';

const tenantId = 'fictional-tenant-entitlement-replay';
const otherTenantId = 'fictional-tenant-unrelated';
const entitlementKey = 'review_units_per_period';
const downgradeAt = 100;
const upgradeAt = 200;
const cancellationAt = 300;

// These rows follow the pending-change fixture's half-open successor pattern.
// The final row follows the cancelled fixture pattern and has no successor.
const rows: EntitlementInterval<number>[] = [
  { tenantId, key: entitlementKey, effectiveFrom: 0, effectiveTo: downgradeAt, value: 20 },
  {
    tenantId,
    key: entitlementKey,
    effectiveFrom: downgradeAt,
    effectiveTo: upgradeAt,
    value: 10,
  },
  {
    tenantId,
    key: entitlementKey,
    effectiveFrom: upgradeAt,
    effectiveTo: cancellationAt,
    value: 20,
  },
  { tenantId: otherTenantId, key: entitlementKey, effectiveFrom: 0, effectiveTo: null, value: 999 },
];

const quote = calculateSnapshotReviewUnitsV1([{ additions: 2, deletions: 2 }], 1);
const usedUnits = 12;

function decide(at: number) {
  return decideEntitlementAdmission({
    tenantId,
    key: entitlementKey,
    at,
    intervals: rows,
    quote,
    usedUnits,
  });
}

describe('offline entitlement change replay', () => {
  it('evaluates the same snapshot quote immediately before, at, and after each transition', () => {
    expect(quote).toEqual({
      formulaVersion: 1,
      additions: 2,
      deletions: 2,
      presetDepthFactor: 1,
      reviewUnits: 4,
    });

    // Pending downgrade: the old allowance applies before its effective instant.
    expect(decide(downgradeAt - 1)).toEqual({ allowed: true });
    expect(decide(downgradeAt)).toEqual({ allowed: false, reason: 'insufficient_capacity' });
    expect(decide(downgradeAt + 1)).toEqual({ allowed: false, reason: 'insufficient_capacity' });

    // The synthetic upgrade restores enough capacity for this previously refused request.
    expect(decide(upgradeAt - 1)).toEqual({ allowed: false, reason: 'insufficient_capacity' });
    expect(decide(upgradeAt)).toEqual({ allowed: true });
    expect(decide(upgradeAt + 1)).toEqual({ allowed: true });

    // Cancellation ends the last interval, leaving no active entitlement row.
    expect(decide(cancellationAt - 1)).toEqual({ allowed: true });
    expect(decide(cancellationAt)).toEqual({ allowed: false, reason: 'entitlement_missing' });
    expect(decide(cancellationAt + 1)).toEqual({ allowed: false, reason: 'entitlement_missing' });
  });

  it('replays decisions without changing usage, the quote, or entitlement rows', () => {
    const snapshot = { rows: structuredClone(rows), quote: structuredClone(quote), usedUnits };
    const instants = [99, 100, 101, 199, 200, 201, 299, 300, 301];
    const firstPass = instants.map(decide);

    for (let replay = 0; replay < 3; replay += 1) {
      expect(instants.map(decide)).toEqual(firstPass);
    }
    expect({ rows, quote, usedUnits }).toEqual(snapshot);
  });

  it('does not borrow the unrelated tenant allowance when the fictional tenant has no active row', () => {
    expect(
      decideEntitlementAdmission({
        tenantId,
        key: entitlementKey,
        at: cancellationAt,
        intervals: [rows[3]!],
        quote,
        usedUnits,
      }),
    ).toEqual({ allowed: false, reason: 'entitlement_missing' });
  });
});
