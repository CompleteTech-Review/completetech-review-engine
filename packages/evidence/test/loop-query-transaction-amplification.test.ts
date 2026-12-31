import { describe, expect, it } from 'vitest';
import { compareLoopQueryTransactionAmplification as compare } from '../src/loop-query-transaction-amplification.js';

const site = (
  overrides: Partial<{
    functionIdentity: string;
    siteIdentity: string;
    functionName: string;
    file: string;
    line: number;
    multiplicity: 'unknown' | 'single' | 'repeated';
    queriesPerIteration: number;
    boundaryIdentity: string;
    groupSize: number | null;
    beginRoundTrips: number | null;
    commitRoundTrips: number | null;
    nesting: 'known' | 'unknown';
    ambientTransaction: boolean;
  }> = {},
) => ({
  functionIdentity: 'fn-load',
  siteIdentity: 'query-items',
  functionName: 'loadItems',
  file: 'src/items.ts',
  line: 10,
  multiplicity: 'repeated' as const,
  queriesPerIteration: 1,
  boundaryIdentity: 'tx-items',
  groupSize: 10,
  beginRoundTrips: 1,
  commitRoundTrips: 1,
  nesting: 'known' as const,
  ambientTransaction: false,
  ...overrides,
});
const snap = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const run = (
  before: ReturnType<typeof snap>,
  after: ReturnType<typeof snap>,
  iterationCount: number | null = 10,
) => compare({ before, after, iterationCount });

describe('loop query transaction amplification', () => {
  it('detects one outer transaction moving to one transaction per iteration while query count stays unchanged', () => {
    const result = run(
      snap(site({ groupSize: 10, line: 11 })),
      snap(site({ groupSize: 1, line: 24 })),
      10,
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'transaction-overhead-increased',
          functionIdentity: 'fn-load',
          siteIdentity: 'query-items',
          before: {
            file: 'src/items.ts',
            line: 11,
            queryCount: 10,
            transactionCount: 1,
            beginRoundTrips: 1,
            commitRoundTrips: 1,
          },
          after: {
            file: 'src/items.ts',
            line: 24,
            queryCount: 10,
            transactionCount: 10,
            beginRoundTrips: 10,
            commitRoundTrips: 10,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('counts a partial final transaction group', () => {
    expect(
      run(snap(site({ groupSize: 4 })), snap(site({ groupSize: 2 })), 5).diagnostics,
    ).toMatchObject([
      {
        before: { queryCount: 5, transactionCount: 2, beginRoundTrips: 2, commitRoundTrips: 2 },
        after: { queryCount: 5, transactionCount: 3, beginRoundTrips: 3, commitRoundTrips: 3 },
      },
    ]);
  });

  it('reports zero work for no iterations', () => {
    const result = run(snap(site({ groupSize: 10 })), snap(site({ groupSize: 1 })), 0);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('counts a shared transaction boundary once across multiple access sites', () => {
    const a = site({ siteIdentity: 'query-a', boundaryIdentity: 'shared', groupSize: 10 });
    const b = site({
      siteIdentity: 'query-b',
      boundaryIdentity: 'shared',
      queriesPerIteration: 2,
      groupSize: 10,
      line: 12,
    });
    const nextA = { ...a, groupSize: 1, line: 20 };
    const nextB = { ...b, groupSize: 1, line: 21 };
    expect(run(snap(a, b), snap(nextA, nextB), 10).diagnostics).toMatchObject([
      {
        before: { queryCount: 30, transactionCount: 1, beginRoundTrips: 1, commitRoundTrips: 1 },
        after: { queryCount: 30, transactionCount: 10, beginRoundTrips: 10, commitRoundTrips: 10 },
      },
    ]);
  });

  it('keeps unknown nesting, ambient transactions, and incomplete observations unresolved', () => {
    for (const bad of [
      site({ nesting: 'unknown' }),
      site({ ambientTransaction: true }),
      site({ groupSize: null }),
    ]) {
      expect(run(snap(site()), snap(bad))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    expect(run({ complete: false, sites: [site()] }, snap(site()))).toMatchObject({
      status: 'inconclusive',
    });
  });

  it('rejects unsafe workload and multiplication arithmetic', () => {
    expect(() => run(snap(site()), snap(site()), Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(
      run(
        snap(site({ queriesPerIteration: Number.MAX_SAFE_INTEGER })),
        snap(site({ queriesPerIteration: Number.MAX_SAFE_INTEGER })),
        2,
      ),
    ).toMatchObject({ status: 'inconclusive' });
    expect(() =>
      run(snap(site({ groupSize: Number.MAX_SAFE_INTEGER + 1 })), snap(site())),
    ).toThrow();
  });
});
