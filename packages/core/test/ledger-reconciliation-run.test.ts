import { describe, expect, it, vi } from 'vitest';
import { createLedgerPosting } from '../src/ledger-postings.js';
import type { LedgerPage, LedgerPageReader } from '../src/ledger-snapshot-pages.js';
import {
  runLedgerReconciliation,
  type LedgerReconciliationRecord,
  type LedgerReconciliationTarget,
} from '../src/ledger-reconciliation-run.js';

function makePage(
  tenantId: string,
  snapshotId: string,
  entries: readonly unknown[],
  nextCursor: string | null,
): LedgerPage {
  return { tenantId, snapshotId, entries, nextCursor };
}

function makeReader(pages: readonly (LedgerPage | undefined)[]): LedgerPageReader {
  return async (cursor) => {
    if (cursor === null) return pages[0];
    return pages[Number(cursor)];
  };
}

function makeBalancedTarget(
  tenantId: string,
  snapshotId: string,
  previousHold = false,
): LedgerReconciliationTarget {
  const first = createLedgerPosting({
    tenantId,
    key: `${tenantId}-1`,
    debitAccount: 'customer:credits',
    creditAccount: 'review:consumed',
    units: 100n,
  });
  const second = createLedgerPosting({
    tenantId,
    key: `${tenantId}-2`,
    debitAccount: 'customer:credits',
    creditAccount: 'review:consumed',
    units: 250n,
  });
  const reader = makeReader([
    makePage(tenantId, snapshotId, [first[0], second[0]], '1'),
    makePage(tenantId, snapshotId, [first[1], second[1]], null),
  ]);
  return {
    tenantId,
    snapshotId,
    previousHold,
    ledgerReader: reader,
    sourceReader: reader,
  };
}

describe('runLedgerReconciliation', () => {
  it('reconciles balanced postings created by createLedgerPosting across pages', async () => {
    const recorded: LedgerReconciliationRecord[] = [];
    const result = await runLedgerReconciliation({
      targets: [makeBalancedTarget('tenant-a', 'snap-a')],
      recordResult: async (record) => {
        recorded.push(record);
      },
    });

    expect(result).toEqual({
      outcomes: [
        {
          status: 'clean',
          tenantId: 'tenant-a',
          snapshotId: 'snap-a',
          decision: { observation: 'clean', hold: false, alert: null },
        },
      ],
      summary: { total: 1, clean: 1, mismatch: 0, unavailable: 0, recordingFailed: 0 },
    });
    expect(recorded).toEqual([
      {
        tenantId: 'tenant-a',
        snapshotId: 'snap-a',
        previousHold: false,
        decision: { observation: 'clean', hold: false, alert: null },
      },
    ]);
  });

  it('detects a missing leg across a page break as mismatch', async () => {
    const tenantId = 'tenant-miss';
    const snapshotId = 'snap-miss';
    const pair = createLedgerPosting({
      tenantId,
      key: 'mv-1',
      debitAccount: 'debit',
      creditAccount: 'credit',
      units: 42n,
    });
    const ledgerReader = makeReader([
      makePage(tenantId, snapshotId, [pair[0]], '1'),
      makePage(tenantId, snapshotId, [], null),
    ]);
    const sourceReader = makeReader([
      makePage(tenantId, snapshotId, [pair[0]], '1'),
      makePage(tenantId, snapshotId, [pair[1]], null),
    ]);

    const recorded: LedgerReconciliationRecord[] = [];
    const result = await runLedgerReconciliation({
      targets: [{ tenantId, snapshotId, previousHold: false, ledgerReader, sourceReader }],
      recordResult: async (record) => {
        recorded.push(record);
      },
    });

    expect(result.outcomes).toEqual([
      {
        status: 'mismatch',
        tenantId,
        snapshotId,
        decision: { observation: 'mismatch', hold: true, alert: { code: 'ledger_mismatch' } },
      },
    ]);
    expect(result.summary).toEqual({
      total: 1,
      clean: 0,
      mismatch: 1,
      unavailable: 0,
      recordingFailed: 0,
    });
    expect(recorded[0]?.decision.observation).toBe('mismatch');
  });

  it('reports a late reader failure as unavailable without leaking error details', async () => {
    const tenantId = 'tenant-late-fail';
    const snapshotId = 'snap-late-fail';
    const pair = createLedgerPosting({
      tenantId,
      key: 'mv-1',
      debitAccount: 'debit',
      creditAccount: 'credit',
      units: 10n,
    });
    const ledgerReader = makeReader([makePage(tenantId, snapshotId, pair, null)]);
    const sourceReader: LedgerPageReader = async (cursor) => {
      if (cursor === null) return makePage(tenantId, snapshotId, [pair[0]], 'page-2');
      throw new Error('sensitive backend timeout for tenant-late-fail');
    };

    const recorded: LedgerReconciliationRecord[] = [];
    const result = await runLedgerReconciliation({
      targets: [{ tenantId, snapshotId, previousHold: false, ledgerReader, sourceReader }],
      recordResult: async (record) => {
        recorded.push(record);
      },
    });

    expect(result.outcomes).toEqual([
      {
        status: 'unavailable',
        tenantId,
        snapshotId,
        decision: {
          observation: 'unavailable',
          hold: true,
          alert: { code: 'ledger_unavailable' },
        },
      },
    ]);
    expect(result.summary).toEqual({
      total: 1,
      clean: 0,
      mismatch: 0,
      unavailable: 1,
      recordingFailed: 0,
    });
    expect(JSON.stringify(result)).not.toContain('sensitive');
    expect(JSON.stringify(recorded)).not.toContain('sensitive');
  });

  it('reports a rejected recorder distinctly and succeeds on retry with the same snapshot identity', async () => {
    const target = makeBalancedTarget('tenant-retry', 'snap-retry-1', false);
    const seenAttempts: { tenantId: string; snapshotId: string }[] = [];
    let shouldReject = true;

    const recordResult = async (record: LedgerReconciliationRecord): Promise<void> => {
      seenAttempts.push({ tenantId: record.tenantId, snapshotId: record.snapshotId });
      if (shouldReject) {
        throw new Error('private recorder write failure');
      }
    };

    const firstRun = await runLedgerReconciliation({
      targets: [target],
      recordResult,
    });

    expect(firstRun).toEqual({
      outcomes: [
        {
          status: 'recording_failed',
          tenantId: 'tenant-retry',
          snapshotId: 'snap-retry-1',
          decision: { observation: 'clean', hold: false, alert: null },
        },
      ],
      summary: { total: 1, clean: 0, mismatch: 0, unavailable: 0, recordingFailed: 1 },
    });
    expect(JSON.stringify(firstRun)).not.toContain('private recorder');

    shouldReject = false;
    const retryRun = await runLedgerReconciliation({
      targets: [target],
      recordResult,
    });

    expect(retryRun).toEqual({
      outcomes: [
        {
          status: 'clean',
          tenantId: 'tenant-retry',
          snapshotId: 'snap-retry-1',
          decision: { observation: 'clean', hold: false, alert: null },
        },
      ],
      summary: { total: 1, clean: 1, mismatch: 0, unavailable: 0, recordingFailed: 0 },
    });
    expect(seenAttempts).toEqual([
      { tenantId: 'tenant-retry', snapshotId: 'snap-retry-1' },
      { tenantId: 'tenant-retry', snapshotId: 'snap-retry-1' },
    ]);
  });

  it('continues processing independent tenants without mixing entries or carrying holds', async () => {
    const heldUnavailable: LedgerReconciliationTarget = {
      tenantId: 'tenant-held',
      snapshotId: 'snap-held',
      previousHold: true,
      ledgerReader: async () => undefined,
      sourceReader: async () => undefined,
    };
    const cleanAfterHold = makeBalancedTarget('tenant-clean', 'snap-clean', false);
    const foreignLedger = createLedgerPosting({
      tenantId: 'tenant-held',
      key: 'cross-tenant',
      debitAccount: 'a',
      creditAccount: 'b',
      units: 5n,
    });
    const mismatchedTarget: LedgerReconciliationTarget = {
      tenantId: 'tenant-mismatch',
      snapshotId: 'snap-mismatch',
      previousHold: false,
      ledgerReader: makeReader([
        makePage('tenant-mismatch', 'snap-mismatch', [foreignLedger[0]], null),
      ]),
      sourceReader: makeReader([makePage('tenant-mismatch', 'snap-mismatch', [], null)]),
    };

    const recorded: LedgerReconciliationRecord[] = [];
    const result = await runLedgerReconciliation({
      targets: [heldUnavailable, cleanAfterHold, mismatchedTarget],
      recordResult: async (record) => {
        recorded.push(record);
      },
    });

    expect(result.summary).toEqual({
      total: 3,
      clean: 1,
      mismatch: 0,
      unavailable: 2,
      recordingFailed: 0,
    });
    expect(result.outcomes[0]).toEqual({
      status: 'unavailable',
      tenantId: 'tenant-held',
      snapshotId: 'snap-held',
      decision: { observation: 'unavailable', hold: true, alert: { code: 'ledger_unavailable' } },
    });
    expect(result.outcomes[1]).toEqual({
      status: 'clean',
      tenantId: 'tenant-clean',
      snapshotId: 'snap-clean',
      decision: { observation: 'clean', hold: false, alert: null },
    });
    expect(result.outcomes[2]).toEqual({
      status: 'unavailable',
      tenantId: 'tenant-mismatch',
      snapshotId: 'snap-mismatch',
      decision: { observation: 'unavailable', hold: true, alert: { code: 'ledger_unavailable' } },
    });
    expect(recorded.map((item) => [item.tenantId, item.previousHold])).toEqual([
      ['tenant-held', true],
      ['tenant-clean', false],
      ['tenant-mismatch', false],
    ]);
  });

  it('continues processing remaining tenants when one recording fails', async () => {
    const first = makeBalancedTarget('tenant-1', 'snap-1');
    const second = makeBalancedTarget('tenant-2', 'snap-2');
    const recorded: string[] = [];

    const result = await runLedgerReconciliation({
      targets: [first, second],
      recordResult: async (record) => {
        if (record.tenantId === 'tenant-1') throw new Error('boom');
        recorded.push(record.tenantId);
      },
    });

    expect(result.summary).toEqual({
      total: 2,
      clean: 1,
      mismatch: 0,
      unavailable: 0,
      recordingFailed: 1,
    });
    expect(result.outcomes[0]?.status).toBe('recording_failed');
    expect(result.outcomes[1]?.status).toBe('clean');
    expect(recorded).toEqual(['tenant-2']);
  });

  it('returns an empty summary for an empty batch without calling the recorder', async () => {
    const recordResult = vi.fn(async () => {});
    const result = await runLedgerReconciliation({ targets: [], recordResult });

    expect(result).toEqual({
      outcomes: [],
      summary: { total: 0, clean: 0, mismatch: 0, unavailable: 0, recordingFailed: 0 },
    });
    expect(recordResult).not.toHaveBeenCalled();
  });

  it('refuses invalid batches before calling any reader or recorder', async () => {
    const readerSpy = vi.fn<LedgerPageReader>(async () => undefined);
    const recorderSpy = vi.fn(async () => {});

    const baseTarget: LedgerReconciliationTarget = {
      tenantId: 'tenant-dup',
      snapshotId: 'snap-1',
      previousHold: false,
      ledgerReader: readerSpy,
      sourceReader: readerSpy,
    };

    // Duplicate tenant binding
    await expect(
      runLedgerReconciliation({
        targets: [baseTarget, { ...baseTarget, snapshotId: 'snap-2' }],
        recordResult: recorderSpy,
      }),
    ).rejects.toThrow(/duplicate/i);

    // Over maxTargets bound
    await expect(
      runLedgerReconciliation({
        targets: [baseTarget, { ...baseTarget, tenantId: 'tenant-two', snapshotId: 'snap-2' }],
        recordResult: recorderSpy,
        maxTargets: 1,
      }),
    ).rejects.toThrow(/limit|bound/i);

    // Missing reader
    await expect(
      runLedgerReconciliation({
        targets: [
          {
            ...baseTarget,
            ledgerReader: 'not-a-function' as unknown as LedgerPageReader,
          },
        ],
        recordResult: recorderSpy,
      }),
    ).rejects.toThrow();

    // Non-boolean previousHold
    await expect(
      runLedgerReconciliation({
        targets: [
          {
            ...baseTarget,
            previousHold: 'yes' as unknown as boolean,
          },
        ],
        recordResult: recorderSpy,
      }),
    ).rejects.toThrow();

    // Blank snapshotId
    await expect(
      runLedgerReconciliation({
        targets: [{ ...baseTarget, snapshotId: '   ' }],
        recordResult: recorderSpy,
      }),
    ).rejects.toThrow();

    // Invalid maxTargets
    await expect(
      runLedgerReconciliation({
        targets: [],
        recordResult: recorderSpy,
        maxTargets: 0,
      }),
    ).rejects.toThrow();

    expect(readerSpy).not.toHaveBeenCalled();
    expect(recorderSpy).not.toHaveBeenCalled();
  });

  it('captures target bindings before any await so caller mutation cannot redirect reads', async () => {
    const first = makeBalancedTarget('tenant-a', 'snap-a');
    const second = makeBalancedTarget('tenant-b', 'snap-b');
    const hijackedReader = vi.fn<LedgerPageReader>(async () => undefined);
    const targets: LedgerReconciliationTarget[] = [first, second];
    const limits = { maxPagesPerStream: 10, maxEntriesPerStream: 100 };

    const result = await runLedgerReconciliation({
      targets,
      limits,
      recordResult: async () => {
        // Mutate caller inputs after first target is processed
        second.tenantId = 'tenant-hijacked';
        second.ledgerReader = hijackedReader;
        limits.maxEntriesPerStream = 1;
      },
    });

    expect(hijackedReader).not.toHaveBeenCalled();
    expect(result.summary).toEqual({
      total: 2,
      clean: 2,
      mismatch: 0,
      unavailable: 0,
      recordingFailed: 0,
    });
    expect(result.outcomes.map((o) => o.tenantId)).toEqual(['tenant-a', 'tenant-b']);
  });
});
