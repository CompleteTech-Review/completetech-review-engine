import { describe, expect, it } from 'vitest';
import {
  compareLedgerReplay,
  createLedgerPosting,
  reconcileLedgerPostings,
} from '../src/ledger-postings.js';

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
});

it('accepts only an exact replay for a retained movement', () => {
  const legs = createLedgerPosting(movement);
  expect(compareLedgerReplay(movement, legs)).toBe(true);
  expect(compareLedgerReplay(movement, [...legs].reverse())).toBe(true);
  expect(compareLedgerReplay({ ...movement, units: 1n }, legs)).toBe(false);
  expect(compareLedgerReplay({ ...movement, tenantId: 'other' }, legs)).toBe(false);
  expect(compareLedgerReplay(movement, [legs[0]])).toBe(false);
});
