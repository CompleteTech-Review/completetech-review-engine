import { describe, expect, it } from 'vitest';
import {
  assessLedgerMismatch,
  createLedgerPosting,
  type LedgerMismatchDecision,
  type LedgerMismatchInput,
  type LedgerSnapshot,
} from '../src/index.js';

const entries = createLedgerPosting({
  tenantId: 'tenant-a',
  key: 'private-key',
  debitAccount: 'private-debit',
  creditAccount: 'private-credit',
  units: 12345n,
});
const snapshot = (rows: readonly unknown[] = entries): LedgerSnapshot => ({
  complete: true,
  entries: rows,
});
const input = (): LedgerMismatchInput => ({
  tenantId: 'tenant-a',
  ledger: snapshot(),
  source: snapshot(),
  previousHold: false,
});

describe('offline ledger mismatch decision', () => {
  it('recognizes balanced matching entries and releases a previous hold only with a matching source', () => {
    expect(assessLedgerMismatch(input())).toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
    expect(assessLedgerMismatch({ ...input(), previousHold: true })).toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
    expect(
      assessLedgerMismatch({
        ...input(),
        source: snapshot([...entries].reverse()),
        previousHold: true,
      }).hold,
    ).toBe(false);
  });

  it('holds and emits a record-free alert for an unmatched leg, deterministically on replay', () => {
    const request = { ...input(), ledger: snapshot([entries[0]]) };
    const result: LedgerMismatchDecision = assessLedgerMismatch(request);
    expect(result).toEqual({
      observation: 'mismatch',
      hold: true,
      alert: { code: 'ledger_mismatch' },
    });
    expect(assessLedgerMismatch(request)).toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(/private|12345|tenant-a/);
  });

  it('rejects mixed tenants and malformed unscoped rows without exposing their contents', () => {
    for (const row of [{ ...entries[0], tenantId: 'tenant-b' }, null, { key: 'secret' }]) {
      const result = assessLedgerMismatch({ ...input(), ledger: snapshot([...entries, row]) });
      expect(result).toEqual({
        observation: 'unavailable',
        hold: true,
        alert: { code: 'ledger_unavailable' },
      });
    }
    expect(
      assessLedgerMismatch({
        ...input(),
        source: snapshot([{ ...entries[0], tenantId: 'tenant-b' }]),
      }).observation,
    ).toBe('unavailable');
  });

  it('holds on partial or missing snapshots even after a previous hold', () => {
    expect(
      assessLedgerMismatch({
        ...input(),
        ledger: { complete: false, entries },
        previousHold: true,
      }),
    ).toEqual({ observation: 'unavailable', hold: true, alert: { code: 'ledger_unavailable' } });
    expect(assessLedgerMismatch({ ...input(), source: undefined, previousHold: true }).hold).toBe(
      true,
    );
    expect(
      assessLedgerMismatch({ ...input(), source: { complete: false, entries }, previousHold: true })
        .observation,
    ).toBe('unavailable');
  });

  it('holds when balanced snapshots disagree, including missing whole movements', () => {
    const other = createLedgerPosting({
      tenantId: 'tenant-a',
      key: 'other',
      debitAccount: 'a',
      creditAccount: 'b',
      units: 1n,
    });
    expect(
      assessLedgerMismatch({ ...input(), source: snapshot(other), previousHold: true }),
    ).toEqual({ observation: 'mismatch', hold: true, alert: { code: 'ledger_mismatch' } });
    expect(assessLedgerMismatch({ ...input(), source: snapshot([]) }).hold).toBe(true);
    expect(assessLedgerMismatch({ ...input(), source: snapshot([entries[0]]) }).observation).toBe(
      'unavailable',
    );
  });

  it('keeps a known ledger mismatch even if the source is unavailable', () => {
    expect(
      assessLedgerMismatch({ ...input(), ledger: snapshot([entries[0]]), source: undefined })
        .observation,
    ).toBe('mismatch');
  });
});
