import { describe, expect, it } from 'vitest';
import { reviewCacheRefreshLeaseCoverage } from '../src/cache-refresh-lease-coverage.js';

const pool = (id: string, leaseSeconds: unknown, maxSeconds: unknown, renewal: unknown = { state: 'none' }) => ({
  id,
  lease: { state: 'finite', seconds: leaseSeconds },
  refresh: { state: 'finite', seconds: maxSeconds },
  renewal,
  sources: {
    lease: { file: 'cache.yaml', line: 4 },
    refresh: { file: 'refresh-policy.yaml', line: 9 },
  },
});

const guaranteed = (intervalSeconds: unknown, maxRenewals: unknown, file = 'renewal.yaml') => ({
  state: 'guaranteed',
  intervalSeconds,
  maxRenewals,
  source: { file, line: 12 },
});

const review = (pools: unknown[]) => reviewCacheRefreshLeaseCoverage({ pools });

describe('cache refresh lease coverage', () => {
  it('accepts a refresh that finishes before lease expiry and reports the exact expiry boundary as a gap', () => {
    expect(review([pool('pool-a', 10, 9)]).findings).toEqual([]);
    expect(review([pool('pool-a', 10, 10)]).findings).toEqual([
      expect.objectContaining({ code: 'ownership-gap', pool: 'pool-a', firstGapSeconds: 10,
        responsibleSource: { role: 'lease', file: 'cache.yaml', line: 4 }, evidenceLevel: 'model_inferred' }),
    ]);
  });

  it('counts only guaranteed renewals that happen strictly before expiry', () => {
    expect(review([pool('pool-a', 10, 25, guaranteed(9, 2))]).findings).toEqual([]);
    expect(review([pool('pool-a', 10, 29, guaranteed(9, 2))]).findings).toEqual([
      expect.objectContaining({ firstGapSeconds: 28, responsibleSource: { role: 'renewal', file: 'renewal.yaml', line: 12 } }),
    ]);
    expect(review([pool('pool-a', 10, 30, guaranteed(10, 3))]).findings).toEqual([
      expect.objectContaining({ firstGapSeconds: 10, responsibleSource: { role: 'renewal', file: 'renewal.yaml', line: 12 } }),
    ]);
  });

  it('reports a missed renewal interval and a shortened lease against the first lease boundary', () => {
    expect(review([pool('pool-a', 10, 20, guaranteed(11, 4))]).findings[0]).toMatchObject({
      code: 'ownership-gap', firstGapSeconds: 10, responsibleSource: { role: 'renewal' },
    });
    expect(review([pool('pool-a', 5, 18, guaranteed(4, 3))]).findings[0]).toMatchObject({
      code: 'ownership-gap', firstGapSeconds: 17, responsibleSource: { role: 'renewal' },
    });
  });

  it('reports finite renewal exhaustion and an unbounded refresh duration', () => {
    expect(review([pool('pool-a', 10, 31, guaranteed(9, 2))]).findings[0]).toMatchObject({ firstGapSeconds: 28 });
    const unbounded = pool('pool-a', 10, 0);
    unbounded.refresh = { state: 'unbounded' };
    expect(review([unbounded]).findings[0]).toMatchObject({ code: 'ownership-gap', firstGapSeconds: 10 });
  });

  it('keeps pools independent and marks unknown duration or renewal guarantees inconclusive', () => {
    const a = pool('pool-a', 5, 20, guaranteed(4, 4));
    const b = pool('pool-b', 30, 12);
    const unknownDuration = pool('pool-c', 10, 1);
    unknownDuration.refresh = { state: 'unknown' };
    const unknownRenewal = pool('pool-d', 10, 25, { state: 'unknown', source: { file: 'maybe.yaml', line: 2 } });
    expect(review([a, b, unknownDuration, unknownRenewal]).findings).toEqual([
      expect.objectContaining({ pool: 'pool-c', code: 'coverage-unknown', responsibleSource: { role: 'refresh' } }),
      expect.objectContaining({ pool: 'pool-d', code: 'coverage-unknown', responsibleSource: { role: 'renewal', file: 'maybe.yaml' } }),
    ]);
  });

  it('rejects malformed declarations without exposing their values', () => {
    expect(() => review([pool('secret-pool', 0, 20)])).toThrow('invalid normalized cache refresh lease input');
  });
});
