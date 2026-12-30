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

function reader(pages: readonly (LedgerPage | undefined)[]): LedgerPageReader {
  return async (cursor) => {
    if (cursor === null) return pages[0];
    const index = Number(cursor);
    return pages[index];
  };
}

function request(ledgerReader: LedgerPageReader, sourceReader: LedgerPageReader = ledgerReader) {
  return {
    tenantId,
    snapshotId,
    ledgerReader,
    sourceReader,
    previousHold: false,
  };
}

describe('collectLedgerMismatch', () => {
  it('assesses balanced legs split across pages with interleaved movement keys', async () => {
    const first = createLedgerPosting({
      tenantId,
      key: 'one',
      debitAccount: 'a',
      creditAccount: 'b',
      units: 7n,
    });
    const second = createLedgerPosting({
      tenantId,
      key: 'two',
      debitAccount: 'c',
      creditAccount: 'd',
      units: 9n,
    });
    const pages = [page([first[0], second[0]], '1'), page([first[1], second[1]], null)];

    await expect(collectLedgerMismatch(request(reader(pages)))).resolves.toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
  });

  it('detects a missing whole movement between otherwise balanced snapshots', async () => {
    const included = createLedgerPosting({
      tenantId,
      key: 'one',
      debitAccount: 'a',
      creditAccount: 'b',
      units: 7n,
    });
    const omitted = createLedgerPosting({
      tenantId,
      key: 'two',
      debitAccount: 'c',
      creditAccount: 'd',
      units: 9n,
    });
    await expect(
      collectLedgerMismatch(
        request(reader([page(included, null)]), reader([page([...included, ...omitted], null)])),
      ),
    ).resolves.toEqual({ observation: 'mismatch', hold: true, alert: { code: 'ledger_mismatch' } });
  });

  it('keeps duplicate legs as a mismatch', async () => {
    const pair = createLedgerPosting({
      tenantId,
      key: 'one',
      debitAccount: 'a',
      creditAccount: 'b',
      units: 7n,
    });
    const duplicated = [...pair, pair[1]];
    await expect(collectLedgerMismatch(request(reader([page(duplicated, null)])))).resolves.toEqual(
      {
        observation: 'mismatch',
        hold: true,
        alert: { code: 'ledger_mismatch' },
      },
    );
  });

  it('detaches page rows when a reader reuses and mutates its page buffer', async () => {
    const pair = createLedgerPosting({
      tenantId,
      key: 'one',
      debitAccount: 'a',
      creditAccount: 'b',
      units: 7n,
    });
    const reused = (): LedgerPageReader => {
      const buffer = [...pair];
      return async (cursor) => {
        if (cursor === null) return page([buffer[0]], 'next');
        buffer[0] = pair[1];
        buffer.push(pair[1]);
        return page([buffer[1]], null);
      };
    };
    await expect(collectLedgerMismatch(request(reused(), reused()))).resolves.toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
  });

  it.each([
    ['missing page', async () => reader([undefined])],
    ['changed tenant', async () => reader([{ ...page([], null), tenantId: 'tenant-b' }])],
    ['changed snapshot', async () => reader([{ ...page([], null), snapshotId: 'snapshot-b' }])],
    ['repeated cursor', async () => reader([page([], 'again'), page([], 'again')])],
    [
      'reader failure',
      async () => async () => {
        throw new Error('private read detail');
      },
    ],
  ])('returns sanitized unavailable evidence for %s', async (_label, makeReader) => {
    const result = await collectLedgerMismatch(request(await makeReader()));
    expect(result).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });
    expect(JSON.stringify(result)).not.toMatch(/private|tenant-a|snapshot-a/);
  });

  it('rejects an input over the configured entry bound without assessing partial data', async () => {
    const pair = createLedgerPosting({
      tenantId,
      key: 'one',
      debitAccount: 'a',
      creditAccount: 'b',
      units: 7n,
    });
    const result = await collectLedgerMismatch(request(reader([page(pair, null)])), {
      maxEntriesPerStream: 1,
    });
    expect(result).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });
  });
});
