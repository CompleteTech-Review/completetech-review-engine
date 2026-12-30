import { describe, expect, it } from 'vitest';
import { createLedgerPosting } from '../src/ledger-postings.js';
import {
  collectLedgerMismatch,
  type CollectLedgerMismatchInput,
  type LedgerPage,
  type LedgerPageReader,
} from '../src/ledger-snapshot-pages.js';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const SNAPSHOT_A = 'snapshot-a';
const SNAPSHOT_B = 'snapshot-b';

function posting(tenantId: string, key: string, units: bigint) {
  return createLedgerPosting({
    tenantId,
    key,
    debitAccount: 'debit',
    creditAccount: 'credit',
    units,
  });
}

function page(
  tenantId: string,
  snapshotId: string,
  entries: readonly unknown[],
  nextCursor: string | null,
): LedgerPage {
  return { tenantId, snapshotId, entries, nextCursor };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('collectLedgerMismatch stream binding', () => {
  it('binds both streams to the original snapshot and source reader after page one', async () => {
    const firstPosting = posting(TENANT_A, 'move-1', 5n);
    const secondPosting = posting(TENANT_A, 'move-2', 8n);
    const ledgerPage1 = deferred<LedgerPage | undefined>();
    const ledgerPage2 = deferred<LedgerPage | undefined>();
    const sourcePage1 = deferred<LedgerPage | undefined>();
    const originalSourceCursors: (string | null)[] = [];
    let replacementCalls = 0;

    const ledgerReader: LedgerPageReader = (cursor) => {
      if (cursor === null) return ledgerPage1.promise;
      return ledgerPage2.promise;
    };
    const originalSourceReader: LedgerPageReader = (cursor) => {
      originalSourceCursors.push(cursor);
      return sourcePage1.promise;
    };
    const replacementSourceReader: LedgerPageReader = async () => {
      replacementCalls += 1;
      return page(TENANT_B, SNAPSHOT_B, [], null);
    };

    const request: CollectLedgerMismatchInput = {
      tenantId: TENANT_A,
      snapshotId: SNAPSHOT_A,
      ledgerReader,
      sourceReader: originalSourceReader,
      previousHold: true,
    };

    const pending = collectLedgerMismatch(request);

    ledgerPage1.resolve(page(TENANT_A, SNAPSHOT_A, firstPosting, 'p2'));
    await Promise.resolve();

    // Mutate caller's request after ledger page one resolves.
    request.snapshotId = SNAPSHOT_B;
    request.sourceReader = replacementSourceReader;

    ledgerPage2.resolve(page(TENANT_A, SNAPSHOT_A, secondPosting, null));
    sourcePage1.resolve(page(TENANT_A, SNAPSHOT_A, [...firstPosting, ...secondPosting], null));

    await expect(pending).resolves.toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
    expect(originalSourceCursors).toEqual([null]);
    expect(replacementCalls).toBe(0);
  });

  it('does not let a matching replacement from a different snapshot clear a hold', async () => {
    const ledgerEntries = posting(TENANT_A, 'move-1', 10n);
    const differentSnapshotEntries = posting(TENANT_A, 'move-1', 10n);
    const ledgerPage1 = deferred<LedgerPage | undefined>();
    const sourcePage1 = deferred<LedgerPage | undefined>();
    let originalSourceCalls = 0;
    let replacementCalls = 0;

    const request: CollectLedgerMismatchInput = {
      tenantId: TENANT_A,
      snapshotId: SNAPSHOT_A,
      ledgerReader: () => ledgerPage1.promise,
      sourceReader: () => {
        originalSourceCalls += 1;
        return sourcePage1.promise;
      },
      previousHold: true,
    };

    const pending = collectLedgerMismatch(request);

    ledgerPage1.resolve(page(TENANT_A, SNAPSHOT_A, ledgerEntries, null));
    await Promise.resolve();

    // Swap to a different snapshot and a replacement reader whose entries would match.
    request.snapshotId = SNAPSHOT_B;
    request.sourceReader = async () => {
      replacementCalls += 1;
      return page(TENANT_A, SNAPSHOT_B, differentSnapshotEntries, null);
    };

    // Original source reader actually returns data from the newer snapshot.
    sourcePage1.resolve(page(TENANT_A, SNAPSHOT_B, differentSnapshotEntries, null));

    const result = await pending;
    expect(result).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });
    expect(JSON.stringify(result)).not.toMatch(/tenant-a|snapshot-a|snapshot-b/);
    expect(originalSourceCalls).toBe(1);
    expect(replacementCalls).toBe(0);
  });

  it('rejects tenant changes even when caller mutates tenantId and swaps sourceReader', async () => {
    const entriesA = posting(TENANT_A, 'move-1', 4n);
    const entriesB = posting(TENANT_B, 'move-1', 4n);
    const ledgerPage1 = deferred<LedgerPage | undefined>();
    const sourcePage1 = deferred<LedgerPage | undefined>();
    let replacementCalls = 0;

    const request: CollectLedgerMismatchInput = {
      tenantId: TENANT_A,
      snapshotId: SNAPSHOT_A,
      ledgerReader: () => ledgerPage1.promise,
      sourceReader: () => sourcePage1.promise,
      previousHold: true,
    };

    const pending = collectLedgerMismatch(request);

    ledgerPage1.resolve(page(TENANT_A, SNAPSHOT_A, entriesA, null));
    await Promise.resolve();

    request.tenantId = TENANT_B;
    request.sourceReader = async () => {
      replacementCalls += 1;
      return page(TENANT_B, SNAPSHOT_A, entriesB, null);
    };

    sourcePage1.resolve(page(TENANT_B, SNAPSHOT_A, entriesB, null));

    const result = await pending;
    expect(result).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });
    expect(JSON.stringify(result)).not.toMatch(/tenant-a|tenant-b|snapshot-a/);
    expect(replacementCalls).toBe(0);
  });

  it('keeps an originally mismatched source page as a mismatch even if caller swaps readers', async () => {
    const ledgerEntries = posting(TENANT_A, 'move-1', 7n);
    const sourceEntries = posting(TENANT_A, 'move-1', 9n);
    const ledgerPage1 = deferred<LedgerPage | undefined>();
    const sourcePage1 = deferred<LedgerPage | undefined>();
    let replacementCalls = 0;

    const request: CollectLedgerMismatchInput = {
      tenantId: TENANT_A,
      snapshotId: SNAPSHOT_A,
      ledgerReader: () => ledgerPage1.promise,
      sourceReader: () => sourcePage1.promise,
      previousHold: true,
    };

    const pending = collectLedgerMismatch(request);

    ledgerPage1.resolve(page(TENANT_A, SNAPSHOT_A, ledgerEntries, null));
    await Promise.resolve();

    request.sourceReader = async () => {
      replacementCalls += 1;
      return page(TENANT_A, SNAPSHOT_A, ledgerEntries, null);
    };

    sourcePage1.resolve(page(TENANT_A, SNAPSHOT_A, sourceEntries, null));

    await expect(pending).resolves.toEqual({
      observation: 'mismatch',
      hold: true,
      alert: { code: 'ledger_mismatch' },
    });
    expect(replacementCalls).toBe(0);
  });

  it('returns clean for a matching multi-page pair when request stays bound', async () => {
    const first = posting(TENANT_A, 'move-1', 3n);
    const second = posting(TENANT_A, 'move-2', 6n);
    const ledgerPages = [
      page(TENANT_A, SNAPSHOT_A, [first[0]], 'l-2'),
      page(TENANT_A, SNAPSHOT_A, [first[1], second[0]], 'l-3'),
      page(TENANT_A, SNAPSHOT_A, [second[1]], null),
    ];
    const sourcePages = [
      page(TENANT_A, SNAPSHOT_A, [second[1], second[0]], 's-2'),
      page(TENANT_A, SNAPSHOT_A, [first[1], first[0]], null),
    ];

    const ledgerReader: LedgerPageReader = async (cursor) => {
      if (cursor === null) return ledgerPages[0];
      if (cursor === 'l-2') return ledgerPages[1];
      return ledgerPages[2];
    };
    const sourceReader: LedgerPageReader = async (cursor) => {
      if (cursor === null) return sourcePages[0];
      return sourcePages[1];
    };

    await expect(
      collectLedgerMismatch({
        tenantId: TENANT_A,
        snapshotId: SNAPSHOT_A,
        ledgerReader,
        sourceReader,
        previousHold: true,
      }),
    ).resolves.toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
  });

  it('returns sanitized unavailable on a failure on the last source page', async () => {
    const first = posting(TENANT_A, 'move-1', 5n);
    const second = posting(TENANT_A, 'move-2', 11n);
    const ledgerPage1 = deferred<LedgerPage | undefined>();
    const sourcePage1 = deferred<LedgerPage | undefined>();
    const sourcePage2 = deferred<LedgerPage | undefined>();

    const pending = collectLedgerMismatch({
      tenantId: TENANT_A,
      snapshotId: SNAPSHOT_A,
      ledgerReader: () => ledgerPage1.promise,
      sourceReader: (cursor) => (cursor === null ? sourcePage1.promise : sourcePage2.promise),
      previousHold: true,
    });

    ledgerPage1.resolve(page(TENANT_A, SNAPSHOT_A, [...first, ...second], null));
    await Promise.resolve();
    sourcePage1.resolve(page(TENANT_A, SNAPSHOT_A, first, 's-2'));
    await Promise.resolve();
    sourcePage2.reject(new Error('private last-page failure for tenant-a'));

    const result = await pending;
    expect(result).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });
    expect(JSON.stringify(result)).not.toMatch(/private|tenant-a|snapshot-a/);
  });

  it('validates both readers before calling ledgerReader', async () => {
    let ledgerCalls = 0;
    const result = await collectLedgerMismatch({
      tenantId: TENANT_A,
      snapshotId: SNAPSHOT_A,
      ledgerReader: async () => {
        ledgerCalls += 1;
        return page(TENANT_A, SNAPSHOT_A, [], null);
      },
      sourceReader: undefined as unknown as LedgerPageReader,
      previousHold: false,
    });

    expect(result).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });
    expect(ledgerCalls).toBe(0);
  });
});
