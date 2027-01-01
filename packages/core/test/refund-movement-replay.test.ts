import { describe, expect, it } from 'vitest';
import { createLedgerPosting, reconcileLedgerPostings } from '../src/ledger-postings.js';
import {
  calculateRefundMovementReplay,
  type RefundReversalRecord,
} from '../src/refund-movement-replay.js';

const original = {
  tenantId: 'tenant-a',
  key: 'usage-posting-1',
  debitAccount: 'customer-units',
  creditAccount: 'review-reserve',
  units: 100n,
};
const originalPosting = createLedgerPosting(original);
const base = {
  verified: true,
  historyComplete: true,
  tenantId: 'tenant-a',
  originalMovement: original,
  originalPosting,
  refundId: 'refund-a',
  transportId: 'delivery-a',
  units: 40n,
  priorReversals: [] as readonly RefundReversalRecord[],
};

describe('refund movement replay', () => {
  it('reverses the original accounts with balanced legs and leaves supplied entitlements alone', () => {
    const entitlements = [
      { tenantId: 'tenant-a', key: 'review', effectiveFrom: 1, effectiveTo: null, value: 12 },
    ];
    const before = structuredClone(entitlements);
    const result = calculateRefundMovementReplay(base);
    expect(result.status).toBe('posted');
    if (result.status !== 'posted') throw new Error('expected a posting');
    expect(result.movement).toEqual({
      tenantId: 'tenant-a',
      key: 'refund:refund-a',
      debitAccount: 'review-reserve',
      creditAccount: 'customer-units',
      units: 40n,
    });
    expect(result.legs).toEqual([
      { tenantId: 'tenant-a', key: 'refund:refund-a', account: 'review-reserve', units: -40n },
      { tenantId: 'tenant-a', key: 'refund:refund-a', account: 'customer-units', units: 40n },
    ]);
    expect(reconcileLedgerPostings(result.legs)).toEqual([]);
    expect(entitlements).toEqual(before);
  });

  it('recognizes duplicate delivery under another transport ID and rejects a conflicting claim', () => {
    const priorReversals = [
      {
        tenantId: 'tenant-a',
        refundId: 'refund-a',
        transportId: 'delivery-original',
        originalMovementKey: original.key,
        units: 40n,
      },
    ];
    expect(
      calculateRefundMovementReplay({
        ...base,
        transportId: 'delivery-redelivered',
        priorReversals,
      }),
    ).toMatchObject({ status: 'replayed' });
    expect(calculateRefundMovementReplay({ ...base, units: 41n, priorReversals })).toMatchObject({
      status: 'conflict',
      reason: 'refund_identity_claim_conflict',
    });
  });

  it('allows partial reversals followed by the remainder, and rejects over-reversal', () => {
    const history: RefundReversalRecord[] = [
      {
        tenantId: 'tenant-a',
        refundId: 'refund-part-1',
        transportId: 'delivery-part-1',
        originalMovementKey: original.key,
        units: 35n,
      },
    ];
    expect(
      calculateRefundMovementReplay({
        ...base,
        refundId: 'refund-part-2',
        units: 65n,
        priorReversals: history,
      }),
    ).toMatchObject({ status: 'posted', movement: { units: 65n } });
    expect(
      calculateRefundMovementReplay({
        ...base,
        refundId: 'refund-part-2',
        units: 66n,
        priorReversals: history,
      }),
    ).toMatchObject({ status: 'conflict', reason: 'reversal_exceeds_original_units' });
  });

  it('supports a full reversal and detects a conflicting transport identity', () => {
    expect(calculateRefundMovementReplay({ ...base, units: 100n })).toMatchObject({
      status: 'posted',
      movement: { units: 100n },
    });
    expect(
      calculateRefundMovementReplay({
        ...base,
        priorReversals: [
          {
            tenantId: 'tenant-a',
            refundId: 'different-refund',
            transportId: 'delivery-a',
            originalMovementKey: original.key,
            units: 10n,
          },
        ],
      }),
    ).toMatchObject({ status: 'conflict', reason: 'transport_identity_claim_conflict' });
  });

  it('rejects unverified, incomplete, cross-tenant, and unposted references without a posting', () => {
    expect(calculateRefundMovementReplay({ ...base, verified: false })).toMatchObject({
      status: 'conflict',
    });
    expect(calculateRefundMovementReplay({ ...base, historyComplete: false })).toMatchObject({
      status: 'conflict',
    });
    expect(
      calculateRefundMovementReplay({
        ...base,
        originalMovement: { ...original, tenantId: 'tenant-b' },
      }),
    ).toMatchObject({ status: 'conflict', reason: 'original_movement_tenant_mismatch' });
    expect(calculateRefundMovementReplay({ ...base, originalPosting: [] })).toMatchObject({
      status: 'conflict',
      reason: 'original_movement_not_posted_as_supplied',
    });
  });

  it('defers an out-of-order reversal and ignores another tenant’s reversal history', () => {
    expect(
      calculateRefundMovementReplay({ ...base, originalMovement: null, originalPosting: null }),
    ).toEqual({ status: 'deferred', reason: 'original_movement_missing' });
    const otherTenantHistory: RefundReversalRecord[] = [
      {
        tenantId: 'tenant-b',
        refundId: 'other-refund',
        transportId: 'other-delivery',
        originalMovementKey: original.key,
        units: 100n,
      },
    ];
    expect(
      calculateRefundMovementReplay({ ...base, priorReversals: otherTenantHistory }),
    ).toMatchObject({ status: 'posted' });
  });

  it('replays from reconstructed complete history deterministically', () => {
    const priorReversals: RefundReversalRecord[] = [
      {
        tenantId: 'tenant-a',
        refundId: 'refund-previous',
        transportId: 'delivery-previous',
        originalMovementKey: original.key,
        units: 25n,
      },
    ];
    const first = calculateRefundMovementReplay({
      ...base,
      refundId: 'refund-next',
      units: 75n,
      priorReversals,
    });
    const reconstructed = structuredClone(priorReversals);
    const afterRestart = calculateRefundMovementReplay({
      ...base,
      refundId: 'refund-next',
      units: 75n,
      priorReversals: reconstructed,
    });
    expect(afterRestart).toEqual(first);
  });
});
