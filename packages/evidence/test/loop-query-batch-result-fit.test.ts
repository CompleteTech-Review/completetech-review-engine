import { describe, expect, it } from 'vitest';
import { compareLoopQueryBatchResultFit } from '../src/loop-query-batch-result-fit.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  line: number,
  values: Partial<{
    requestedKeyCount: number | null;
    maxBatchSize: number | null;
    rowLimit: number | null;
    oneRowPerRequestedKey: 'yes' | 'no' | 'unknown';
    deduplicatesKeys: 'yes' | 'no' | 'unknown';
    continuationHandled: 'yes' | 'no' | 'unknown';
    multiplicity: 'unknown' | 'single' | 'repeated';
  }> = {},
) => ({
  functionIdentity,
  siteIdentity,
  functionName: 'loadItems',
  file: 'src/items.ts',
  line,
  multiplicity: 'repeated' as const,
  requestedKeyCount: 20,
  maxBatchSize: 5,
  rowLimit: 5,
  oneRowPerRequestedKey: 'yes' as const,
  deduplicatesKeys: 'no' as const,
  continuationHandled: 'no' as const,
  ...values,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryBatchResultFit({ before: before as never, after: after as never });

describe('loop query batch result fit', () => {
  it('flags a newly feasible batch larger than its row limit and attributes both bounds', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'lookup', 10)),
        snapshot(site('fn-1', 'lookup', 24, { maxBatchSize: 8 })),
      ),
    ).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'batch-may-exceed-row-limit',
          functionIdentity: 'fn-1',
          siteIdentity: 'lookup',
          functionName: 'loadItems',
          before: { file: 'src/items.ts', line: 10, batchSize: 5, rowLimit: 5 },
          after: { file: 'src/items.ts', line: 24, batchSize: 8, rowLimit: 5 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not flag equality or a request smaller than its maximum batch', () => {
    expect(
      compare(snapshot(site('fn-1', 'equal', 1)), snapshot(site('fn-1', 'equal', 2))).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site('fn-2', 'tail', 1, { requestedKeyCount: 5, maxBatchSize: 8, rowLimit: 8 })),
        snapshot(site('fn-2', 'tail', 2, { requestedKeyCount: 6, maxBatchSize: 8, rowLimit: 8 })),
      ).diagnostics,
    ).toEqual([]);
  });

  it('still flags an oversized full batch when the final batch is smaller', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'lookup', 10)),
        snapshot(site('fn-1', 'lookup', 20, { requestedKeyCount: 13, maxBatchSize: 8 })),
      ).diagnostics,
    ).toMatchObject([{ code: 'batch-may-exceed-row-limit', after: { batchSize: 8, rowLimit: 5 } }]);
  });

  it('accepts a batch-size reduction that compensates for a lower row limit', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'lookup', 10, { maxBatchSize: 8, rowLimit: 8 })),
        snapshot(site('fn-1', 'lookup', 20, { maxBatchSize: 5, rowLimit: 5 })),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not report when continuation handling retrieves rows beyond the limit', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'lookup', 10)),
        snapshot(site('fn-1', 'lookup', 20, { maxBatchSize: 8, continuationHandled: 'yes' })),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not compare unrelated or non-repeated sites', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'old-site', 10)),
        snapshot(site('fn-1', 'new-site', 20, { maxBatchSize: 8 })),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site('fn-1', 'lookup', 10)),
        snapshot(site('fn-1', 'lookup', 20, { maxBatchSize: 8, multiplicity: 'single' })),
      ).diagnostics,
    ).toEqual([]);
  });

  it('preserves uncertainty in cardinality, deduplication and continuation handling', () => {
    for (const values of [
      { requestedKeyCount: null },
      { oneRowPerRequestedKey: 'unknown' as const },
      { deduplicatesKeys: 'unknown' as const },
      { continuationHandled: 'unknown' as const },
    ]) {
      expect(
        compare(
          snapshot(site('fn-1', 'lookup', 10)),
          snapshot(site('fn-1', 'lookup', 20, { maxBatchSize: 8, ...values })),
        ),
      ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    }
  });

  it('rejects malformed batch and row counts', () => {
    for (const values of [
      { requestedKeyCount: -1 },
      { maxBatchSize: 0 },
      { rowLimit: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      expect(() =>
        compare(snapshot(site('fn-1', 'lookup', 10)), snapshot(site('fn-1', 'lookup', 20, values))),
      ).toThrow();
    }
  });
});
