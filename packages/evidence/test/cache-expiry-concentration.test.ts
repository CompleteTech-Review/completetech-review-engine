import { describe, expect, it } from 'vitest';
import { reviewCacheExpiryConcentration } from '../src/cache-expiry-concentration.js';

const TIME_ORIGIN = '2026-01-01T00:00:00Z';

const cohort = (
  environment: string,
  resource: string,
  offsetSeconds: number,
  keyCount: unknown,
  file = 'cohorts.yaml',
  line = 1,
) => ({
  environment,
  resource,
  timing: { state: 'instant' as const, offsetSeconds },
  keyCount,
  source: { file, line },
});

const unknownCohort = (
  environment: string,
  resource: string,
  keyCount = 10,
  file = 'cohorts.yaml',
  line = 1,
) => ({
  environment,
  resource,
  timing: { state: 'unknown' as const },
  keyCount,
  source: { file, line },
});

const run = (
  cohorts: unknown[],
  overrides: Partial<{ timeOrigin: unknown; windowSeconds: unknown; capacity: unknown }> = {},
) =>
  reviewCacheExpiryConcentration({
    timeOrigin: TIME_ORIGIN,
    windowSeconds: 60,
    capacity: 100,
    cohorts,
    ...overrides,
  });

describe('offline cache expiry concentration review', () => {
  it('uses a half-open sliding window [start, start + windowSeconds) for exact boundaries', () => {
    // Expiry at t=60 is strictly outside [0, 60)
    const outside = run([
      cohort('prod', 'sessions', 0, 60, 'a.yaml', 1),
      cohort('prod', 'sessions', 60, 50, 'b.yaml', 2),
    ]);
    expect(outside).toEqual({
      unit: 'seconds',
      timeOrigin: TIME_ORIGIN,
      windowSeconds: 60,
      capacity: 100,
      observations: [],
    });

    // Expiry at t=59 is inside [0, 60)
    const inside = run([
      cohort('prod', 'sessions', 0, 60, 'a.yaml', 1),
      cohort('prod', 'sessions', 59, 41, 'b.yaml', 2),
    ]);
    expect(inside.observations).toEqual([
      {
        code: 'capacity-exceeded',
        environment: 'prod',
        resource: 'sessions',
        peakKeyCount: 101,
        capacity: 100,
        windowSeconds: 60,
        witness: {
          windowStartOffsetSeconds: 0,
          windowEndOffsetSeconds: 60,
          peakKeyCount: 101,
          cohortCount: 2,
          sources: [
            { file: 'a.yaml', line: 1 },
            { file: 'b.yaml', line: 2 },
          ],
        },
        sources: [
          { file: 'a.yaml', line: 1 },
          { file: 'b.yaml', line: 2 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    // Exactly at capacity is not reported as newly exceeded
    const exactCapacity = run([
      cohort('prod', 'sessions', 0, 60, 'a.yaml', 1),
      cohort('prod', 'sessions', 59, 40, 'b.yaml', 2),
    ]);
    expect(exactCapacity.observations).toEqual([]);
  });

  it('aggregates simultaneous expirations at the same instant', () => {
    const result = run([
      cohort('prod', 'sessions', 30, 40, 'z.yaml', 9),
      cohort('prod', 'sessions', 30, 35, 'a.yaml', 2),
      cohort('prod', 'sessions', 30, 26, 'm.yaml', 5),
    ]);

    expect(result.observations).toEqual([
      {
        code: 'capacity-exceeded',
        environment: 'prod',
        resource: 'sessions',
        peakKeyCount: 101,
        capacity: 100,
        windowSeconds: 60,
        witness: {
          windowStartOffsetSeconds: 30,
          windowEndOffsetSeconds: 90,
          peakKeyCount: 101,
          cohortCount: 3,
          sources: [
            { file: 'a.yaml', line: 2 },
            { file: 'm.yaml', line: 5 },
            { file: 'z.yaml', line: 9 },
          ],
        },
        sources: [
          { file: 'a.yaml', line: 2 },
          { file: 'm.yaml', line: 5 },
          { file: 'z.yaml', line: 9 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects bursts that cross fixed bucket boundaries', () => {
    // Fixed 60s buckets [0,60) and [60,120) each hold 60 keys (under capacity 100).
    // Sliding window [55,115) holds 120 keys (over capacity 100).
    const result = run([
      cohort('prod', 'catalog', 55, 60, 'first.yaml', 4),
      cohort('prod', 'catalog', 65, 60, 'second.yaml', 8),
      cohort('prod', 'catalog', 180, 10, 'later.yaml', 12),
    ]);

    expect(result.observations).toEqual([
      {
        code: 'capacity-exceeded',
        environment: 'prod',
        resource: 'catalog',
        peakKeyCount: 120,
        capacity: 100,
        windowSeconds: 60,
        witness: {
          windowStartOffsetSeconds: 55,
          windowEndOffsetSeconds: 115,
          peakKeyCount: 120,
          cohortCount: 2,
          sources: [
            { file: 'first.yaml', line: 4 },
            { file: 'second.yaml', line: 8 },
          ],
        },
        sources: [
          { file: 'first.yaml', line: 4 },
          { file: 'later.yaml', line: 12 },
          { file: 'second.yaml', line: 8 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps caches independent across environments and resources', () => {
    const result = run([
      cohort('prod', 'sessions', 10, 60, 'prod-a.yaml', 1),
      cohort('staging', 'sessions', 10, 60, 'staging-a.yaml', 1),
      cohort('prod', 'profiles', 10, 60, 'prod-profiles.yaml', 1),
      cohort('prod', 'sessions', 20, 50, 'prod-b.yaml', 2),
      cohort('staging', 'sessions', 20, 40, 'staging-b.yaml', 2),
    ]);

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'capacity-exceeded',
      environment: 'prod',
      resource: 'sessions',
      peakKeyCount: 110,
      evidenceLevel: 'model_inferred',
    });
  });

  it('does not collide ambiguous composite identities across environment and resource', () => {
    const result = run([
      cohort('prod:us', 'sessions', 10, 60, 'a.yaml', 1),
      cohort('prod', 'us:sessions', 10, 60, 'b.yaml', 1),
    ]);

    expect(result.observations).toEqual([]);
  });

  it('reports unknown timing without claiming a peak or capacity pass', () => {
    const result = run([
      cohort('prod', 'sessions', 10, 90, 'known.yaml', 2),
      unknownCohort('prod', 'sessions', 20, 'unknown.yaml', 7),
      cohort('prod', 'catalog', 10, 50, 'ok.yaml', 1),
    ]);

    expect(result.observations).toEqual([
      {
        code: 'timing-unknown',
        environment: 'prod',
        resource: 'sessions',
        capacity: 100,
        windowSeconds: 60,
        sources: [
          { file: 'known.yaml', line: 2 },
          { file: 'unknown.yaml', line: 7 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports no excess when a spread-out repair keeps every window within capacity', () => {
    const burst = run([
      cohort('prod', 'sessions', 0, 50, 'a.yaml', 1),
      cohort('prod', 'sessions', 10, 50, 'b.yaml', 2),
      cohort('prod', 'sessions', 20, 50, 'c.yaml', 3),
    ]);
    expect(burst.observations).toHaveLength(1);
    expect(burst.observations[0]).toMatchObject({
      code: 'capacity-exceeded',
      peakKeyCount: 150,
    });

    const repaired = run([
      cohort('prod', 'sessions', 0, 50, 'a.yaml', 1),
      cohort('prod', 'sessions', 30, 50, 'b.yaml', 2),
      cohort('prod', 'sessions', 60, 50, 'c.yaml', 3),
    ]);
    expect(repaired.observations).toEqual([]);
  });

  it('produces identical output for reordered input and breaks peak ties deterministically', () => {
    const cohortsA = [
      cohort('prod', 'sessions', 100, 60, 'late-1.yaml', 1),
      cohort('prod', 'sessions', 110, 60, 'late-2.yaml', 2),
      cohort('prod', 'sessions', 10, 60, 'early-1.yaml', 1),
      cohort('prod', 'sessions', 20, 60, 'early-2.yaml', 2),
      cohort('staging', 'catalog', 5, 70, 's1.yaml', 1),
      cohort('staging', 'catalog', 15, 70, 's2.yaml', 2),
    ];
    const cohortsB = [...cohortsA].reverse();

    const resultA = run(cohortsA);
    const resultB = run(cohortsB);

    expect(resultA).toEqual(resultB);
    expect(resultA.observations.map((o) => [o.environment, o.resource])).toEqual([
      ['prod', 'sessions'],
      ['staging', 'catalog'],
    ]);
    // Earliest peak window wins the tie
    expect(resultA.observations[0]?.witness?.windowStartOffsetSeconds).toBe(10);
    expect(resultA.observations[0]?.witness?.windowEndOffsetSeconds).toBe(70);
  });

  it('never accepts TTL-only fields or exposes cache keys', () => {
    const secretKey = 'user:session:secret-token-999';
    let ttlError: unknown;
    try {
      run([
        {
          environment: 'prod',
          resource: 'sessions',
          timing: { state: 'instant', offsetSeconds: 10 },
          keyCount: 50,
          ttlSeconds: 300,
          source: { file: 'ttl.yaml', line: 1 },
        },
      ]);
    } catch (err) {
      ttlError = err;
    }
    expect(ttlError).toBeInstanceOf(Error);
    expect((ttlError as Error).message).toBe('invalid normalized cache expiry concentration input');

    let keysError: unknown;
    try {
      run([
        {
          environment: 'prod',
          resource: 'sessions',
          timing: { state: 'instant', offsetSeconds: 10 },
          keyCount: 1,
          keys: [secretKey],
          source: { file: 'keys.yaml', line: 1 },
        },
      ]);
    } catch (err) {
      keysError = err;
    }
    expect(keysError).toBeInstanceOf(Error);
    expect((keysError as Error).message).toBe(
      'invalid normalized cache expiry concentration input',
    );
    expect((keysError as Error).message).not.toContain(secretKey);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '10', null])(
    'rejects invalid positive numeric field %s without echoing input',
    (invalid) => {
      const secretFile = 'secret-cohort.yaml';
      for (const invoke of [
        () => run([cohort('prod', 'secret-resource', 10, invalid, secretFile)]),
        () =>
          run([cohort('prod', 'secret-resource', 10, 1, secretFile)], { windowSeconds: invalid }),
        () => run([cohort('prod', 'secret-resource', 10, 1, secretFile)], { capacity: invalid }),
      ]) {
        let error: unknown;
        try {
          invoke();
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(
          'invalid normalized cache expiry concentration input',
        );
        expect((error as Error).message).not.toContain(secretFile);
        expect((error as Error).message).not.toContain('secret-resource');
      }
    },
  );

  it('rejects ambiguous identity strings, invalid offsets, window overflow, and oversized inputs', () => {
    const constantError = 'invalid normalized cache expiry concentration input';

    // Invalid / ambiguous identities
    for (const badId of ['', ' prod', 'prod/us', '-prod', 'a'.repeat(129)]) {
      expect(() => run([cohort(badId, 'sessions', 0, 10)])).toThrow(constantError);
      expect(() => run([cohort('prod', badId, 0, 10)])).toThrow(constantError);
    }

    // Invalid time origin
    expect(() => run([], { timeOrigin: '   ' })).toThrow(constantError);
    expect(() => run([], { timeOrigin: 'a'.repeat(129) })).toThrow(constantError);

    // Invalid instant offset (negative, float, unsafe)
    expect(() => run([cohort('prod', 'sessions', -1, 10)])).toThrow(constantError);
    expect(() => run([cohort('prod', 'sessions', 1.5, 10)])).toThrow(constantError);
    expect(() => run([cohort('prod', 'sessions', Number.MAX_SAFE_INTEGER + 1, 10)])).toThrow(
      constantError,
    );

    // Window end overflow
    expect(() =>
      run([cohort('prod', 'sessions', Number.MAX_SAFE_INTEGER, 101)], { windowSeconds: 60 }),
    ).toThrow(constantError);

    // Aggregate keyCount overflow
    expect(() =>
      run([
        cohort('prod', 'sessions', 10, Number.MAX_SAFE_INTEGER),
        cohort('prod', 'sessions', 10, 1),
      ]),
    ).toThrow(constantError);

    // Oversized cohort array (> 1000)
    expect(() => run(Array.from({ length: 1001 }, () => cohort('prod', 'sessions', 0, 1)))).toThrow(
      constantError,
    );

    // Invalid source coordinates
    expect(() =>
      run([{ ...cohort('prod', 'sessions', 0, 10), source: { file: '  ', line: 0 } }]),
    ).toThrow(constantError);

    // Unexpected top-level key
    expect(() =>
      reviewCacheExpiryConcentration({
        timeOrigin: TIME_ORIGIN,
        windowSeconds: 60,
        capacity: 100,
        cohorts: [],
        extra: true,
      }),
    ).toThrow(constantError);

    // Unexpected key on unknown timing
    expect(() =>
      run([
        {
          environment: 'prod',
          resource: 'sessions',
          timing: { state: 'unknown', offsetSeconds: 0 },
          keyCount: 10,
          source: { file: 'cohorts.yaml', line: 1 },
        },
      ]),
    ).toThrow(constantError);
  });
});
