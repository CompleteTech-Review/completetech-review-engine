import { describe, expect, it } from 'vitest';
import { reviewCacheRefreshRetryWindows } from '../src/cache-refresh-retry-window.js';

const cache = {
  cacheKeyClass: 'account-summary',
  location: { file: 'config/cache.ts', line: 18 },
  refresh: {
    state: 'enabled',
    policyResolved: true,
    effectiveRefreshLeadMs: 20,
    attemptDurationBoundsMs: [10, 15, 20],
    consecutiveBackoffsMs: [5, 5],
    staleAllowanceMs: 40,
  },
};
const run = (revisions: unknown[]) => reviewCacheRefreshRetryWindows({ revisions });

describe('cache refresh retry windows', () => {
  it('accepts exact equality and identifies the first retry outside the interval', () => {
    const result = run([
      {
        revision: 'r1',
        caches: [
          {
            ...cache,
            refresh: {
              ...cache.refresh,
              attemptDurationBoundsMs: [10, 15],
              consecutiveBackoffsMs: [5],
              effectiveRefreshLeadMs: 20,
              staleAllowanceMs: 10,
            },
          },
        ],
      },
      {
        revision: 'r2',
        caches: [
          {
            ...cache,
            refresh: { ...cache.refresh, effectiveRefreshLeadMs: 20, staleAllowanceMs: 10 },
          },
        ],
      },
    ]);
    expect(result.observations[0]).toMatchObject({
      code: 'fits',
      availableMilliseconds: '30',
      finishMilliseconds: '30',
    });
    expect(result.observations[1]).toMatchObject({
      code: 'retry-outside-window',
      firstRetryOutsideWindow: 2,
      finishMilliseconds: '55',
      availableMilliseconds: '30',
    });
  });

  it('treats immediate expiry as zero available time and retains source locations', () => {
    expect(
      run([
        {
          revision: 'r1',
          caches: [
            {
              ...cache,
              refresh: { ...cache.refresh, effectiveRefreshLeadMs: 0, staleAllowanceMs: 0 },
            },
          ],
        },
      ]).observations[0],
    ).toMatchObject({
      code: 'retry-outside-window',
      firstRetryOutsideWindow: 1,
      location: { file: 'config/cache.ts', line: 18 },
      evidenceLevel: 'model_inferred',
    });
  });

  it('compares retained classes when only explicit backoff changes', () => {
    const result = run([
      { revision: 'r1', caches: [cache] },
      {
        revision: 'r2',
        caches: [{ ...cache, refresh: { ...cache.refresh, consecutiveBackoffsMs: [40, 5] } }],
      },
    ]);
    expect(result.comparisons).toEqual([
      expect.objectContaining({
        cacheKeyClass: 'account-summary',
        fromCode: 'fits',
        toCode: 'retry-outside-window',
        changed: true,
      }),
    ]);
  });

  it('preserves disabled refresh, unknown policy, unbounded waits, and missing durations', () => {
    const results = run([
      {
        revision: 'r1',
        caches: [
          { ...cache, cacheKeyClass: 'off', refresh: { state: 'disabled' } },
          {
            ...cache,
            cacheKeyClass: 'unresolved',
            refresh: { ...cache.refresh, policyResolved: false },
          },
          {
            ...cache,
            cacheKeyClass: 'unbounded',
            refresh: { ...cache.refresh, attemptDurationBoundsMs: [10, undefined, 20] },
          },
          {
            ...cache,
            cacheKeyClass: 'missing',
            refresh: { ...cache.refresh, staleAllowanceMs: undefined },
          },
        ],
      },
    ]).observations;
    expect(results.map((item) => [item.code, item.reason])).toEqual([
      ['refresh-disabled', undefined],
      ['unknown', 'unresolved-policy'],
      ['unknown', 'unbounded-wait'],
      ['unknown', 'missing-duration'],
    ]);
  });

  it('skips unrelated classes and uses exact arithmetic for large safe inputs', () => {
    const huge = Number.MAX_SAFE_INTEGER;
    const result = run([
      { revision: 'r1', caches: [cache, { ...cache, cacheKeyClass: 'removed' }] },
      {
        revision: 'r2',
        caches: [
          {
            ...cache,
            refresh: {
              ...cache.refresh,
              effectiveRefreshLeadMs: huge,
              staleAllowanceMs: huge,
              attemptDurationBoundsMs: [huge],
              consecutiveBackoffsMs: [],
            },
          },
          { ...cache, cacheKeyClass: 'added' },
        ],
      },
    ]);
    expect(result.observations[2]).toMatchObject({
      code: 'fits',
      availableMilliseconds: '18014398509481982',
      finishMilliseconds: '9007199254740991',
    });
    expect(result.comparisons).toHaveLength(1);
  });
});
