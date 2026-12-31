import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryPageTailWaste,
  type LoopQueryPageTailWasteSite as Site,
} from '../src/loop-query-page-tail-waste.js';

const site = (changes: Partial<Site> = {}): Site => ({
  functionIdentity: 'load',
  siteIdentity: 'orders',
  functionName: 'loadOrders',
  file: 'src/orders.ts',
  line: 12,
  pagination: 'fixed',
  itemCount: 11,
  pageLimit: 6,
  invocationCount: 3,
  ...changes,
});

const snapshot = (...sites: Site[]) => ({ complete: true, sites });
const compare = (before: Site, after: Site) =>
  compareLoopQueryPageTailWaste({ before: snapshot(before), after: snapshot(after) });

describe('loop query page tail waste', () => {
  it('rounds each invocation separately and reports a larger tail with unchanged request count', () => {
    const moved = {
      ...site({ pageLimit: 10, functionName: 'fetchOrders', file: 'lib/read.ts', line: 41 }),
      sql: 'ignored',
    };
    const result = compare(site(), moved);
    const comparison = {
      functionIdentity: 'load',
      siteIdentity: 'orders',
      functionName: 'fetchOrders',
      before: {
        file: 'src/orders.ts',
        line: 12,
        itemCount: 11,
        pageLimit: 6,
        invocationCount: 3,
        requestsPerInvocation: 2,
        unusedSlotsPerInvocation: 1,
        usefulItems: '33',
        requests: '6',
        requestedCapacity: '36',
        unusedSlots: '3',
      },
      after: {
        file: 'lib/read.ts',
        line: 41,
        itemCount: 11,
        pageLimit: 10,
        invocationCount: 3,
        requestsPerInvocation: 2,
        unusedSlotsPerInvocation: 9,
        usefulItems: '33',
        requests: '6',
        requestedCapacity: '60',
        unusedSlots: '27',
      },
      evidenceLevel: 'model_inferred',
    };
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      comparisons: [comparison],
      diagnostics: [
        { code: 'page-tail-waste-increased', ...comparison, additionalUnusedSlots: '24' },
      ],
    });
  });

  it.each([
    [11, 10, '3', '6', '27'],
    [1, 10, '33', '6', '27'],
    [11, 20, '3', '3', '27'],
  ] as const)(
    'reports loss of exact fit from limit %i to %i',
    (from, to, requestsBefore, requestsAfter, unused) => {
      expect(compare(site({ pageLimit: from }), site({ pageLimit: to })).diagnostics).toMatchObject(
        [
          {
            code: 'page-tail-waste-increased',
            before: { requests: requestsBefore, requestedCapacity: '33', unusedSlots: '0' },
            after: { requests: requestsAfter, requestedCapacity: '60', unusedSlots: unused },
          },
        ],
      );
    },
  );

  it.each([{ itemCount: 0 }, { invocationCount: 0 }])(
    'requests nothing for zero work %o',
    (work) => {
      const result = compare(site(work), site({ ...work, pageLimit: 10 }));
      const zero = { requests: '0', usefulItems: '0', requestedCapacity: '0', unusedSlots: '0' };
      expect(result.status).toBe('complete');
      expect(result.comparisons).toMatchObject([{ before: zero, after: zero }]);
      expect(result.diagnostics).toEqual([]);
    },
  );

  it.each([
    [10, 4, '27', '3'],
    [6, 4, '3', '3'],
    [6, 6, '3', '3'],
    [10, 11, '27', '0'],
  ] as const)('does not flag improved or equal fit from %i to %i', (from, to, oldTail, newTail) => {
    const result = compare(site({ pageLimit: from }), site({ pageLimit: to }));
    expect(result.status).toBe('complete');
    expect(result.comparisons).toMatchObject([
      { before: { unusedSlots: oldTail }, after: { unusedSlots: newTail } },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps all products exact even when requests and unused slots exceed safe integers', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const work = { itemCount: max, invocationCount: max };
    const result = compare(site({ ...work, pageLimit: 1 }), site({ ...work, pageLimit: max - 1 }));
    expect(result.diagnostics).toMatchObject([
      {
        before: { requests: '81129638414606663681390495662081', unusedSlots: '0' },
        after: {
          usefulItems: '81129638414606663681390495662081',
          requests: '18014398509481982',
          requestedCapacity: '162259276829213309348382481842180',
          unusedSlots: '81129638414606645666991986180099',
        },
        additionalUnusedSlots: '81129638414606645666991986180099',
      },
    ]);
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it.each([{ itemCount: 12 }, { invocationCount: 4 }, { itemCount: 3, invocationCount: 11 }])(
    'keeps changed workloads inconclusive even if more slots are unused %o',
    (change) => {
      const result = compare(site(), site({ ...change, pageLimit: 10 }));
      expect(result.status).toBe('inconclusive');
      expect(result.comparisons).toEqual([]);
      expect(result.diagnostics).toMatchObject([
        { code: 'inconclusive', reason: 'workload-changed' },
      ]);
    },
  );

  it.each(['itemCount', 'invocationCount', 'pageLimit'] as const)(
    'does not guess missing %s on either side',
    (key) => {
      const missing = { ...site() };
      delete missing[key];
      for (const unresolved of [missing, site({ [key]: null })]) {
        for (const result of [compare(unresolved, site()), compare(site(), unresolved)]) {
          expect(result.status).toBe('inconclusive');
          expect(result.evidenceLevel).toBe('model_inferred');
          expect(result.comparisons).toEqual([]);
          expect(result.diagnostics).toMatchObject([
            { code: 'inconclusive', reason: 'missing-count' },
          ]);
        }
      }
    },
  );

  it('excludes unbounded streams and added or removed sites', () => {
    const stream = site({ pagination: 'unbounded', itemCount: null });
    for (const result of [
      compare(stream, site()),
      compare(site(), stream),
      compare(site(), site({ functionIdentity: 'other', pageLimit: 10 })),
      compare(site(), site({ siteIdentity: 'other', pageLimit: 10 })),
    ]) {
      expect(result).toMatchObject({ status: 'complete', comparisons: [], diagnostics: [] });
    }
  });

  it('orders retained identities deterministically and keeps resolved comparisons alongside gaps', () => {
    const a = site({ functionIdentity: 'a', siteIdentity: 'bc' });
    const b = site({ functionIdentity: 'ab', siteIdentity: 'c' });
    const c = site({ functionIdentity: 'ab', siteIdentity: 'd' });
    const before = [b, c, a];
    const after = [
      { ...c, pageLimit: null },
      { ...a, pageLimit: 10 },
      { ...b, pageLimit: 9 },
    ];
    const result = compareLoopQueryPageTailWaste({
      before: snapshot(...before),
      after: snapshot(...after),
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toMatchObject([
      { code: 'page-tail-waste-increased', siteIdentity: 'bc', additionalUnusedSlots: '24' },
      { code: 'page-tail-waste-increased', siteIdentity: 'c', additionalUnusedSlots: '18' },
      { code: 'inconclusive', siteIdentity: 'd' },
    ]);
    expect(result.comparisons.map((entry) => entry.siteIdentity)).toEqual(['bc', 'c']);
    expect(
      compareLoopQueryPageTailWaste({
        before: snapshot(...before.toReversed()),
        after: snapshot(...after.toReversed()),
      }),
    ).toEqual(result);
  });

  it('suppresses all comparisons for an incomplete inventory on either side', () => {
    for (const side of ['before', 'after'] as const) {
      const input = { before: snapshot(site()), after: snapshot(site({ pageLimit: 10 })) };
      input[side].complete = false;
      expect(compareLoopQueryPageTailWaste(input)).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        comparisons: [],
        diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
      });
    }
  });

  it.each(['itemCount', 'invocationCount', 'pageLimit', 'line'] as const)(
    'rejects invalid %s',
    (key) => {
      for (const value of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1']) {
        expect(() => compare(site({ [key]: value }), site())).toThrow(/site/);
      }
      if (key === 'pageLimit' || key === 'line')
        expect(() => compare(site(), site({ [key]: 0 }))).toThrow(/site/);
    },
  );

  it.each([
    { functionIdentity: ' ' },
    { siteIdentity: 'x'.repeat(513) },
    { functionName: 'bad\nname' },
    { file: '../orders.ts' },
    { file: '/orders.ts' },
    { file: 'a//b' },
    { file: 'a'.repeat(1025) },
    { pagination: 'variable' },
  ])('rejects malformed site metadata %o', (changes) => {
    expect(() => compare(site(), site(changes as Partial<Site>))).toThrow(/site/);
  });

  it('accepts 10,000 distinct sites and rejects one more', () => {
    const sites = Array.from({ length: 10_000 }, (_, i) => site({ siteIdentity: String(i) }));
    const after = snapshot();
    expect(compareLoopQueryPageTailWaste({ before: snapshot(...sites), after }).status).toBe(
      'complete',
    );
    expect(() =>
      compareLoopQueryPageTailWaste({ before: snapshot(...sites, site()), after }),
    ).toThrow(/oversized/);
  });

  it('rejects duplicate identities, conflicting function names and invalid inventories before comparison', () => {
    for (const before of [
      snapshot(site(), site({ line: 42 })),
      snapshot(site(), site({ siteIdentity: 'other', functionName: 'conflict' })),
      { complete: false, sites: [null] },
      { complete: 'true', sites: [] },
      { complete: true, sites: null },
    ]) {
      expect(() =>
        compareLoopQueryPageTailWaste({
          before: before as ReturnType<typeof snapshot>,
          after: snapshot(),
        }),
      ).toThrow();
    }
  });
});
