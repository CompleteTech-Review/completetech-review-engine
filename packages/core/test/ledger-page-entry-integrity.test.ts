import { describe, expect, it } from 'vitest';
import { createLedgerPosting } from '../src/ledger-postings.js';
import {
  collectLedgerMismatch,
  type LedgerPage,
  type LedgerPageReader,
} from '../src/ledger-snapshot-pages.js';

const tenantId = 'tenant-a';
const snapshotId = 'snapshot-a';
const page = (entries: readonly unknown[], nextCursor: string | null): LedgerPage => ({
  tenantId,
  snapshotId,
  entries,
  nextCursor,
});

function onePage(entries: readonly unknown[]): LedgerPageReader {
  return async () => page(entries, null);
}

function request(ledgerReader: LedgerPageReader, sourceReader: LedgerPageReader) {
  return { tenantId, snapshotId, ledgerReader, sourceReader, previousHold: false };
}

function movement(key: string, units: bigint) {
  return createLedgerPosting({
    tenantId,
    key,
    debitAccount: 'debit',
    creditAccount: 'credit',
    units,
  });
}

const unavailable = {
  observation: 'unavailable',
  hold: true,
  alert: { code: 'ledger_unavailable' },
};
const mismatch = {
  observation: 'mismatch',
  hold: true,
  alert: { code: 'ledger_mismatch' },
};

describe('ledger page entry integrity', () => {
  it.each(['ledger', 'source'] as const)(
    'ignores a custom iterator that omits indexed rows on the %s side',
    async (side) => {
      const actual = movement('actual', 3n);
      const hostile = [...actual];
      Object.defineProperty(hostile, Symbol.iterator, { value: function* () {} });
      const ledger = side === 'ledger' ? onePage(hostile) : onePage([]);
      const source = side === 'source' ? onePage(hostile) : onePage([]);

      await expect(collectLedgerMismatch(request(ledger, source))).resolves.toEqual(mismatch);
    },
  );

  it.each(['ledger', 'source'] as const)(
    'ignores a custom iterator that substitutes indexed rows on the %s side',
    async (side) => {
      const actual = movement('actual', 4n);
      const substituted = movement('substituted', 6n);
      const hostile = [...actual];
      Object.defineProperty(hostile, Symbol.iterator, {
        value: function* () {
          yield* substituted;
        },
      });
      const ledger = side === 'ledger' ? onePage(hostile) : onePage(substituted);
      const source = side === 'source' ? onePage(hostile) : onePage(substituted);

      await expect(collectLedgerMismatch(request(ledger, source))).resolves.toEqual(mismatch);
    },
  );

  it.each(['ledger', 'source'] as const)('rejects sparse pages on the %s side', async (side) => {
    const balanced = movement('same', 5n);
    const sparse: unknown[] = [];
    sparse.length = 2;
    sparse[1] = balanced[1];
    const ledger = side === 'ledger' ? onePage(sparse) : onePage(balanced);
    const source = side === 'source' ? onePage(sparse) : onePage(balanced);

    await expect(collectLedgerMismatch(request(ledger, source))).resolves.toEqual(unavailable);
  });

  it.each(['ledger', 'source'] as const)(
    'detaches indexed rows before a reused %s buffer changes',
    async (side) => {
      const balanced = movement('same', 5n);
      const buffer: unknown[] = [balanced[0]];
      const reusableReader: LedgerPageReader = async (cursor) => {
        if (cursor !== null) buffer[0] = balanced[1];
        return page(buffer, cursor === null ? 'next' : null);
      };
      const ledger = side === 'ledger' ? reusableReader : onePage(balanced);
      const source = side === 'source' ? reusableReader : onePage(balanced);

      await expect(collectLedgerMismatch(request(ledger, source))).resolves.toEqual({
        observation: 'clean',
        hold: false,
        alert: null,
      });
    },
  );

  it.each(['ledger', 'source'] as const)(
    'uses one captured cursor value for the %s page',
    async (side) => {
      const balanced = movement('same', 5n);
      const calls: (string | null)[] = [];
      let cursorReads = 0;
      const changingCursorPage = {
        tenantId,
        snapshotId,
        entries: [balanced[0]],
        get nextCursor() {
          cursorReads += 1;
          return cursorReads === 1 ? 'next' : null;
        },
      } as LedgerPage;
      const changingReader: LedgerPageReader = async (cursor) => {
        calls.push(cursor);
        return cursor === null ? changingCursorPage : page([balanced[1]], null);
      };
      const ledger = side === 'ledger' ? changingReader : onePage(balanced);
      const source = side === 'source' ? changingReader : onePage(balanced);

      await expect(collectLedgerMismatch(request(ledger, source))).resolves.toEqual({
        observation: 'clean',
        hold: false,
        alert: null,
      });
      expect(cursorReads).toBe(1);
      expect(calls).toEqual([null, 'next']);
    },
  );

  it.each([2, 1])(
    'admits the exact entry limit (%i) and rejects an exceeded limit',
    async (limit) => {
      const balanced = movement('same', 5n);
      const expected = limit === balanced.length ? 'clean' : 'unavailable';
      const decision = await collectLedgerMismatch(request(onePage(balanced), onePage(balanced)), {
        maxEntriesPerStream: limit,
      });
      expect(decision.observation).toBe(expected);
      expect(decision.hold).toBe(expected !== 'clean');
    },
  );
});
