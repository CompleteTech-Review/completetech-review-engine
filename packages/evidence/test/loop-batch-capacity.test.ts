import { describe, expect, it } from 'vitest';
import { compareLoopBatchCapacity } from '../src/loop-batch-capacity.js';
import type { LoopQueryBatchSite, LoopQueryBatchSnapshot } from '../src/loop-query-batching.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  batchSize: number | null,
  multiplicity: LoopQueryBatchSite['multiplicity'] = 'repeated',
  file = 'src/items.ts',
): LoopQueryBatchSite => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  batchSize,
});

const snapshot = (
  sites: readonly LoopQueryBatchSite[],
  complete = true,
): LoopQueryBatchSnapshot => ({ complete, sites });

describe('loop batch capacity', () => {
  it('reports supported items, lost capacity, and newly exceeded budget when batch size shrinks', () => {
    const result = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'query-1', 'loadItems', 12, 5)]),
      after: snapshot([site('fn-1', 'query-1', 'loadItems', 20, 2)]),
      callBudget: 4,
      itemCount: 15,
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.unresolvedSizes).toEqual([]);
    expect(result.unknownMultiplicity).toEqual([]);
    expect(result.unmatchedSites).toEqual([]);
    expect(result.comparisons).toEqual([
      {
        functionIdentity: 'fn-1',
        siteIdentity: 'query-1',
        functionName: 'loadItems',
        callBudget: 4,
        before: {
          file: 'src/items.ts',
          line: 12,
          batchSize: 5,
          supportedItems: '20',
          calls: 3,
          spareItems: '5',
          exceedsBudget: false,
        },
        after: {
          file: 'src/items.ts',
          line: 20,
          batchSize: 2,
          supportedItems: '8',
          calls: 8,
          spareItems: '0',
          exceedsBudget: true,
        },
        lostCapacity: '12',
        newlyExceedsBudget: true,
        callsUnchanged: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'batch-capacity-reduced',
        functionIdentity: 'fn-1',
        siteIdentity: 'query-1',
        functionName: 'loadItems',
        callBudget: 4,
        before: {
          file: 'src/items.ts',
          line: 12,
          batchSize: 5,
          supportedItems: '20',
          calls: 3,
          spareItems: '5',
          exceedsBudget: false,
        },
        after: {
          file: 'src/items.ts',
          line: 20,
          batchSize: 2,
          supportedItems: '8',
          calls: 8,
          spareItems: '0',
          exceedsBudget: true,
        },
        lostCapacity: '12',
        newlyExceedsBudget: true,
        callsUnchanged: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles exact budget boundaries and partial final batches', () => {
    const exact = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 5)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 5)]),
      callBudget: 3,
      itemCount: 15,
    });
    expect(exact.comparisons[0]).toMatchObject({
      before: { supportedItems: '15', calls: 3, spareItems: '0', exceedsBudget: false },
      after: { supportedItems: '15', calls: 3, spareItems: '0', exceedsBudget: false },
      lostCapacity: '0',
      newlyExceedsBudget: false,
    });
    expect(exact.diagnostics).toEqual([]);

    const oneOver = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 5)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 4)]),
      callBudget: 3,
      itemCount: 13,
    });
    expect(oneOver.comparisons[0]).toMatchObject({
      before: { supportedItems: '15', calls: 3, spareItems: '2', exceedsBudget: false },
      after: { supportedItems: '12', calls: 4, spareItems: '0', exceedsBudget: true },
      lostCapacity: '3',
      newlyExceedsBudget: true,
      callsUnchanged: false,
    });

    const partialFit = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 4)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 4)]),
      callBudget: 3,
      itemCount: 9,
    });
    expect(partialFit.comparisons[0]).toMatchObject({
      before: { supportedItems: '12', calls: 3, spareItems: '3', exceedsBudget: false },
      after: { supportedItems: '12', calls: 3, spareItems: '3', exceedsBudget: false },
      lostCapacity: '0',
      newlyExceedsBudget: false,
    });
  });

  it('handles zero budget and zero workload boundaries', () => {
    const zeroBudget = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 5)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 2)]),
      callBudget: 0,
      itemCount: 1,
    });
    expect(zeroBudget.status).toBe('complete');
    expect(zeroBudget.comparisons[0]).toMatchObject({
      before: { supportedItems: '0', calls: 1, spareItems: '0', exceedsBudget: true },
      after: { supportedItems: '0', calls: 1, spareItems: '0', exceedsBudget: true },
      lostCapacity: '0',
      newlyExceedsBudget: false,
      callsUnchanged: true,
    });
    expect(zeroBudget.diagnostics).toEqual([]);

    const zeroWorkload = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 5)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 2)]),
      callBudget: 0,
      itemCount: 0,
    });
    expect(zeroWorkload.comparisons[0]).toMatchObject({
      before: { supportedItems: '0', calls: 0, spareItems: '0', exceedsBudget: false },
      after: { supportedItems: '0', calls: 0, spareItems: '0', exceedsBudget: false },
      lostCapacity: '0',
      newlyExceedsBudget: false,
      callsUnchanged: true,
    });
  });

  it('reports lost capacity when workload call counts stay stable despite reduced spare capacity', () => {
    const result = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 6)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 14, 5)]),
      callBudget: 3,
      itemCount: 10,
    });

    expect(result.status).toBe('complete');
    expect(result.comparisons[0]).toMatchObject({
      before: { supportedItems: '18', calls: 2, spareItems: '8', exceedsBudget: false },
      after: { supportedItems: '15', calls: 2, spareItems: '5', exceedsBudget: false },
      lostCapacity: '3',
      newlyExceedsBudget: false,
      callsUnchanged: true,
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'batch-capacity-reduced',
      lostCapacity: '3',
      newlyExceedsBudget: false,
      callsUnchanged: true,
      evidenceLevel: 'model_inferred',
    });
  });

  it('tracks moved sites by stable identity across files and lines', () => {
    const result = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 12, 10, 'repeated', 'src/old.ts')]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 48, 5, 'repeated', 'src/new.ts')]),
      callBudget: 4,
      itemCount: 25,
    });

    expect(result.status).toBe('complete');
    expect(result.unmatchedSites).toEqual([]);
    expect(result.comparisons[0]).toMatchObject({
      functionIdentity: 'fn-1',
      siteIdentity: 'q-1',
      before: { file: 'src/old.ts', line: 12, batchSize: 10, supportedItems: '40' },
      after: { file: 'src/new.ts', line: 48, batchSize: 5, supportedItems: '20' },
      lostCapacity: '20',
      newlyExceedsBudget: true,
    });
  });

  it('tracks unresolved batch sizes, unknown multiplicity, and unmatched sites separately', () => {
    const result = compareLoopBatchCapacity({
      before: snapshot([
        site('fn-1', 'resolved', 'loadItems', 10, 10),
        site('fn-1', 'missing-size', 'loadItems', 20, null),
        site('fn-1', 'unknown-mult', 'loadItems', 30, 10, 'unknown'),
        site('fn-only-before', 'q-1', 'removedFn', 40, 5),
      ]),
      after: snapshot([
        site('fn-1', 'resolved', 'loadItems', 10, 5),
        site('fn-1', 'missing-size', 'loadItems', 20, 4),
        site('fn-1', 'unknown-mult', 'loadItems', 30, 5, 'repeated'),
        site('fn-only-after', 'q-1', 'addedFn', 50, 2),
      ]),
      callBudget: 3,
      itemCount: 10,
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.comparisons.map((c) => c.siteIdentity)).toEqual(['resolved']);
    expect(result.unresolvedSizes).toEqual([
      {
        functionIdentity: 'fn-1',
        siteIdentity: 'missing-size',
        functionName: 'loadItems',
        before: { file: 'src/items.ts', line: 20, batchSize: null },
        after: { file: 'src/items.ts', line: 20, batchSize: 4 },
      },
    ]);
    expect(result.unknownMultiplicity).toEqual([
      {
        functionIdentity: 'fn-1',
        siteIdentity: 'unknown-mult',
        functionName: 'loadItems',
        before: { file: 'src/items.ts', line: 30, multiplicity: 'unknown', batchSize: 10 },
        after: { file: 'src/items.ts', line: 30, multiplicity: 'repeated', batchSize: 5 },
      },
    ]);
    expect(result.unmatchedSites).toEqual([
      {
        side: 'after',
        functionIdentity: 'fn-only-after',
        siteIdentity: 'q-1',
        functionName: 'addedFn',
        file: 'src/items.ts',
        line: 50,
        multiplicity: 'repeated',
        batchSize: 2,
      },
      {
        side: 'before',
        functionIdentity: 'fn-only-before',
        siteIdentity: 'q-1',
        functionName: 'removedFn',
        file: 'src/items.ts',
        line: 40,
        multiplicity: 'repeated',
        batchSize: 5,
      },
    ]);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'batch-capacity-reduced', siteIdentity: 'resolved' }),
        { code: 'inconclusive', reason: 'unresolved-batch-size' },
        { code: 'inconclusive', reason: 'unknown-multiplicity' },
      ]),
    );
  });

  it('returns inconclusive for incomplete snapshots or missing call budgets without assigning a budget', () => {
    const incomplete = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 5)], false),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 2)], true),
      callBudget: 3,
      itemCount: 10,
    });
    expect(incomplete).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      comparisons: [],
      unresolvedSizes: [],
      unknownMultiplicity: [],
      unmatchedSites: [],
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    });

    const missingBudget = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 5)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 2)]),
      callBudget: null,
      itemCount: 10,
    });
    expect(missingBudget).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      comparisons: [],
      unresolvedSizes: [],
      unknownMultiplicity: [],
      unmatchedSites: [],
      diagnostics: [{ code: 'inconclusive', reason: 'missing-call-budget' }],
    });
  });

  it('computes capacity without requiring a workload item count', () => {
    const result = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 8)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, 4)]),
      callBudget: 5,
      itemCount: null,
    });

    expect(result.status).toBe('complete');
    expect(result.comparisons[0]).toMatchObject({
      before: {
        supportedItems: '40',
        calls: null,
        spareItems: null,
        exceedsBudget: null,
      },
      after: {
        supportedItems: '20',
        calls: null,
        spareItems: null,
        exceedsBudget: null,
      },
      lostCapacity: '20',
      newlyExceedsBudget: null,
      callsUnchanged: null,
    });
  });

  it('computes exact products beyond Number.MAX_SAFE_INTEGER without overflow', () => {
    const budget = 1_000_000_000;
    const beforeBatch = 10_000_000;
    const afterBatch = 9_999_999;

    const result = compareLoopBatchCapacity({
      before: snapshot([site('fn-1', 'q-1', 'loadItems', 10, beforeBatch)]),
      after: snapshot([site('fn-1', 'q-1', 'loadItems', 10, afterBatch)]),
      callBudget: budget,
      itemCount: Number.MAX_SAFE_INTEGER,
    });

    // beforeSupported = 10_000_000_000_000_000 (10^16 > 2^53 - 1)
    // afterSupported  =  9_999_999_000_000_000
    // lostCapacity    =          1_000_000_000
    // MAX_SAFE_INTEGER = 9_007_199_254_740_991
    expect(result.status).toBe('complete');
    expect(result.comparisons[0]).toMatchObject({
      before: {
        supportedItems: '10000000000000000',
        calls: 900_719_926,
        spareItems: '992800745259009',
        exceedsBudget: false,
      },
      after: {
        supportedItems: '9999999000000000',
        calls: 900_720_016,
        spareItems: '992799745259009',
        exceedsBudget: false,
      },
      lostCapacity: '1000000000',
      newlyExceedsBudget: false,
      callsUnchanged: false,
    });
  });

  it('orders results deterministically regardless of input order', () => {
    const a = site('fn-a', 'q-1', 'alpha', 1, 10);
    const b = site('fn-b', 'q-2', 'beta', 2, 10);
    const r1 = compareLoopBatchCapacity({
      before: snapshot([b, a]),
      after: snapshot([
        { ...b, batchSize: 5 },
        { ...a, batchSize: 5 },
      ]),
      callBudget: 2,
      itemCount: 12,
    });
    const r2 = compareLoopBatchCapacity({
      before: snapshot([a, b]),
      after: snapshot([
        { ...a, batchSize: 5 },
        { ...b, batchSize: 5 },
      ]),
      callBudget: 2,
      itemCount: 12,
    });
    expect(r1).toEqual(r2);
    expect(r1.comparisons.map((c) => c.functionIdentity)).toEqual(['fn-a', 'fn-b']);
  });

  it('rejects invalid inputs, duplicate identities, contradictory names, and unsafe integers', () => {
    expect(() =>
      compareLoopBatchCapacity({
        before: snapshot([site('fn-1', 'q-1', 'loadItems', 1, 5)]),
        after: snapshot([site('fn-1', 'q-1', 'loadItems', 1, 5)]),
        callBudget: -1,
        itemCount: 1,
      }),
    ).toThrow();
    expect(() =>
      compareLoopBatchCapacity({
        before: snapshot([site('fn-1', 'q-1', 'loadItems', 1, 5)]),
        after: snapshot([site('fn-1', 'q-1', 'loadItems', 1, 5)]),
        callBudget: Number.MAX_SAFE_INTEGER + 1,
        itemCount: 1,
      }),
    ).toThrow();
    expect(() =>
      compareLoopBatchCapacity({
        before: snapshot([site('fn-1', 'q-1', 'loadItems', 1, 5)]),
        after: snapshot([site('fn-1', 'q-1', 'loadItems', 1, 5)]),
        callBudget: 1,
        itemCount: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toThrow();
    expect(() =>
      compareLoopBatchCapacity({
        before: snapshot([
          site('fn-1', 'q-1', 'loadItems', 1, 5),
          site('fn-1', 'q-1', 'loadItems', 2, 5),
        ]),
        after: snapshot([]),
        callBudget: 1,
        itemCount: 1,
      }),
    ).toThrow();
    expect(() =>
      compareLoopBatchCapacity({
        before: snapshot([
          site('fn-1', 'q-1', 'loadItems', 1, 5),
          site('fn-1', 'q-2', 'otherName', 2, 5),
        ]),
        after: snapshot([]),
        callBudget: 1,
        itemCount: 1,
      }),
    ).toThrow();
  });
});
