import { describe, expect, it } from 'vitest';
import {
  compareLedgerReplay,
  createLedgerPosting,
  reconcileLedgerPostings,
  type DashboardReview,
  type DashboardReviewsResponse,
  type DashboardSessionResponse,
  type DashboardSnapshotResponse,
  type LedgerLeg,
  type LedgerMovement,
} from '../src/index.js';

const movement = {
  tenantId: 'tenant',
  key: 'refund-1',
  debitAccount: 'reserve',
  creditAccount: 'customer',
  units: 12000n,
};

describe('ledger posting contract', () => {
  it('creates two balanced entries and deterministic replays', () => {
    const entries = createLedgerPosting(movement);
    expect(entries).toEqual([
      { tenantId: 'tenant', key: 'refund-1', account: 'reserve', units: -12000n },
      { tenantId: 'tenant', key: 'refund-1', account: 'customer', units: 12000n },
    ]);
    expect(createLedgerPosting(movement)).toEqual(entries);
    expect(reconcileLedgerPostings(entries)).toEqual([]);
  });

  it('rejects invalid movements before producing entries', () => {
    for (const invalid of [
      { ...movement, units: 0n },
      { ...movement, units: -1n },
      { ...movement, debitAccount: movement.creditAccount },
      { ...movement, tenantId: ' ' },
      { ...movement, key: '' },
      { ...movement, debitAccount: '' },
    ])
      expect(() => createLedgerPosting(invalid)).toThrow();
  });

  it('flags missing, duplicated, unbalanced and malformed legs per tenant and key', () => {
    const [debit, credit] = createLedgerPosting(movement);
    expect(reconcileLedgerPostings([debit!])).toEqual([{ tenantId: 'tenant', key: 'refund-1' }]);
    expect(reconcileLedgerPostings([debit!, credit!, credit!])).toEqual([
      { tenantId: 'tenant', key: 'refund-1' },
    ]);
    expect(reconcileLedgerPostings([debit!, { ...credit!, units: 1n }])).toEqual([
      { tenantId: 'tenant', key: 'refund-1' },
    ]);
    expect(reconcileLedgerPostings([debit!, { ...credit!, account: 'reserve' }])).toEqual([
      { tenantId: 'tenant', key: 'refund-1' },
    ]);
    expect(reconcileLedgerPostings([debit!, { ...credit!, tenantId: 'other' }])).toEqual([
      { tenantId: 'other', key: 'refund-1' },
      { tenantId: 'tenant', key: 'refund-1' },
    ]);
  });

  it('reports malformed rows without hiding other mismatches', () => {
    const [debit, credit] = createLedgerPosting(movement);
    const missing = { ...debit, key: 'refund-2' };
    expect(
      reconcileLedgerPostings([
        debit,
        { ...credit, account: null },
        missing,
        { ...credit, tenantId: null },
        { ...credit, key: null },
        null,
        { ...credit, key: ' ' },
      ]),
    ).toEqual([
      { tenantId: 'tenant', key: 'refund-1' },
      { tenantId: 'tenant', key: 'refund-2' },
      { index: 3 },
      { index: 4 },
      { index: 5 },
      { index: 6 },
    ]);
    expect(reconcileLedgerPostings([debit, { ...credit, units: '12000' }])).toEqual([
      { tenantId: 'tenant', key: 'refund-1' },
    ]);
  });
});

it('accepts only an exact replay for a retained movement', () => {
  const legs = createLedgerPosting(movement);
  expect(compareLedgerReplay(movement, legs)).toBe(true);
  expect(compareLedgerReplay(movement, [...legs].reverse())).toBe(true);
  expect(compareLedgerReplay({ ...movement, units: 1n }, legs)).toBe(false);
  expect(compareLedgerReplay({ ...movement, tenantId: 'other' }, legs)).toBe(false);
  expect(compareLedgerReplay(movement, [legs[0]])).toBe(false);
});

it('exposes ledger operations alongside dashboard contracts from the public entry point', () => {
  const posting: LedgerMovement = movement;
  const legs: readonly LedgerLeg[] = createLedgerPosting(posting);
  const session: DashboardSessionResponse = {
    tenantId: posting.tenantId,
    user: { id: 'user', login: 'person' },
    csrf: 'token',
  };
  const snapshot: DashboardSnapshotResponse = { state: 'unavailable', repositories: [] };
  const review: DashboardReview = {
    id: 'review',
    headSha: 'sha',
    status: 'completed',
    decision: null,
  };
  const reviews: DashboardReviewsResponse = { reviews: [review] };
  expect(compareLedgerReplay(posting, legs)).toBe(true);
  expect(reconcileLedgerPostings(legs)).toEqual([]);
  expect([session.tenantId, snapshot.state, reviews.reviews[0]?.id]).toEqual([
    'tenant',
    'unavailable',
    'review',
  ]);
});
