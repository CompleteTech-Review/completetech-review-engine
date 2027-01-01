import { describe, expect, it } from 'vitest';
import { reviewCachePromotionLifetime } from '../src/cache-promotion-lifetime.js';

const finite = (value: number, unit = 's') => ({ state: 'finite', value, unit });
const route = (
  routeId: string,
  key: string,
  insertion: number,
  promotion: number,
  life: unknown,
  policy: unknown,
  file = `${routeId}.yaml`,
) => ({
  routeId,
  key,
  insertionOffset: finite(insertion, 'ms'),
  promotionOffset: finite(promotion, 'ms'),
  sourceLifetime: life,
  destinationPolicy: policy,
  source: { file, line: 1 },
});
const fresh = (value: number, unit = 'ms') => ({
  kind: 'fresh-duration',
  duration: finite(value, unit),
});
const inherited = () => ({ kind: 'inherit-remaining-lifetime' });

describe('offline cache promotion lifetime review', () => {
  it('reports exact fresh duration excess for a near-expiry promotion and equality', () => {
    const result = reviewCachePromotionLifetime({
      routes: [
        route('edge-to-core', 'item', 0, 9_000, finite(10, 's'), fresh(5_000)),
        route('edge-to-core-equal', 'item', 0, 9_000, finite(10, 's'), fresh(1_000)),
      ],
    });
    expect(
      result.observations.map(({ code, sourceDeadlineMs, destinationDeadlineMs, excessMs }) => ({
        code,
        sourceDeadlineMs,
        destinationDeadlineMs,
        excessMs,
      })),
    ).toEqual([
      {
        code: 'freshness-extended',
        sourceDeadlineMs: 10_000,
        destinationDeadlineMs: 14_000,
        excessMs: 4_000,
      },
      {
        code: 'freshness-preserved',
        sourceDeadlineMs: 10_000,
        destinationDeadlineMs: 10_000,
        excessMs: 0,
      },
    ]);
  });

  it('detects extension from a shorter destination duration and preserves absolute expiry', () => {
    const result = reviewCachePromotionLifetime({
      routes: [
        route('short-ttl', 'item', 0, 8_000, finite(10, 's'), fresh(4_000)),
        route('inherited', 'item', 0, 8_000, finite(10, 's'), inherited()),
      ],
    });
    expect(result.observations.map((item) => [item.code, item.excessMs])).toEqual([
      ['freshness-preserved', 0],
      ['freshness-extended', 2_000],
    ]);
  });

  it('retains late promotions and marks missing time bases inconclusive', () => {
    const result = reviewCachePromotionLifetime({
      routes: [
        route('late', 'item', 0, 12_000, finite(10, 's'), fresh(4_000)),
        route('unknown', 'item', 0, 5_000, { state: 'unknown' }, fresh(4_000)),
        {
          ...route('no-offset', 'item', 0, 5_000, finite(10, 's'), inherited()),
          promotionOffset: { state: 'unknown' },
        },
      ],
    });
    expect(
      result.observations.map(({ code, routeId, excessMs }) => [code, routeId, excessMs]),
    ).toEqual([
      ['promoted-after-source-expiry', 'late', 6_000],
      ['timing-unavailable', 'no-offset', undefined],
      ['timing-unavailable', 'unknown', undefined],
    ]);
  });

  it('keeps equal keys on unrelated routes distinct and sorts deterministically', () => {
    const result = reviewCachePromotionLifetime({
      routes: [
        route('z-route', 'same-key', 0, 5_000, finite(10, 's'), fresh(10_000)),
        route('a-route', 'same-key', 0, 5_000, finite(10, 's'), inherited()),
      ],
    });
    expect(result.observations.map((item) => [item.routeId, item.code])).toEqual([
      ['a-route', 'freshness-preserved'],
      ['z-route', 'freshness-extended'],
    ]);
    expect(result.observations.every((item) => item.evidenceLevel === 'model_inferred')).toBe(true);
  });

  it('rejects malformed and oversized normalized input without echoing values', () => {
    expect(() =>
      reviewCachePromotionLifetime({
        routes: Array.from({ length: 1001 }, () => route('r', 'k', 0, 1, finite(2), inherited())),
      }),
    ).toThrow('invalid normalized cache promotion lifetime input');
    expect(() =>
      reviewCachePromotionLifetime({
        routes: [route('bad route', 'secret-key', 0, 1, finite(2), inherited())],
      }),
    ).toThrow('invalid normalized cache promotion lifetime input');
    expect(() => reviewCachePromotionLifetime({ routes: [], extra: true })).toThrow(
      'invalid normalized cache promotion lifetime input',
    );
  });
});
