import { describe, expect, it } from 'vitest';
import { compareLoopQueryPartitionBatches } from '../src/loop-query-partition-batches.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  batchSize: number | null,
  partitions: readonly (number | null)[],
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file: 'src/items.ts',
  line,
  batchSize,
  partitions,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryPartitionBatches({ before: before as never, after: after as never });

describe('loop query partition batching', () => {
  it('sums rounded calls across nearly empty independent partitions and reports exact counts', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, 10, [10])),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, 10, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1])),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'partition-batch-calls-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          before: { file: 'src/items.ts', line: 12, totalItems: 10, calls: 1 },
          after: { file: 'src/items.ts', line: 20, totalItems: 10, calls: 10 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('rounds each group independently, including exact multiples and zero-sized groups', () => {
    const result = compare(
      snapshot(site('fn', 'q', 'load', 1, 5, [0, 10, 0])),
      snapshot(site('fn', 'q', 'load', 2, 5, [5, 5, 0])),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports distribution changes with unchanged totals, and ignores reordered groups', () => {
    const before = snapshot(site('fn', 'q', 'load', 1, 5, [10, 0]));
    expect(
      compare(before, snapshot(site('fn', 'q', 'load', 2, 5, [1, 9]))).diagnostics,
    ).toMatchObject([{ before: { calls: 2 }, after: { calls: 3 } }]);
    expect(compare(before, snapshot(site('fn', 'q', 'load', 2, 5, [0, 10]))).diagnostics).toEqual(
      [],
    );
  });

  it('keeps unresolved groups, mismatched totals, and incomplete inventories inconclusive', () => {
    const before = snapshot(site('fn', 'q', 'load', 1, 5, [10, 0]));
    for (const after of [
      snapshot(site('fn', 'q', 'load', 2, 5, [5, null])),
      snapshot(site('fn', 'q', 'load', 2, 5, [9])),
      { complete: false, sites: [site('fn', 'q', 'load', 2, 5, [5, 5])] },
    ]) {
      const result = compare(before, after);
      const version: '1.0.0' = result.validatorVersion;
      expect(version).toBe('1.0.0');
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
    }
  });

  it('rejects unsafe counts, batch sizes, and oversized partition inventories', () => {
    expect(() =>
      compare(
        snapshot(site('fn', 'q', 'load', 1, 5, [Number.MAX_SAFE_INTEGER + 1])),
        snapshot(site('fn', 'q', 'load', 2, 5, [1])),
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site('fn', 'q', 'load', 1, Number.MAX_SAFE_INTEGER + 1, [1])),
        snapshot(site('fn', 'q', 'load', 2, 5, [1])),
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site('fn', 'q', 'load', 1, 5, Array(10_001).fill(0))),
        snapshot(site('fn', 'q', 'load', 2, 5, [0])),
      ),
    ).toThrow();
  });

  it('uses safe arithmetic for large counts', () => {
    const result = compare(
      snapshot(site('fn', 'q', 'load', 1, 3, [Number.MAX_SAFE_INTEGER])),
      snapshot(site('fn', 'q', 'load', 2, 2, [Number.MAX_SAFE_INTEGER])),
    );
    expect(result.diagnostics).toMatchObject([
      { before: { calls: 3_002_399_751_580_331 }, after: { calls: 4_503_599_627_370_496 } },
    ]);
  });
});
