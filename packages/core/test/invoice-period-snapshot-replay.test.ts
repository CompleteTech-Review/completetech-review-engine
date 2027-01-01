import { describe, expect, it } from 'vitest';
import {
  invoicePeriodUsage,
  type InvoicePeriodInput,
  type InvoiceUsageRecord,
} from '../src/invoice-period-usage.js';
import {
  reconcileInvoicePeriodSnapshots,
  type InvoicePeriodBucketReconciliation,
} from '../src/invoice-period-snapshot-replay.js';

const scope = {
  tenantId: 'tenant-1',
  accountId: 'account-1',
  billingMode: 'enterprise_invoice',
} as const;

const janPeriod = {
  start: Date.UTC(2026, 0, 1, 0, 0, 0, 0),
  end: Date.UTC(2026, 1, 1, 0, 0, 0, 0),
};

const febPeriod = {
  start: Date.UTC(2026, 1, 1, 0, 0, 0, 0),
  end: Date.UTC(2026, 2, 1, 0, 0, 0, 0),
};

const usage = (id: string, occurredAt: number, units = 10_000n): InvoiceUsageRecord => ({
  ...scope,
  kind: 'usage',
  id,
  occurredAt,
  units,
});

const reservation = (
  id: string,
  occurredAt: number,
  status: 'open' | 'closed',
  units = 20_000n,
): InvoiceUsageRecord => ({
  ...scope,
  kind: 'reservation',
  id,
  occurredAt,
  units,
  status,
});

const quote = (id: string, occurredAt: number, units = 30_000n): InvoiceUsageRecord => ({
  ...scope,
  kind: 'quote',
  id,
  occurredAt,
  units,
});

const snapshot = (
  records: readonly InvoiceUsageRecord[],
  period = janPeriod,
  overrides: Partial<Omit<InvoicePeriodInput, 'records' | 'period'>> = {},
): InvoicePeriodInput => ({
  ...scope,
  ...overrides,
  period: { ...period },
  records,
});

function sumDeltas<K extends 'usage' | 'reservation' | 'quote'>(
  bucket: InvoicePeriodBucketReconciliation<K>,
): bigint {
  return [...bucket.added, ...bucket.removed, ...bucket.changed].reduce(
    (total, entry) => total + entry.deltaUnits,
    0n,
  );
}

describe('reconcileInvoicePeriodSnapshots', () => {
  it('reconciles a reservation closing after period end without leaking post-period usage', () => {
    const beforeUsage = usage('u-jan', Date.UTC(2026, 0, 15, 12, 0, 0, 0), 12_500n);
    const openReservation = reservation('rev-1', janPeriod.end - 1, 'open', 25_000n);
    const closedReservation = reservation('rev-1', janPeriod.end - 1, 'closed', 25_000n);
    const janQuote = quote('q-jan', Date.UTC(2026, 0, 15, 11, 59, 0, 0), 25_000n);
    const postPeriodUsage = usage('rev-1', janPeriod.end + 5_000, 18_000n);

    const before = snapshot([beforeUsage, openReservation, janQuote], janPeriod);
    const after = snapshot([beforeUsage, closedReservation, janQuote, postPeriodUsage], janPeriod);

    const result = reconcileInvoicePeriodSnapshots({ before, after });

    expect(result.before).toEqual(invoicePeriodUsage(before));
    expect(result.after).toEqual(invoicePeriodUsage(after));
    expect(result.tenantId).toBe(scope.tenantId);
    expect(result.accountId).toBe(scope.accountId);
    expect(result.billingMode).toBe('enterprise_invoice');
    expect(result.period).toEqual(janPeriod);

    expect(result.committedUsage).toEqual({
      kind: 'usage',
      beforeUnits: 12_500n,
      afterUnits: 12_500n,
      deltaUnits: 0n,
      added: [],
      removed: [],
      changed: [],
    });

    expect(result.outstandingReservations).toEqual({
      kind: 'reservation',
      beforeUnits: 25_000n,
      afterUnits: 0n,
      deltaUnits: -25_000n,
      added: [],
      removed: [
        {
          kind: 'reservation',
          id: 'rev-1',
          change: 'removed',
          reason: 'reservation_closed',
          beforeUnits: 25_000n,
          afterUnits: 0n,
          deltaUnits: -25_000n,
          beforeRecord: openReservation,
          afterRecord: closedReservation,
        },
      ],
      changed: [],
    });

    expect(result.quotedEstimates).toEqual({
      kind: 'quote',
      beforeUnits: 25_000n,
      afterUnits: 25_000n,
      deltaUnits: 0n,
      added: [],
      removed: [],
      changed: [],
    });

    // Replaying the following period attributes post-period usage there while ignoring the earlier reservation.
    const nextPeriod = reconcileInvoicePeriodSnapshots({
      before: snapshot(before.records, febPeriod),
      after: snapshot(after.records, febPeriod),
    });
    expect(nextPeriod.outstandingReservations).toEqual({
      kind: 'reservation',
      beforeUnits: 0n,
      afterUnits: 0n,
      deltaUnits: 0n,
      added: [],
      removed: [],
      changed: [],
    });
    expect(nextPeriod.committedUsage).toEqual({
      kind: 'usage',
      beforeUnits: 0n,
      afterUnits: 18_000n,
      deltaUnits: 18_000n,
      added: [
        {
          kind: 'usage',
          id: 'rev-1',
          change: 'added',
          reason: 'record_added',
          beforeUnits: 0n,
          afterUnits: 18_000n,
          deltaUnits: 18_000n,
          beforeRecord: null,
          afterRecord: postPeriodUsage,
        },
      ],
      removed: [],
      changed: [],
    });
  });

  it('keeps committed usage, reservations and quotes separate even with identical IDs', () => {
    const openRes = reservation('shared-id', janPeriod.start + 100, 'open', 20_000n);
    const closedRes = reservation('shared-id', janPeriod.start + 100, 'closed', 20_000n);
    const independentUsage = usage('shared-id', janPeriod.start + 200, 17_500n);
    const beforeQuote = quote('shared-id', janPeriod.start + 50, 30_000n);
    const afterQuote = quote('shared-id', janPeriod.start + 50, 22_000n);

    const before = snapshot([openRes, beforeQuote]);
    const after = snapshot([closedRes, independentUsage, afterQuote]);
    const result = reconcileInvoicePeriodSnapshots({ before, after });

    expect(result.before).toEqual(invoicePeriodUsage(before));
    expect(result.after).toEqual(invoicePeriodUsage(after));

    expect(result.committedUsage.beforeUnits).toBe(0n);
    expect(result.committedUsage.afterUnits).toBe(17_500n);
    expect(result.committedUsage.deltaUnits).toBe(17_500n);
    expect(result.committedUsage.added).toEqual([
      {
        kind: 'usage',
        id: 'shared-id',
        change: 'added',
        reason: 'record_added',
        beforeUnits: 0n,
        afterUnits: 17_500n,
        deltaUnits: 17_500n,
        beforeRecord: null,
        afterRecord: independentUsage,
      },
    ]);

    expect(result.outstandingReservations.beforeUnits).toBe(20_000n);
    expect(result.outstandingReservations.afterUnits).toBe(0n);
    expect(result.outstandingReservations.deltaUnits).toBe(-20_000n);
    expect(result.outstandingReservations.removed).toEqual([
      {
        kind: 'reservation',
        id: 'shared-id',
        change: 'removed',
        reason: 'reservation_closed',
        beforeUnits: 20_000n,
        afterUnits: 0n,
        deltaUnits: -20_000n,
        beforeRecord: openRes,
        afterRecord: closedRes,
      },
    ]);

    expect(result.quotedEstimates.beforeUnits).toBe(30_000n);
    expect(result.quotedEstimates.afterUnits).toBe(22_000n);
    expect(result.quotedEstimates.deltaUnits).toBe(-8_000n);
    expect(result.quotedEstimates.changed).toEqual([
      {
        kind: 'quote',
        id: 'shared-id',
        change: 'changed',
        reason: 'units_changed',
        beforeUnits: 30_000n,
        afterUnits: 22_000n,
        deltaUnits: -8_000n,
        beforeRecord: beforeQuote,
        afterRecord: afterQuote,
      },
    ]);

    expect(sumDeltas(result.committedUsage)).toBe(result.committedUsage.deltaUnits);
    expect(sumDeltas(result.outstandingReservations)).toBe(
      result.outstandingReservations.deltaUnits,
    );
    expect(sumDeltas(result.quotedEstimates)).toBe(result.quotedEstimates.deltaUnits);
  });

  it('deduplicates identical duplicate records within each snapshot', () => {
    const u = usage('u-dup', janPeriod.start + 10, 5_000n);
    const openRes = reservation('r-dup', janPeriod.start + 20, 'open', 15_000n);
    const closedRes = reservation('r-dup', janPeriod.start + 20, 'closed', 15_000n);
    const q = quote('q-dup', janPeriod.start + 30, 40_000n);

    const identicalReordered = reconcileInvoicePeriodSnapshots({
      before: snapshot([u, u, openRes, openRes, q, q]),
      after: snapshot([q, openRes, u]),
    });

    expect(identicalReordered.committedUsage.deltaUnits).toBe(0n);
    expect(identicalReordered.committedUsage.added).toEqual([]);
    expect(identicalReordered.committedUsage.removed).toEqual([]);
    expect(identicalReordered.committedUsage.changed).toEqual([]);
    expect(identicalReordered.outstandingReservations.deltaUnits).toBe(0n);
    expect(identicalReordered.outstandingReservations.removed).toEqual([]);
    expect(identicalReordered.quotedEstimates.deltaUnits).toBe(0n);
    expect(identicalReordered.quotedEstimates.changed).toEqual([]);

    const closedDuplicates = reconcileInvoicePeriodSnapshots({
      before: snapshot([openRes, openRes, u, u]),
      after: snapshot([closedRes, closedRes, u]),
    });
    expect(closedDuplicates.outstandingReservations.beforeUnits).toBe(15_000n);
    expect(closedDuplicates.outstandingReservations.afterUnits).toBe(0n);
    expect(closedDuplicates.outstandingReservations.deltaUnits).toBe(-15_000n);
    expect(closedDuplicates.outstandingReservations.removed).toHaveLength(1);
    expect(closedDuplicates.outstandingReservations.removed[0]).toMatchObject({
      kind: 'reservation',
      id: 'r-dup',
      change: 'removed',
      reason: 'reservation_closed',
      beforeUnits: 15_000n,
      afterUnits: 0n,
      deltaUnits: -15_000n,
    });
  });

  it('rejects conflicting records within one snapshot even outside the period without mutating inputs', () => {
    const outBefore = usage('conflict-out', janPeriod.start - 50, 1_000n);
    const outConflict = usage('conflict-out', janPeriod.start - 50, 2_000n);
    const beforeRecords = [usage('ok', janPeriod.start + 10, 5_000n), outBefore, outConflict];
    const afterRecords = [usage('ok', janPeriod.start + 10, 5_000n)];
    const beforeInput = snapshot(beforeRecords);
    const afterInput = snapshot(afterRecords);
    const beforeClone = structuredClone(beforeInput);
    const afterClone = structuredClone(afterInput);

    expect(() =>
      reconcileInvoicePeriodSnapshots({ before: beforeInput, after: afterInput }),
    ).toThrow('Conflicting invoice usage record');
    expect(beforeInput).toEqual(beforeClone);
    expect(afterInput).toEqual(afterClone);

    // Conflict inside `after` snapshot (open and closed with same reservation ID outside period).
    const openOut = reservation('r-conflict', janPeriod.end + 10, 'open', 10_000n);
    const closedOut = reservation('r-conflict', janPeriod.end + 10, 'closed', 10_000n);
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: snapshot([]),
        after: snapshot([openOut, closedOut]),
      }),
    ).toThrow('Conflicting invoice usage record');

    // Conflict on occurredAt inside `after`.
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: snapshot([]),
        after: snapshot([
          quote('q-conflict', janPeriod.start + 1, 10n),
          quote('q-conflict', janPeriod.start + 2, 10n),
        ]),
      }),
    ).toThrow('Conflicting invoice usage record');
  });

  it('enforces exact half-open UTC boundaries and explains boundary transitions', () => {
    const result = reconcileInvoicePeriodSnapshots({
      before: snapshot([
        usage('enter-at-start', janPeriod.start - 1, 1_000n),
        usage('leave-at-end', janPeriod.end - 1, 2_000n),
        usage('shift-within', janPeriod.start, 3_000n),
        usage('stay-outside-before', janPeriod.start - 1, 4_000n),
        usage('stay-outside-end', janPeriod.end, 5_000n),
      ]),
      after: snapshot([
        usage('enter-at-start', janPeriod.start, 1_000n),
        usage('leave-at-end', janPeriod.end, 2_000n),
        usage('shift-within', janPeriod.end - 1, 3_000n),
        usage('stay-outside-before', janPeriod.start - 1, 4_000n),
        usage('stay-outside-end', janPeriod.end, 5_000n),
      ]),
    });

    expect(result.before.committedUnits).toBe(5_000n);
    expect(result.after.committedUnits).toBe(4_000n);
    expect(result.committedUsage.deltaUnits).toBe(-1_000n);
    expect(result.committedUsage.added).toMatchObject([
      {
        id: 'enter-at-start',
        change: 'added',
        reason: 'entered_period',
        beforeUnits: 0n,
        afterUnits: 1_000n,
        deltaUnits: 1_000n,
      },
    ]);
    expect(result.committedUsage.removed).toMatchObject([
      {
        id: 'leave-at-end',
        change: 'removed',
        reason: 'left_period',
        beforeUnits: 2_000n,
        afterUnits: 0n,
        deltaUnits: -2_000n,
      },
    ]);
    expect(result.committedUsage.changed).toMatchObject([
      {
        id: 'shift-within',
        change: 'changed',
        reason: 'occurred_at_changed',
        beforeUnits: 3_000n,
        afterUnits: 3_000n,
        deltaUnits: 0n,
      },
    ]);
    expect(sumDeltas(result.committedUsage)).toBe(result.committedUsage.deltaUnits);

    // Negative UTC epoch boundaries (pre-1970) obey the exact same half-open rule.
    const preEpoch = { start: -1_000, end: 0 };
    const preEpochResult = reconcileInvoicePeriodSnapshots({
      before: snapshot(
        [reservation('r-pre', -1_000, 'open', 500n), usage('u-zero', 0, 700n)],
        preEpoch,
      ),
      after: snapshot(
        [reservation('r-pre', -1_000, 'closed', 500n), usage('u-zero', -1, 700n)],
        preEpoch,
      ),
    });
    expect(preEpochResult.outstandingReservations.deltaUnits).toBe(-500n);
    expect(preEpochResult.committedUsage.deltaUnits).toBe(700n);
  });

  it('preserves exact bigint precision beyond Number.MAX_SAFE_INTEGER', () => {
    const hugeBase = 9_007_199_254_740_993n; // 2^53 + 1
    const hugeAfter = hugeBase + 1n; // Would collapse to 0 diff in IEEE-754 number
    const enormousReservation = (1n << 80n) + 7n;
    const enormousQuoteBefore = 10n ** 30n + 1n;
    const enormousQuoteAfter = 10n ** 30n + 2n;

    const before = snapshot([
      usage('u-huge', janPeriod.start, hugeBase),
      reservation('r-huge', janPeriod.start + 1, 'open', enormousReservation),
      quote('q-huge', janPeriod.start + 2, enormousQuoteBefore),
    ]);
    const after = snapshot([
      usage('u-huge', janPeriod.start, hugeAfter),
      reservation('r-huge', janPeriod.start + 1, 'closed', enormousReservation),
      quote('q-huge', janPeriod.start + 2, enormousQuoteAfter),
    ]);

    const result = reconcileInvoicePeriodSnapshots({ before, after });

    expect(result.before.committedUnits).toBe(hugeBase);
    expect(result.after.committedUnits).toBe(hugeAfter);
    expect(result.committedUsage.deltaUnits).toBe(1n);
    expect(result.committedUsage.changed[0]?.deltaUnits).toBe(1n);

    expect(result.outstandingReservations.beforeUnits).toBe(enormousReservation);
    expect(result.outstandingReservations.afterUnits).toBe(0n);
    expect(result.outstandingReservations.deltaUnits).toBe(-enormousReservation);
    expect(result.outstandingReservations.removed[0]?.deltaUnits).toBe(-enormousReservation);

    expect(result.quotedEstimates.beforeUnits).toBe(enormousQuoteBefore);
    expect(result.quotedEstimates.afterUnits).toBe(enormousQuoteAfter);
    expect(result.quotedEstimates.deltaUnits).toBe(1n);
    expect(result.quotedEstimates.changed[0]?.deltaUnits).toBe(1n);
  });

  it('classifies all remaining transition reasons and orders outputs deterministically by codepoint', () => {
    const result = reconcileInvoicePeriodSnapshots({
      before: snapshot([
        usage('z-removed', janPeriod.start + 10, 100n),
        usage('__proto__', janPeriod.start + 20, 200n),
        usage('constructor', janPeriod.start + 30, 300n),
        reservation('r-reopen', janPeriod.start + 10, 'closed', 400n),
        reservation('r-reopen-enter', janPeriod.start - 10, 'closed', 500n),
        reservation('r-close-leave', janPeriod.start + 10, 'open', 600n),
      ]),
      after: snapshot([
        usage('a-added', janPeriod.start + 10, 150n),
        usage('B-added', janPeriod.start + 10, 250n),
        usage('__proto__', janPeriod.start + 25, 250n),
        usage('constructor', janPeriod.start + 30, 300n),
        reservation('r-reopen', janPeriod.start + 10, 'open', 400n),
        reservation('r-reopen-enter', janPeriod.start + 10, 'open', 500n),
        reservation('r-close-leave', janPeriod.end + 10, 'closed', 600n),
      ]),
    });

    // Codepoint ordering puts uppercase 'B-added' before lowercase 'a-added'.
    expect(result.committedUsage.added.map((entry) => entry.id)).toEqual(['B-added', 'a-added']);
    expect(result.committedUsage.removed).toMatchObject([
      { id: 'z-removed', reason: 'record_removed', deltaUnits: -100n },
    ]);
    expect(result.committedUsage.changed).toMatchObject([
      {
        id: '__proto__',
        reason: 'units_and_occurred_at_changed',
        beforeUnits: 200n,
        afterUnits: 250n,
        deltaUnits: 50n,
      },
    ]);

    expect(result.outstandingReservations.added).toMatchObject([
      { id: 'r-reopen', reason: 'reservation_reopened', deltaUnits: 400n },
      {
        id: 'r-reopen-enter',
        reason: 'reservation_reopened_and_entered_period',
        deltaUnits: 500n,
      },
    ]);
    expect(result.outstandingReservations.removed).toMatchObject([
      {
        id: 'r-close-leave',
        reason: 'reservation_closed_and_left_period',
        deltaUnits: -600n,
      },
    ]);

    expect(sumDeltas(result.committedUsage)).toBe(result.committedUsage.deltaUnits);
    expect(sumDeltas(result.outstandingReservations)).toBe(
      result.outstandingReservations.deltaUnits,
    );
  });

  it('handles empty snapshots cleanly and detaches returned objects from inputs', () => {
    const empty = reconcileInvoicePeriodSnapshots({
      before: snapshot([]),
      after: snapshot([]),
    });
    expect(empty.before).toEqual({
      tenantId: scope.tenantId,
      accountId: scope.accountId,
      period: janPeriod,
      committedUnits: 0n,
      outstandingReservationUnits: 0n,
      quotedEstimateUnits: 0n,
    });
    expect(empty.after).toEqual(empty.before);
    expect(empty.committedUsage.added).toEqual([]);
    expect(empty.outstandingReservations.removed).toEqual([]);
    expect(empty.quotedEstimates.changed).toEqual([]);

    const rec = usage('u-detach', janPeriod.start + 1, 100n);
    const before = snapshot([]);
    const after = snapshot([rec]);
    const replayed = reconcileInvoicePeriodSnapshots({ before, after });
    expect(replayed.committedUsage.added[0]?.afterRecord).not.toBe(rec);
    expect(replayed.period).not.toBe(replayed.before.period);
    expect(replayed.period).not.toBe(replayed.after.period);
  });

  it('ignores non-contributing records and still exposes offsetting contributions with zero net delta', () => {
    const result = reconcileInvoicePeriodSnapshots({
      before: snapshot([
        reservation('r-already-closed', janPeriod.start + 10, 'closed', 10_000n),
        reservation('r-outside-open', janPeriod.start - 1, 'open', 10_000n),
        reservation('r-close', janPeriod.start + 20, 'open', 20_000n),
        reservation('r-resize', janPeriod.start + 30, 'open', 5_000n),
      ]),
      after: snapshot([
        reservation('r-outside-open', janPeriod.start - 1, 'closed', 10_000n),
        reservation('r-close', janPeriod.start + 20, 'closed', 20_000n),
        reservation('r-new-open', janPeriod.start + 40, 'open', 20_000n),
        reservation('r-resize', janPeriod.start + 30, 'open', 5_000n),
      ]),
    });

    expect(result.outstandingReservations.beforeUnits).toBe(25_000n);
    expect(result.outstandingReservations.afterUnits).toBe(25_000n);
    expect(result.outstandingReservations.deltaUnits).toBe(0n);
    expect(result.outstandingReservations.added).toMatchObject([
      { id: 'r-new-open', reason: 'record_added', deltaUnits: 20_000n },
    ]);
    expect(result.outstandingReservations.removed).toMatchObject([
      { id: 'r-close', reason: 'reservation_closed', deltaUnits: -20_000n },
    ]);
    expect(result.outstandingReservations.changed).toEqual([]);
    expect(sumDeltas(result.outstandingReservations)).toBe(0n);
  });

  it('rejects mixed tenant, account, period, billing mode, or malformed inputs with no side effects', () => {
    const base = snapshot([usage('u1', janPeriod.start + 10, 1_000n)]);
    const baseCopy = structuredClone(base);

    // Mixed tenantId (same accountId and period)
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: base,
        after: snapshot([], janPeriod, { tenantId: 'tenant-2' }),
      }),
    ).toThrow('Mismatched invoice period snapshot scope');

    // Mixed accountId (same tenantId and period)
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: base,
        after: snapshot([], janPeriod, { accountId: 'account-2' }),
      }),
    ).toThrow('Mismatched invoice period snapshot scope');

    // Mixed period start or end
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: base,
        after: snapshot([], febPeriod),
      }),
    ).toThrow('Mismatched invoice period snapshot period');
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: base,
        after: snapshot([], { start: janPeriod.start, end: janPeriod.end + 1 }),
      }),
    ).toThrow('Mismatched invoice period snapshot period');

    // Wrong billingMode
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: snapshot([], janPeriod, { billingMode: 'invoice' }),
        after: snapshot([]),
      }),
    ).toThrow('Invalid invoice period input');
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: snapshot([]),
        after: snapshot([], janPeriod, { billingMode: 'disabled' }),
      }),
    ).toThrow('Invalid invoice period input');

    // Mixed account inside record list (even outside period)
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: base,
        after: snapshot([{ ...usage('foreign', janPeriod.end + 10, 1n), accountId: 'account-2' }]),
      }),
    ).toThrow('Invalid invoice usage record');

    // Sparse array and malformed top-level inputs
    const sparse: InvoiceUsageRecord[] = [];
    sparse[1] = usage('u-sparse', janPeriod.start + 1, 100n);
    expect(() =>
      reconcileInvoicePeriodSnapshots({ before: snapshot(sparse), after: snapshot([]) }),
    ).toThrow('Invalid invoice usage record');

    expect(() =>
      reconcileInvoicePeriodSnapshots(
        null as unknown as { before: InvoicePeriodInput; after: InvoicePeriodInput },
      ),
    ).toThrow('Invalid invoice period snapshot replay input');
    expect(() =>
      reconcileInvoicePeriodSnapshots({
        before: base,
        after: null as unknown as InvoicePeriodInput,
      }),
    ).toThrow('Invalid invoice period input');

    expect(base).toEqual(baseCopy);
  });

  it('snapshots each input once so mutating getters cannot desynchronize totals from diffs', () => {
    let statusReads = 0;
    const volatileReservation = {
      ...scope,
      kind: 'reservation' as const,
      id: 'r-volatile',
      occurredAt: janPeriod.start + 10,
      units: 10_000n,
      get status(): 'open' | 'closed' {
        statusReads += 1;
        return statusReads === 1 ? 'open' : 'closed';
      },
    };

    const result = reconcileInvoicePeriodSnapshots({
      before: snapshot([volatileReservation]),
      after: snapshot([reservation('r-volatile', janPeriod.start + 10, 'closed', 10_000n)]),
    });

    expect(statusReads).toBe(1);
    expect(result.before.outstandingReservationUnits).toBe(10_000n);
    expect(result.after.outstandingReservationUnits).toBe(0n);
    expect(result.outstandingReservations.deltaUnits).toBe(-10_000n);
    expect(sumDeltas(result.outstandingReservations)).toBe(
      result.outstandingReservations.deltaUnits,
    );
  });
});
