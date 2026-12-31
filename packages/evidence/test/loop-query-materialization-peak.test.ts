import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryMaterializationPeak,
  LOOP_QUERY_MATERIALIZATION_PEAK_VERSION,
} from '../src/loop-query-materialization-peak.js';

const site = (overrides: Record<string, unknown> = {}) => ({
  functionIdentity: 'fn-1',
  siteIdentity: 'query-1',
  functionName: 'loadItems',
  file: 'src/items.ts',
  line: 12,
  multiplicity: 'repeated',
  batchRowCounts: [4, 4, 2],
  projectedBytesPerRow: 10,
  ...overrides,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryMaterializationPeak({ before: before as never, after: after as never });

describe('loop query materialization peak', () => {
  it('compares consuming and retaining lifetimes and reports growth at equal row totals', () => {
    const result = compare(
      snapshot(site({ batchRowCounts: [5, 5], projectedBytesPerRow: 8 })),
      snapshot(
        site({ file: 'src/next.ts', line: 20, batchRowCounts: [10], projectedBytesPerRow: 12 }),
      ),
    );
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_MATERIALIZATION_PEAK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'retained-payload-peak-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          before: {
            file: 'src/items.ts',
            line: 12,
            totalRows: 10,
            batchCount: 2,
            maxBatchRows: 5,
            consumingPeakBytes: 40,
            retainingPeakBytes: 80,
          },
          after: {
            file: 'src/next.ts',
            line: 20,
            totalRows: 10,
            batchCount: 1,
            maxBatchRows: 10,
            consumingPeakBytes: 120,
            retainingPeakBytes: 120,
          },
          retainedPeakIncreaseBytes: 40,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('uses the largest uneven batch for consumption and the sum for retention', () => {
    const result = compare(
      snapshot(site({ batchRowCounts: [3, 3, 1] })),
      snapshot(site({ batchRowCounts: [3, 3, 1] })),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    const largerAfter = compare(
      snapshot(site({ batchRowCounts: [3, 3, 1] })),
      snapshot(site({ batchRowCounts: [3, 3, 2] })),
    );
    expect(largerAfter.diagnostics).toMatchObject([
      {
        before: { totalRows: 7, consumingPeakBytes: 30, retainingPeakBytes: 70 },
        after: { totalRows: 8, consumingPeakBytes: 30, retainingPeakBytes: 80 },
      },
    ]);
  });

  it('handles empty batches and an empty plan as zero payload', () => {
    const result = compare(
      snapshot(site({ batchRowCounts: [0, 0] })),
      snapshot(site({ batchRowCounts: [] })),
    );
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('returns inconclusive for unknown sizes and incomplete snapshots', () => {
    for (const unresolved of [
      site({ batchRowCounts: null }),
      site({ projectedBytesPerRow: null }),
    ]) {
      expect(compare(snapshot(unresolved), snapshot(site()))).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    expect(compare({ complete: false, sites: [site()] }, snapshot(site()))).toMatchObject({
      status: 'inconclusive',
    });
  });

  it('is deterministic under site and batch permutations and preserves source attribution', () => {
    const before = snapshot(
      site({
        functionIdentity: 'fn-b',
        siteIdentity: 'b',
        functionName: 'readB',
        batchRowCounts: [2, 3],
      }),
      site({
        functionIdentity: 'fn-a',
        siteIdentity: 'a',
        functionName: 'readA',
        batchRowCounts: [2, 2],
      }),
    );
    const after = snapshot(
      site({
        functionIdentity: 'fn-a',
        siteIdentity: 'a',
        functionName: 'readA',
        batchRowCounts: [2, 2],
      }),
      site({
        functionIdentity: 'fn-b',
        siteIdentity: 'b',
        functionName: 'readB',
        batchRowCounts: [3, 3],
      }),
    );
    const reversed = compare(
      { ...before, sites: [...before.sites].reverse() },
      { ...after, sites: [...after.sites].reverse() },
    );
    expect(reversed).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          functionIdentity: 'fn-b',
          siteIdentity: 'b',
          functionName: 'readB',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(before, after)).toEqual(reversed);
  });

  it('accepts exact safe boundaries and rejects malformed, oversized, and overflowing input', () => {
    expect(
      compare(
        snapshot(site({ batchRowCounts: [Number.MAX_SAFE_INTEGER], projectedBytesPerRow: 1 })),
        snapshot(site({ batchRowCounts: [Number.MAX_SAFE_INTEGER], projectedBytesPerRow: 1 })),
      ),
    ).toMatchObject({ status: 'complete' });
    for (const bad of [
      site({ line: 0 }),
      site({ file: '../items.ts' }),
      site({ batchRowCounts: [-1] }),
      site({ batchRowCounts: [1.5] }),
      site({ projectedBytesPerRow: -1 }),
      site({ multiplicity: 'sometimes' }),
    ])
      expect(() => compare(snapshot(bad), snapshot(site()))).toThrow();
    expect(
      compare(snapshot(site({ batchRowCounts: [Number.MAX_SAFE_INTEGER, 1] })), snapshot(site())),
    ).toMatchObject({ status: 'inconclusive' });
    expect(
      compare(
        snapshot(site({ batchRowCounts: [Number.MAX_SAFE_INTEGER], projectedBytesPerRow: 2 })),
        snapshot(site()),
      ),
    ).toMatchObject({ status: 'inconclusive' });
    expect(() =>
      compare(snapshot(...new Array(10_001).fill(null).map(() => site())), snapshot()),
    ).toThrow();
    expect(() =>
      compare(snapshot(site({ batchRowCounts: new Array(100_001).fill(0) })), snapshot(site())),
    ).toThrow();
  });
});
