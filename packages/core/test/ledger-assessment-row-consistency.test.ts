import { describe, expect, it } from 'vitest';
import {
  assessLedgerMismatch,
  createLedgerPosting,
  type LedgerMismatchInput,
  type LedgerSnapshot,
} from '../src/index.js';

const entries = createLedgerPosting({
  tenantId: 'tenant-a',
  key: 'movement-a',
  debitAccount: 'debit',
  creditAccount: 'credit',
  units: 7n,
});
const snapshot = (rows: readonly unknown[] = entries): LedgerSnapshot => ({
  complete: true,
  entries: rows,
});
const input = (
  ledger = snapshot(),
  source: LedgerSnapshot | undefined = snapshot(),
): LedgerMismatchInput => ({
  tenantId: 'tenant-a',
  ledger,
  source,
  previousHold: true,
});
const unavailable = {
  observation: 'unavailable',
  hold: true,
  alert: { code: 'ledger_unavailable' },
};

describe('ledger assessment row consistency', () => {
  it('treats sparse arrays as unavailable and keeps a previous hold', () => {
    const rows = new Array(2) as unknown[];
    rows[1] = entries[1];
    expect(assessLedgerMismatch(input(snapshot(rows)))).toEqual(unavailable);
  });

  it('treats throwing scalar fields as unavailable', () => {
    const row = { ...entries[0] };
    Object.defineProperty(row, 'account', {
      get() {
        throw new Error('unreadable');
      },
    });
    expect(assessLedgerMismatch(input(snapshot([row, entries[1]])))).toEqual(unavailable);
  });

  it('uses the same captured entries when the supplied entries change during assessment', () => {
    let reads = 0;
    const rows = [entries[0], entries[1]];
    Object.defineProperty(rows, '1', {
      configurable: true,
      get() {
        reads += 1;
        return reads === 1 ? entries[1] : entries[0];
      },
    });
    expect(assessLedgerMismatch(input(snapshot(rows)))).toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
    expect(reads).toBe(1);
  });

  it('ignores divergent array traversal methods and captures indexed rows', () => {
    const rows = [...entries] as unknown[];
    Object.defineProperty(rows, 'every', { value: () => false });
    Object.defineProperty(rows, 'map', { value: () => [] });
    expect(assessLedgerMismatch(input(snapshot(rows)))).toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
  });

  it('keeps a confirmed unbalanced ledger mismatch when the source is unavailable', () => {
    expect(assessLedgerMismatch(input(snapshot([entries[0]]), undefined))).toEqual({
      observation: 'mismatch',
      hold: true,
      alert: { code: 'ledger_mismatch' },
    });
  });

  it('compares valid reordered movements identically across repeated calls', () => {
    const extra = createLedgerPosting({
      tenantId: 'tenant-a',
      key: 'movement-b',
      debitAccount: 'other-debit',
      creditAccount: 'other-credit',
      units: 19n,
    });
    const request = input(snapshot([...entries, ...extra]), snapshot([...extra, ...entries]));
    for (let call = 0; call < 3; call += 1) {
      expect(assessLedgerMismatch(request)).toEqual({
        observation: 'clean',
        hold: false,
        alert: null,
      });
    }
  });

  it('never releases a previous hold when either snapshot lacks reliable evidence', () => {
    for (const request of [
      input({ complete: false, entries }),
      input(snapshot(), { complete: true, entries: new Array(2) }),
      input(snapshot(), { complete: false, entries }),
    ]) {
      expect(assessLedgerMismatch(request).hold).toBe(true);
    }
  });
});
