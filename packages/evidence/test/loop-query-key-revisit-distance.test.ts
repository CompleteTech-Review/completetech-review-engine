import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryKeyRevisitDistance,
  LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION,
  type LoopQueryKeyRevisitEvent,
  type LoopQueryKeyRevisitSite,
} from '../src/loop-query-key-revisit-distance.js';

const read = (iteration: number, key: string): LoopQueryKeyRevisitEvent => ({
  kind: 'read',
  iteration,
  key,
});

const invalidate = (iteration: number): LoopQueryKeyRevisitEvent => ({
  kind: 'invalidate',
  iteration,
});

const site = (
  loopIdentity: string,
  siteIdentity: string,
  loopName: string,
  line: number,
  events: readonly LoopQueryKeyRevisitEvent[] | null,
  overrides: Partial<LoopQueryKeyRevisitSite> = {},
): LoopQueryKeyRevisitSite => ({
  loopIdentity,
  siteIdentity,
  loopName,
  file: 'src/orders.ts',
  line,
  keyIdentity: 'order-id',
  queryIdentity: 'load-order',
  cacheScope: 'request',
  capacity: 2,
  order: 'known',
  events,
  ...overrides,
});

const snapshot = (...sites: LoopQueryKeyRevisitSite[]) => ({ complete: true, sites });

describe('loop query key revisit distance', () => {
  it('detects newly lost reuse when equal key sets are reordered outside the LRU window', () => {
    const before = [
      read(0, 'secret-key-a'),
      read(1, 'secret-key-b'),
      read(2, 'secret-key-a'),
      read(3, 'secret-key-c'),
    ];
    const after = [
      read(0, 'secret-key-a'),
      read(1, 'secret-key-b'),
      read(2, 'secret-key-c'),
      read(3, 'secret-key-a'),
    ];
    const result = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('outer/orders', 'read/order', 'orders', 10, before)),
      after: snapshot(site('outer/orders', 'read/order', 'orders', 14, after)),
    });

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'lru-reuse-lost',
          loopIdentity: 'outer/orders',
          siteIdentity: 'read/order',
          loopName: 'orders',
          cacheScope: 'request',
          before: {
            file: 'src/orders.ts',
            line: 10,
            keyIdentity: 'order-id',
            queryIdentity: 'load-order',
            capacity: 2,
            totalReads: 4,
            compulsoryMisses: 3,
            capacityMisses: 0,
            hits: 1,
            invalidations: 0,
          },
          after: {
            file: 'src/orders.ts',
            line: 14,
            keyIdentity: 'order-id',
            queryIdentity: 'load-order',
            capacity: 2,
            totalReads: 4,
            compulsoryMisses: 3,
            capacityMisses: 1,
            hits: 0,
            invalidations: 0,
          },
          witnesses: [
            {
              previousIteration: 0,
              revisitIteration: 3,
              distinctInterveningKeys: 2,
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-key-a');
    expect(serialized).not.toContain('secret-key-b');
    expect(serialized).not.toContain('secret-key-c');
  });

  it('counts repeated intervening keys only once for distinct reuse distance', () => {
    const trace = [read(0, 'k-a'), read(1, 'k-b'), read(2, 'k-b'), read(3, 'k-b'), read(4, 'k-a')];
    const result = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 2 })),
      after: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 2 })),
    });
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    const narrowed = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 2 })),
      after: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 1 })),
    });
    expect(narrowed.diagnostics).toEqual([
      expect.objectContaining({
        code: 'lru-reuse-lost',
        before: expect.objectContaining({
          compulsoryMisses: 2,
          capacityMisses: 0,
          hits: 3,
          capacity: 2,
        }),
        after: expect.objectContaining({
          compulsoryMisses: 2,
          capacityMisses: 1,
          hits: 2,
          capacity: 1,
        }),
        witnesses: [
          {
            previousIteration: 0,
            revisitIteration: 4,
            distinctInterveningKeys: 1,
          },
        ],
      }),
    ]);
  });

  it('handles exact eviction boundaries at capacity C-1 (hit) and C (capacity miss)', () => {
    const withinBoundary = [read(0, 'a'), read(1, 'b'), read(2, 'a')];
    const atBoundary = [read(0, 'a'), read(1, 'b'), read(2, 'c'), read(3, 'a')];

    // With capacity 2, 1 distinct intervening key hits and 2 distinct intervening keys miss.
    const result = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, withinBoundary, { capacity: 2 })),
      after: snapshot(site('loop', 'read', 'orders', 10, atBoundary, { capacity: 2 })),
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'lru-reuse-lost',
      before: { compulsoryMisses: 2, capacityMisses: 0, hits: 1 },
      after: { compulsoryMisses: 3, capacityMisses: 1, hits: 0 },
      witnesses: [{ previousIteration: 0, revisitIteration: 3, distinctInterveningKeys: 2 }],
    });

    // With capacity 3, 2 distinct intervening keys still hit.
    const fitsInLargerCache = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, withinBoundary, { capacity: 3 })),
      after: snapshot(site('loop', 'read', 'orders', 10, atBoundary, { capacity: 3 })),
    });
    expect(fitsInLargerCache.diagnostics).toEqual([]);
  });

  it('detects lost reuse caused solely by reduced cache capacity and ignores increased capacity', () => {
    const trace = [read(0, 'a'), read(1, 'b'), read(2, 'a')];
    const reduced = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 2 })),
      after: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 1 })),
    });
    expect(reduced.diagnostics).toHaveLength(1);
    expect(reduced.diagnostics[0]).toMatchObject({
      before: { capacity: 2, capacityMisses: 0, hits: 1 },
      after: { capacity: 1, capacityMisses: 1, hits: 0 },
      witnesses: [{ previousIteration: 0, revisitIteration: 2, distinctInterveningKeys: 1 }],
    });

    const increased = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 1 })),
      after: snapshot(site('loop', 'read', 'orders', 10, trace, { capacity: 2 })),
    });
    expect(increased.diagnostics).toEqual([]);
  });

  it('does not pair separate cache scopes, changed key identities, or changed query identities', () => {
    const before = [read(0, 'a'), read(1, 'b'), read(2, 'a')];
    const after = [read(0, 'a'), read(1, 'b'), read(2, 'c'), read(3, 'a')];
    const result = compareLoopQueryKeyRevisitDistance({
      before: snapshot(
        site('loop', 'scope-change', 'orders', 10, before, { cacheScope: 'request' }),
        site('loop', 'key-change', 'orders', 11, before, { keyIdentity: 'order-id' }),
        site('loop', 'query-change', 'orders', 12, before, { queryIdentity: 'load-order' }),
      ),
      after: snapshot(
        site('loop', 'scope-change', 'orders', 10, after, { cacheScope: 'worker' }),
        site('loop', 'key-change', 'orders', 11, after, { keyIdentity: 'customer-id' }),
        site('loop', 'query-change', 'orders', 12, after, { queryIdentity: 'load-customer' }),
      ),
    });
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('treats invalidation boundaries as resetting the reuse epoch instead of capacity misses', () => {
    const before = [read(0, 'a'), read(1, 'b'), read(2, 'a')];
    const invalidated = [read(0, 'a'), read(1, 'b'), invalidate(2), read(3, 'a')];
    const result = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, before, { capacity: 2 })),
      after: snapshot(site('loop', 'read', 'orders', 10, invalidated, { capacity: 2 })),
    });
    expect(result.diagnostics).toEqual([]);

    // After invalidation, capacity misses within the new epoch are still detected.
    const evictedAfterReset = [
      invalidate(0),
      read(1, 'a'),
      read(2, 'b'),
      read(3, 'c'),
      read(4, 'a'),
    ];
    const afterEviction = compareLoopQueryKeyRevisitDistance({
      before: snapshot(site('loop', 'read', 'orders', 10, invalidated, { capacity: 2 })),
      after: snapshot(site('loop', 'read', 'orders', 10, evictedAfterReset, { capacity: 2 })),
    });
    expect(afterEviction.diagnostics).toEqual([
      expect.objectContaining({
        before: expect.objectContaining({ invalidations: 1, capacityMisses: 0 }),
        after: expect.objectContaining({ invalidations: 1, capacityMisses: 1 }),
        witnesses: [{ previousIteration: 1, revisitIteration: 4, distinctInterveningKeys: 2 }],
      }),
    ]);
  });

  it('returns inconclusive when order, cache scope, capacity, trace, or snapshot is unknown or incomplete', () => {
    const trace = [read(0, 'a'), read(1, 'b'), read(2, 'a')];
    const cases: Array<[LoopQueryKeyRevisitSite, LoopQueryKeyRevisitSite]> = [
      [
        site('loop', 'read', 'orders', 10, trace),
        site('loop', 'read', 'orders', 10, trace, { order: 'unknown' }),
      ],
      [
        site('loop', 'read', 'orders', 10, trace),
        site('loop', 'read', 'orders', 10, trace, { cacheScope: null }),
      ],
      [
        site('loop', 'read', 'orders', 10, trace),
        site('loop', 'read', 'orders', 10, trace, { capacity: null }),
      ],
      [site('loop', 'read', 'orders', 10, trace), site('loop', 'read', 'orders', 10, null)],
    ];
    for (const [beforeSite, afterSite] of cases) {
      expect(
        compareLoopQueryKeyRevisitDistance({
          before: snapshot(beforeSite),
          after: snapshot(afterSite),
        }),
      ).toEqual({
        validatorVersion: LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }

    expect(
      compareLoopQueryKeyRevisitDistance({
        before: { complete: false, sites: [site('loop', 'read', 'orders', 10, trace)] },
        after: snapshot(site('loop', 'read', 'orders', 10, trace)),
      }),
    ).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('orders diagnostics deterministically by loop and site identity and rejects invalid inputs without leaking keys', () => {
    const before = [read(0, 'a'), read(1, 'b'), read(2, 'a')];
    const after = [read(0, 'a'), read(1, 'b'), read(2, 'c'), read(3, 'a')];
    const ordered = compareLoopQueryKeyRevisitDistance({
      before: snapshot(
        site('outer/z', 'read/2', 'z', 10, before),
        site('outer/a', 'read/2', 'a', 10, before),
        site('outer/a', 'read/1', 'a', 10, before),
      ),
      after: snapshot(
        site('outer/z', 'read/2', 'z', 10, after),
        site('outer/a', 'read/2', 'a', 10, after),
        site('outer/a', 'read/1', 'a', 10, after),
      ),
    });
    expect(
      ordered.diagnostics.map((item) =>
        item.code === 'inconclusive' ? item.code : `${item.loopIdentity}:${item.siteIdentity}`,
      ),
    ).toEqual(['outer/a:read/1', 'outer/a:read/2', 'outer/z:read/2']);

    const duplicate = site('loop', 'read', 'orders', 10, before);
    expect(() =>
      compareLoopQueryKeyRevisitDistance({
        before: snapshot(duplicate),
        after: snapshot(duplicate, duplicate),
      }),
    ).toThrow();

    expect(() =>
      compareLoopQueryKeyRevisitDistance({
        before: snapshot(site('loop', 'read', 'orders', 10, [read(2, 'a'), read(1, 'b')])),
        after: snapshot(site('loop', 'read', 'orders', 10, before)),
      }),
    ).toThrow();

    expect(() =>
      compareLoopQueryKeyRevisitDistance({
        before: snapshot(site('loop', 'read', 'orders', 10, [read(0, 'bad\nsecret-key')])),
        after: snapshot(site('loop', 'read', 'orders', 10, before)),
      }),
    ).toThrow(/invalid loop query key revisit event/);

    expect(() =>
      compareLoopQueryKeyRevisitDistance({
        before: snapshot(site('loop', 'read', 'orders', 10, before, { capacity: 0 })),
        after: snapshot(site('loop', 'read', 'orders', 10, before)),
      }),
    ).toThrow();
  });
});
