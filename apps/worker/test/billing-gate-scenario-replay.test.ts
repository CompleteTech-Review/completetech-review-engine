import {
  compareLedgerReplay,
  createLedgerPosting,
  reconcileLedgerPostings,
  type EntitlementInterval,
  type LedgerLeg,
  type LedgerMovement,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';

import {
  decideEntitlementAdmission,
  type ReviewUnitQuoteV1,
} from '../src/entitlement-admission.js';

const tenantId = 'fictional-billing-tenant';
const entitlementKey = 'review_units_per_period';
const upgradeAt = 100;
const cancellationAt = 200;
const intervals: EntitlementInterval<number>[] = [
  { tenantId, key: entitlementKey, effectiveFrom: 0, effectiveTo: upgradeAt, value: 10 },
  {
    tenantId,
    key: entitlementKey,
    effectiveFrom: upgradeAt,
    effectiveTo: cancellationAt,
    value: 20,
  },
];
const quote: ReviewUnitQuoteV1 = {
  formulaVersion: 1,
  additions: 2,
  deletions: 2,
  presetDepthFactor: 1,
  reviewUnits: 4,
};
const debit: LedgerMovement = {
  tenantId,
  key: 'review:stable-debit-1',
  debitAccount: 'review-units',
  creditAccount: 'provider-clearing',
  units: 40_000n,
};
const refund: LedgerMovement = {
  tenantId,
  key: 'refund:stable-refund-1',
  debitAccount: 'provider-clearing',
  creditAccount: 'review-units',
  units: 40_000n,
};

const movementKey = (movement: LedgerMovement) => `${movement.tenantId}\0${movement.key}`;

class LocalJournal {
  readonly movements = new Map<string, LedgerLeg[]>();
  newMovementCount = 0;
  private loseNextAckFor: string | undefined;

  loseNextAcknowledgement(movement: LedgerMovement): void {
    this.loseNextAckFor = movementKey(movement);
  }

  post(movement: LedgerMovement): boolean {
    const key = movementKey(movement);
    const retained = this.movements.get(key);
    if (retained) {
      if (!compareLedgerReplay(movement, retained)) throw new Error('Conflicting movement key');
      return false;
    }

    const legs = createLedgerPosting(movement);
    this.movements.set(key, legs);
    this.newMovementCount += 1;
    if (this.loseNextAckFor === key) {
      this.loseNextAckFor = undefined;
      throw new Error('Acknowledgement lost after local commit');
    }
    return true;
  }

  allLegs(): LedgerLeg[] {
    return [...this.movements.values()].flat();
  }

  balances(): Record<string, bigint> {
    return this.allLegs().reduce<Record<string, bigint>>((totals, leg) => {
      totals[leg.account] = (totals[leg.account] ?? 0n) + leg.units;
      return totals;
    }, {});
  }
}

function admission(at: number, usedUnits: number) {
  return decideEntitlementAdmission({
    tenantId,
    key: entitlementKey,
    at,
    intervals,
    quote,
    usedUnits,
  });
}

describe('offline billing gate scenario replay', () => {
  it('replays admission and debit/refund notifications across upgrade and cancellation', () => {
    // Same quote, with caller supplied usage snapshots at each boundary.
    expect(admission(upgradeAt - 1, 6)).toEqual({ allowed: true });
    expect(admission(upgradeAt, 16)).toEqual({ allowed: true });
    expect(admission(upgradeAt - 1, 7)).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    expect(admission(cancellationAt - 1, 6)).toEqual({ allowed: true });
    expect(admission(cancellationAt, 6)).toEqual({
      allowed: false,
      reason: 'entitlement_missing',
    });
    expect(admission(cancellationAt + 1, 6)).toEqual({
      allowed: false,
      reason: 'entitlement_missing',
    });

    const journal = new LocalJournal();
    journal.loseNextAcknowledgement(debit);
    expect(() => journal.post(debit)).toThrow('Acknowledgement lost after local commit');
    // Duplicate notification after uncertain acknowledgement observes the committed pair.
    expect(journal.post(debit)).toBe(false);
    expect(journal.post(debit)).toBe(false);
    expect(journal.newMovementCount).toBe(1);
    expect(journal.movements.size).toBe(1);

    const conflictingDebit = { ...debit, units: 40_001n };
    expect(() => journal.post(conflictingDebit)).toThrow('Conflicting movement key');
    expect(journal.newMovementCount).toBe(1);
    expect(journal.movements.size).toBe(1);

    // A retry after cancellation is denied at admission and cannot create a debit.
    const cancelledRetry = admission(cancellationAt, 6);
    expect(cancelledRetry).toEqual({ allowed: false, reason: 'entitlement_missing' });
    if (cancelledRetry.allowed) journal.post(debit);
    expect(journal.newMovementCount).toBe(1);

    // Refund has its own stable key and posts regardless of the current entitlement.
    expect(journal.post(refund)).toBe(true);
    expect(journal.post(refund)).toBe(false);
    expect(journal.movements.size).toBe(2);
    expect(journal.newMovementCount).toBe(2);
    expect(journal.balances()).toEqual({ 'review-units': 0n, 'provider-clearing': 0n });
    expect(reconcileLedgerPostings(journal.allLegs())).toEqual([]);
    expect(journal.allLegs()).toHaveLength(4);
    expect([...journal.movements.keys()].sort()).toEqual(
      [movementKey(debit), movementKey(refund)].sort(),
    );
  });
});
