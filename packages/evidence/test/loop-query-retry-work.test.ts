import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_RETRY_WORK_VERSION,
  compareLoopQueryRetryWork,
  type LoopQueryRetryScope,
} from '../src/loop-query-retry-work.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  retryScope: LoopQueryRetryScope,
  options: {
    readonly batchSize?: number | null;
    readonly maxAttempts?: number | null;
    readonly multiplicity?: 'unknown' | 'single' | 'repeated';
    readonly file?: string;
  } = {},
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file: options.file ?? 'src/items.ts',
  line,
  multiplicity: options.multiplicity ?? 'repeated',
  batchSize: options.batchSize === undefined ? 4 : options.batchSize,
  retryScope,
  maxAttempts: options.maxAttempts === undefined ? 3 : options.maxAttempts,
});

const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });

const compare = (
  before: unknown,
  after: unknown,
  itemCount: number | null = 10,
  failingBatchIndex: number | null = 3,
) =>
  compareLoopQueryRetryWork({
    before: before as never,
    after: after as never,
    itemCount,
    failingBatchIndex,
  });

describe('loop query retry work', () => {
  it('reports excess dispatched reads for a partial-tail last batch moving from batch retry to loop replay', () => {
    // itemCount=10, batchSize=4 => batches of [4, 4, 2] => batchCount=3
    // failingBatchIndex=3, maxAttempts=3:
    //   batch scope: (3 - 1) + 3 = 5 calls
    //   loop scope:  (3 - 1) * 3 + 3 = 9 calls
    //   excess:      9 - 5 = 4 calls
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, 'batch', { batchSize: 4, maxAttempts: 3 })),
      snapshot(site('fn-1', 'query-1', 'loadItems', 28, 'loop', { batchSize: 4, maxAttempts: 3 })),
      10,
      3,
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_RETRY_WORK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'retry-replay-work-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          itemCount: 10,
          batchCount: '3',
          failingBatchIndex: 3,
          before: {
            file: 'src/items.ts',
            line: 12,
            batchSize: 4,
            retryScope: 'batch',
            maxAttempts: 3,
            calls: '5',
          },
          after: {
            file: 'src/items.ts',
            line: 28,
            batchSize: 4,
            retryScope: 'loop',
            maxAttempts: 3,
            calls: '9',
          },
          excessCalls: '4',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports exact work for an interior failing batch', () => {
    // itemCount=20, batchSize=5 => batchCount=4
    // failingBatchIndex=2, maxAttempts=4:
    //   batch scope: 4 + (4 - 1) = 7
    //   loop scope:  (4 - 1) * 2 + 4 = 10
    //   excess:      3
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { batchSize: 5, maxAttempts: 4 })),
      snapshot(site('fn-1', 'query-1', 'loadItems', 22, 'loop', { batchSize: 5, maxAttempts: 4 })),
      20,
      2,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'retry-replay-work-increased',
        batchCount: '4',
        failingBatchIndex: 2,
        before: { calls: '7' },
        after: { calls: '10' },
        excessCalls: '3',
      },
    ]);
  });

  it('produces no excess when the first batch fails', () => {
    // failingBatchIndex=1 => no earlier batches are replayed under loop scope
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, 'batch', { batchSize: 4, maxAttempts: 5 })),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop', { batchSize: 4, maxAttempts: 5 })),
      10,
      1,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('produces no excess when only one attempt is allowed', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, 'batch', { batchSize: 4, maxAttempts: 1 })),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop', { batchSize: 4, maxAttempts: 1 })),
      10,
      3,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('computes exact large totals beyond MAX_SAFE_INTEGER using integer strings', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const itemCount = maxSafe;
    const batchSize = 1;
    const maxAttempts = 4;
    const failingBatchIndex = maxSafe;

    const batchCount = BigInt(itemCount);
    const expectedBatchCalls = batchCount + BigInt(maxAttempts - 1);
    const expectedLoopCalls = BigInt(maxAttempts - 1) * BigInt(failingBatchIndex) + batchCount;
    const expectedExcess = expectedLoopCalls - expectedBatchCalls;

    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 1, 'batch', { batchSize, maxAttempts })),
      snapshot(site('fn-1', 'query-1', 'loadItems', 2, 'loop', { batchSize, maxAttempts })),
      itemCount,
      failingBatchIndex,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'retry-replay-work-increased',
        functionIdentity: 'fn-1',
        siteIdentity: 'query-1',
        functionName: 'loadItems',
        itemCount,
        batchCount: batchCount.toString(),
        failingBatchIndex,
        before: {
          file: 'src/items.ts',
          line: 1,
          batchSize,
          retryScope: 'batch',
          maxAttempts,
          calls: expectedBatchCalls.toString(),
        },
        after: {
          file: 'src/items.ts',
          line: 2,
          batchSize,
          retryScope: 'loop',
          maxAttempts,
          calls: expectedLoopCalls.toString(),
        },
        excessCalls: expectedExcess.toString(),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores unchanged scopes, loop-to-batch improvements, moved sites and non-repeated sites', () => {
    const batch = site('fn-1', 'query-1', 'loadItems', 10, 'batch');
    const loop = site('fn-1', 'query-1', 'loadItems', 20, 'loop');

    expect(compare(snapshot(batch), snapshot(batch)).diagnostics).toEqual([]);
    expect(compare(snapshot(loop), snapshot(loop)).diagnostics).toEqual([]);
    expect(compare(snapshot(loop), snapshot(batch)).diagnostics).toEqual([]);
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch')),
        snapshot(site('fn-1', 'query-2', 'loadItems', 20, 'loop')),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { multiplicity: 'single' })),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop')),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site('fn-a', 'query', 'loadItems', 10, 'batch')),
        snapshot(site('fn-b', 'query', 'loadItems', 20, 'loop')),
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps incomplete inventories, unknown bounds and non-comparable sites inconclusive', () => {
    const before = snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch'));
    const after = snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop'));

    const inconclusive = {
      validatorVersion: LOOP_QUERY_RETRY_WORK_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };

    expect(compare({ complete: false, sites: before.sites }, after)).toEqual(inconclusive);
    expect(compare(before, { complete: false, sites: after.sites })).toEqual(inconclusive);
    expect(compare(before, after, null, 3)).toEqual(inconclusive);
    expect(compare(before, after, 10, null)).toEqual(inconclusive);
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { batchSize: null })),
        after,
      ),
    ).toEqual(inconclusive);
    expect(compare(before, snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'unknown')))).toEqual(
      inconclusive,
    );
    expect(
      compare(
        before,
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop', { maxAttempts: null })),
      ),
    ).toEqual(inconclusive);
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { batchSize: 5 })),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop', { batchSize: 4 })),
        10,
        2,
      ),
    ).toEqual(inconclusive);
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { maxAttempts: 2 })),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop', { maxAttempts: 3 })),
        10,
        2,
      ),
    ).toEqual(inconclusive);
  });

  it('orders diagnostics deterministically regardless of input site order', () => {
    const aBefore = site('fn-a', 'q1', 'alpha', 1, 'batch');
    const aAfter = site('fn-a', 'q1', 'alpha', 2, 'loop');
    const bBefore = site('fn-b', 'q1', 'beta', 3, 'batch');
    const bAfter = site('fn-b', 'q1', 'beta', 4, 'loop');

    const forward = compare(snapshot(aBefore, bBefore), snapshot(aAfter, bAfter));
    const reversed = compare(snapshot(bBefore, aBefore), snapshot(bAfter, aAfter));

    expect(forward).toEqual(reversed);
    expect(forward.diagnostics).toHaveLength(2);
  });

  it('rejects impossible batch indices and empty workloads with a failing batch', () => {
    const before = snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { batchSize: 4 }));
    const after = snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop', { batchSize: 4 }));

    expect(() => compare(before, after, 10, 0)).toThrow();
    expect(() => compare(before, after, 10, -1)).toThrow();
    expect(() => compare(before, after, 10, 4)).toThrow();
    expect(() => compare(before, after, 0, 1)).toThrow();
  });

  it('rejects invalid inputs, unsafe integers, duplicate sites and oversized inventories', () => {
    const before = snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch'));
    const after = snapshot(site('fn-1', 'query-1', 'loadItems', 20, 'loop'));

    expect(() => compare(before, after, Number.MAX_SAFE_INTEGER + 1, 1)).toThrow();
    expect(() => compare(before, after, 10, Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 10, 'batch', {
            batchSize: Number.MAX_SAFE_INTEGER + 1,
          }),
        ),
        after,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 10, 'batch', {
            maxAttempts: Number.MAX_SAFE_INTEGER + 1,
          }),
        ),
        after,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { maxAttempts: 0 })),
        after,
      ),
    ).toThrow();
    expect(() =>
      compare(snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { batchSize: 0 })), after),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 10, 'batch', { file: '../secret.ts' })),
        after,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 10, 'batch'),
          site('fn-1', 'query-1', 'loadItems', 11, 'batch'),
        ),
        after,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 10, 'batch'),
          site('fn-1', 'query-2', 'otherName', 11, 'batch'),
        ),
        after,
      ),
    ).toThrow();

    const oversized = Array.from({ length: 10_001 }, (_, index) =>
      site(`fn-${index}`, 'query-1', 'loadItems', index + 1, 'batch'),
    );
    expect(() => compare({ complete: true, sites: oversized }, after)).toThrow();
  });
});
