import { describe, expect, it } from 'vitest';
import { createLedgerPosting, type LedgerLeg } from '../src/ledger-postings.js';
import {
  collectLedgerMismatch,
  type LedgerPage,
  type LedgerPageReader,
} from '../src/ledger-snapshot-pages.js';

const tenantA = 'tenant-a';
const tenantB = 'tenant-b';

function posting(
  tenantId: string,
  key: string,
  debitAccount: string,
  creditAccount: string,
  units: bigint,
) {
  return createLedgerPosting({ tenantId, key, debitAccount, creditAccount, units });
}

function pages(
  tenantId: string,
  snapshotId: string,
  entries: readonly LedgerLeg[],
  cut: number,
): LedgerPage[] {
  return [
    { tenantId, snapshotId, entries: entries.slice(0, cut), nextCursor: 'page-2' },
    { tenantId, snapshotId, entries: entries.slice(cut), nextCursor: null },
  ];
}

function scheduledReader(schedule: readonly LedgerPage[]): LedgerPageReader {
  return async (cursor) => {
    if (cursor === null) return schedule[0];
    if (cursor === 'page-2') return schedule[1];
    return undefined;
  };
}

describe('ledger hold recovery across bound snapshots', () => {
  it('holds through bad and interrupted evidence, then releases only on complete corrected evidence', async () => {
    const sharedKey = 'reused-movement-key';
    const base = posting(tenantA, 'base', 'cash', 'revenue', 100n);
    const tenantBPosting = posting(tenantB, sharedKey, 'cash-b', 'revenue-b', 25n);
    const tenantAPosting = posting(tenantA, sharedKey, 'cash-a', 'revenue-a', 25n);
    const ledgerInitial = [...base, ...tenantAPosting];
    const sourceInitial = [...base, ...tenantAPosting];
    let previousHold = false;

    const assess = async (
      snapshotId: string,
      ledgerRows: readonly LedgerLeg[],
      sourceRows: readonly LedgerLeg[],
      options: { ledgerCut?: number; sourceCut?: number; staleSourceSnapshot?: string } = {},
    ) => {
      const ledgerPages = pages(tenantA, snapshotId, ledgerRows, options.ledgerCut ?? 2);
      const sourcePages = pages(
        tenantA,
        options.staleSourceSnapshot ?? snapshotId,
        sourceRows,
        options.sourceCut ?? 2,
      );
      const result = await collectLedgerMismatch({
        tenantId: tenantA,
        snapshotId,
        ledgerReader: scheduledReader(ledgerPages),
        sourceReader: scheduledReader(sourcePages),
        previousHold,
      });
      previousHold = result.hold;
      return result;
    };

    // Same movement key is valid in each tenant's independent namespace.
    expect(tenantBPosting.every((leg) => leg.tenantId === tenantB)).toBe(true);
    const tenantBDecision = await collectLedgerMismatch({
      tenantId: tenantB,
      snapshotId: 'snapshot-tenant-b-1',
      ledgerReader: scheduledReader(pages(tenantB, 'snapshot-tenant-b-1', tenantBPosting, 1)),
      sourceReader: scheduledReader(pages(tenantB, 'snapshot-tenant-b-1', tenantBPosting, 1)),
      previousHold: false,
    });
    expect(tenantBDecision).toEqual({ observation: 'clean', hold: false, alert: null });
    expect(await assess('snapshot-clean-1', ledgerInitial, sourceInitial)).toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });

    // A balanced posting with a wrong account passes double-entry validation but disagrees with source.
    const wrongAccount = posting(tenantA, sharedKey, 'cash-a', 'suspense', 25n);
    const badLedger = [...base, ...wrongAccount];
    expect(await assess('snapshot-mismatch-2', badLedger, sourceInitial)).toEqual({
      observation: 'mismatch',
      hold: true,
      alert: { code: 'ledger_mismatch' },
    });

    // A source response from the prior snapshot is unavailable evidence and preserves the hold.
    expect(
      await assess('snapshot-stale-3', badLedger, sourceInitial, {
        staleSourceSnapshot: 'snapshot-clean-1',
      }),
    ).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });

    // Corrected ledger data alone cannot release the hold when the second source page fails.
    const correctedLedger = [...base, ...tenantAPosting];
    const correctedSource = [...base, ...tenantAPosting];
    const incompleteSourceReader: LedgerPageReader = async (cursor) => {
      if (cursor === null) return pages(tenantA, 'snapshot-interrupted-4', correctedSource, 2)[0];
      throw new Error('source read interrupted');
    };
    const interrupted = await collectLedgerMismatch({
      tenantId: tenantA,
      snapshotId: 'snapshot-interrupted-4',
      ledgerReader: scheduledReader(pages(tenantA, 'snapshot-interrupted-4', correctedLedger, 2)),
      sourceReader: incompleteSourceReader,
      previousHold,
    });
    previousHold = interrupted.hold;
    expect(interrupted).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });

    // Full matching pages are the precise point at which the held state is released.
    expect(
      await assess('snapshot-corrected-5', correctedLedger, correctedSource, {
        ledgerCut: 1,
        sourceCut: 3,
      }),
    ).toEqual({
      observation: 'clean',
      hold: false,
      alert: null,
    });
    expect(previousHold).toBe(false);

    // A later duplicate reversal is balanced as a posting but differs from the source snapshot.
    const reversal = posting(tenantA, 'reversal-1', 'revenue-a', 'cash-a', 25n);
    const duplicatedReversal = [...correctedLedger, ...reversal, ...reversal];
    expect(
      await assess('snapshot-duplicate-reversal-6', duplicatedReversal, [
        ...correctedSource,
        ...reversal,
      ]),
    ).toEqual({
      observation: 'mismatch',
      hold: true,
      alert: { code: 'ledger_mismatch' },
    });
  });
});
