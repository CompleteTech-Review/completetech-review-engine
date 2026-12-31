import { describe, expect, it } from 'vitest';
import {
  reviewCacheRefreshWindow,
  type CacheRefreshTimeUnit,
} from '../src/cache-refresh-window.js';

const expiry = (
  environment: string,
  resource: string,
  value: unknown,
  unit: unknown = 's',
  file = 'cache.yaml',
  line = 10,
) => ({
  environment,
  resource,
  expiry: { state: 'finite' as const, value, unit },
  source: { file, line },
});

const schedule = (
  environment: string,
  resource: string,
  value: unknown,
  unit: unknown = 's',
  file = 'refresh.yaml',
  line = 20,
) => ({
  environment,
  resource,
  refreshAfter: { state: 'finite' as const, value, unit },
  source: { file, line },
});

const duration = (
  environment: string,
  resource: string,
  value: unknown,
  unit: unknown = 's',
  file = 'worker.yaml',
  line = 30,
) => ({
  environment,
  resource,
  maxRefreshDuration: { state: 'finite' as const, value, unit },
  source: { file, line },
});

const run = (expiries: unknown[], schedules: unknown[], durations: unknown[]) =>
  reviewCacheRefreshWindow({ expiries, schedules, durations });

describe('offline cache refresh window review', () => {
  it('distinguishes positive headroom, completion reaching boundary, and starting after expiry', () => {
    const headroom = run(
      [expiry('prod', 'sessions', 60, 's')],
      [schedule('prod', 'sessions', 45, 's')],
      [duration('prod', 'sessions', 14999, 'ms')],
    );
    expect(headroom.unit).toBe('ms');
    expect(headroom.observations).toEqual([
      {
        code: 'positive-headroom',
        environment: 'prod',
        resource: 'sessions',
        expiryMs: 60_000,
        refreshAfterMs: 45_000,
        maxRefreshDurationMs: 14_999,
        completionMs: 59_999,
        headroomMs: 1,
        sources: [
          { role: 'expiry', file: 'cache.yaml', line: 10 },
          { role: 'schedule', file: 'refresh.yaml', line: 20 },
          { role: 'duration', file: 'worker.yaml', line: 30 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const exactBoundary = run(
      [expiry('prod', 'sessions', 1, 'm')],
      [schedule('prod', 'sessions', 45, 's')],
      [duration('prod', 'sessions', 15_000, 'ms')],
    );
    expect(exactBoundary.observations).toEqual([
      expect.objectContaining({
        code: 'refresh-reaches-boundary',
        expiryMs: 60_000,
        refreshAfterMs: 45_000,
        maxRefreshDurationMs: 15_000,
        completionMs: 60_000,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(exactBoundary.observations[0]?.headroomMs).toBeUndefined();

    const overrunByOne = run(
      [expiry('prod', 'sessions', 60, 's')],
      [schedule('prod', 'sessions', 45, 's')],
      [duration('prod', 'sessions', 15_001, 'ms')],
    );
    expect(overrunByOne.observations).toEqual([
      expect.objectContaining({
        code: 'refresh-reaches-boundary',
        expiryMs: 60_000,
        refreshAfterMs: 45_000,
        maxRefreshDurationMs: 15_001,
        completionMs: 60_001,
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const startsAtExpiry = run(
      [expiry('prod', 'sessions', 60, 's')],
      [schedule('prod', 'sessions', 60, 's')],
      [duration('prod', 'sessions', 1, 'ms')],
    );
    expect(startsAtExpiry.observations).toEqual([
      expect.objectContaining({
        code: 'refresh-reaches-boundary',
        expiryMs: 60_000,
        refreshAfterMs: 60_000,
        maxRefreshDurationMs: 1,
        completionMs: 60_001,
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const startsAfter = run(
      [expiry('prod', 'sessions', 60, 's')],
      [schedule('prod', 'sessions', 60_001, 'ms')],
      [duration('prod', 'sessions', 1, 's')],
    );
    expect(startsAfter.observations).toEqual([
      expect.objectContaining({
        code: 'refresh-starts-after-expiry',
        expiryMs: 60_000,
        refreshAfterMs: 60_001,
        maxRefreshDurationMs: 1_000,
        completionMs: 61_001,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(startsAfter.observations[0]?.headroomMs).toBeUndefined();
  });

  it('normalizes mixed time units accurately across ms, s, m, and h', () => {
    const result = run(
      [expiry('prod', 'catalog', 1, 'h')],
      [schedule('prod', 'catalog', 50, 'm')],
      [duration('prod', 'catalog', 599, 's')],
    );
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'positive-headroom',
        expiryMs: 3_600_000,
        refreshAfterMs: 3_000_000,
        maxRefreshDurationMs: 599_000,
        completionMs: 3_599_000,
        headroomMs: 1_000,
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const equal = run(
      [expiry('prod', 'catalog', 1, 'h')],
      [schedule('prod', 'catalog', 50, 'm')],
      [duration('prod', 'catalog', 600, 's')],
    );
    expect(equal.observations[0]).toMatchObject({
      code: 'refresh-reaches-boundary',
      completionMs: 3_600_000,
    });
  });

  it('treats disabled expiry separately from zero and marks unknown timing unavailable', () => {
    const disabled = run(
      [
        {
          environment: 'prod',
          resource: 'sessions',
          expiry: { state: 'disabled' },
          source: { file: 'cache.yaml', line: 5 },
        },
      ],
      [schedule('prod', 'sessions', 30, 's')],
      [duration('prod', 'sessions', 5, 's')],
    );
    expect(disabled.observations).toEqual([
      {
        code: 'expiry-disabled',
        environment: 'prod',
        resource: 'sessions',
        sources: [
          { role: 'expiry', file: 'cache.yaml', line: 5 },
          { role: 'schedule', file: 'refresh.yaml', line: 20 },
          { role: 'duration', file: 'worker.yaml', line: 30 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const unknownExpiry = run(
      [
        {
          environment: 'prod',
          resource: 'sessions',
          expiry: { state: 'unknown' },
          source: { file: 'cache.yaml', line: 5 },
        },
      ],
      [schedule('prod', 'sessions', 30, 's')],
      [duration('prod', 'sessions', 5, 's')],
    );
    expect(unknownExpiry.observations[0]?.code).toBe('timing-unavailable');

    const unknownSchedule = run(
      [expiry('prod', 'sessions', 60, 's')],
      [
        {
          environment: 'prod',
          resource: 'sessions',
          refreshAfter: { state: 'unknown' },
          source: { file: 'refresh.yaml', line: 6 },
        },
      ],
      [duration('prod', 'sessions', 5, 's')],
    );
    expect(unknownSchedule.observations[0]?.code).toBe('timing-unavailable');

    const unknownDuration = run(
      [expiry('prod', 'sessions', 60, 's')],
      [schedule('prod', 'sessions', 30, 's')],
      [
        {
          environment: 'prod',
          resource: 'sessions',
          maxRefreshDuration: { state: 'unknown' },
          source: { file: 'worker.yaml', line: 7 },
        },
      ],
    );
    expect(unknownDuration.observations[0]?.code).toBe('timing-unavailable');
  });

  it('reports missing expiry, schedule, or duration distinctly without defaulting', () => {
    expect(
      run([], [schedule('prod', 'sessions', 30, 's')], [duration('prod', 'sessions', 5, 's')])
        .observations[0],
    ).toMatchObject({
      code: 'missing-expiry',
      environment: 'prod',
      resource: 'sessions',
      evidenceLevel: 'model_inferred',
    });

    expect(
      run([expiry('prod', 'sessions', 60, 's')], [], [duration('prod', 'sessions', 5, 's')])
        .observations[0],
    ).toMatchObject({
      code: 'missing-schedule',
      environment: 'prod',
      resource: 'sessions',
      evidenceLevel: 'model_inferred',
    });

    expect(
      run([expiry('prod', 'sessions', 60, 's')], [schedule('prod', 'sessions', 30, 's')], [])
        .observations[0],
    ).toMatchObject({
      code: 'missing-duration',
      environment: 'prod',
      resource: 'sessions',
      evidenceLevel: 'model_inferred',
    });
  });

  it('deduplicates equivalent duplicate settings across units and reports conflicts deterministically', () => {
    const equivalent = run(
      [
        expiry('prod', 'sessions', 1, 'm', 'b.yaml', 2),
        expiry('prod', 'sessions', 60, 's', 'a.yaml', 1),
      ],
      [schedule('prod', 'sessions', 30, 's')],
      [duration('prod', 'sessions', 5000, 'ms')],
    );
    expect(equivalent.observations).toHaveLength(1);
    expect(equivalent.observations[0]).toMatchObject({
      code: 'positive-headroom',
      expiryMs: 60_000,
      headroomMs: 25_000,
    });
    expect(equivalent.observations[0]?.sources.map((s) => s.file)).toEqual([
      'a.yaml',
      'b.yaml',
      'refresh.yaml',
      'worker.yaml',
    ]);

    const expiryConflict = run(
      [
        expiry('prod', 'sessions', 60, 's', 'z.yaml', 2),
        expiry('prod', 'sessions', 61, 's', 'a.yaml', 1),
      ],
      [schedule('prod', 'sessions', 30, 's')],
      [duration('prod', 'sessions', 5, 's')],
    );
    expect(expiryConflict.observations[0]).toMatchObject({
      code: 'conflicting-expiries',
      evidenceLevel: 'model_inferred',
    });
    expect(expiryConflict.observations[0]?.expiryMs).toBeUndefined();

    const scheduleConflict = run(
      [expiry('prod', 'sessions', 60, 's')],
      [
        schedule('prod', 'sessions', 30, 's', 'b.yaml', 2),
        schedule('prod', 'sessions', 31, 's', 'a.yaml', 1),
      ],
      [duration('prod', 'sessions', 5, 's')],
    );
    expect(scheduleConflict.observations[0]).toMatchObject({
      code: 'conflicting-schedules',
      evidenceLevel: 'model_inferred',
    });

    const durationConflict = run(
      [expiry('prod', 'sessions', 60, 's')],
      [schedule('prod', 'sessions', 30, 's')],
      [
        duration('prod', 'sessions', 5, 's', 'b.yaml', 2),
        duration('prod', 'sessions', 5001, 'ms', 'a.yaml', 1),
      ],
    );
    expect(durationConflict.observations[0]).toMatchObject({
      code: 'conflicting-durations',
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps identical resource names independent across environments', () => {
    const result = run(
      [expiry('staging', 'sessions', 60, 's'), expiry('prod', 'sessions', 60, 's')],
      [schedule('prod', 'sessions', 70, 's'), schedule('staging', 'sessions', 30, 's')],
      [duration('staging', 'sessions', 10, 's'), duration('prod', 'sessions', 5, 's')],
    );
    expect(
      result.observations.map(({ environment, resource, code }) => [environment, resource, code]),
    ).toEqual([
      ['prod', 'sessions', 'refresh-starts-after-expiry'],
      ['staging', 'sessions', 'positive-headroom'],
    ]);
  });

  it('handles completion sum overflow without losing precision', () => {
    const result = run(
      [expiry('prod', 'sessions', Number.MAX_SAFE_INTEGER, 'ms')],
      [schedule('prod', 'sessions', Number.MAX_SAFE_INTEGER, 'ms')],
      [duration('prod', 'sessions', 1, 'ms')],
    );
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'refresh-reaches-boundary',
        expiryMs: Number.MAX_SAFE_INTEGER,
        refreshAfterMs: Number.MAX_SAFE_INTEGER,
        maxRefreshDurationMs: 1,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.observations[0]?.completionMs).toBeUndefined();
    expect(result.observations[0]?.headroomMs).toBeUndefined();
  });

  it.each([
    [0, 's'],
    [-1, 's'],
    [-10, 'ms'],
    [1.5, 's'],
    [NaN, 's'],
    [Infinity, 's'],
    [-Infinity, 's'],
    [Number.MAX_SAFE_INTEGER + 1, 'ms'],
    [Number.MAX_SAFE_INTEGER, 's'],
    [Number.MAX_SAFE_INTEGER, 'm'],
    [Number.MAX_SAFE_INTEGER, 'h'],
    ['60', 's'],
    [60, 'd'],
    [60, ''],
  ] as [unknown, CacheRefreshTimeUnit | unknown][])(
    'rejects invalid or overflowing duration (%s, %s) without leaking raw input',
    (value, unit) => {
      const secretFile = 'secret-refresh-config.yaml';
      const cases = [
        () => run([expiry('prod', 'secret-resource', value, unit, secretFile)], [], []),
        () => run([], [schedule('prod', 'secret-resource', value, unit, secretFile)], []),
        () => run([], [], [duration('prod', 'secret-resource', value, unit, secretFile)]),
      ];

      for (const invoke of cases) {
        let error: unknown;
        try {
          invoke();
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('invalid normalized cache refresh window input');
        expect((error as Error).message).not.toContain(secretFile);
        expect((error as Error).message).not.toContain('secret-resource');
      }
    },
  );

  it('rejects oversized inputs, invalid identities, bad source coordinates, and unexpected keys', () => {
    expect(() =>
      run(
        Array.from({ length: 1001 }, () => expiry('prod', 'sessions', 60, 's')),
        [],
        [],
      ),
    ).toThrow('invalid normalized cache refresh window input');

    expect(() => run([expiry('bad env', 'sessions', 60, 's')], [], [])).toThrow(
      'invalid normalized cache refresh window input',
    );

    expect(() => run([expiry('prod', 'sessions', 60, 's', '   ', 0)], [], [])).toThrow(
      'invalid normalized cache refresh window input',
    );

    expect(() =>
      reviewCacheRefreshWindow({ expiries: [], schedules: [], durations: [], extra: true }),
    ).toThrow('invalid normalized cache refresh window input');

    expect(() =>
      run(
        [
          {
            environment: 'prod',
            resource: 'sessions',
            expiry: { state: 'disabled', value: 0 },
            source: { file: 'cache.yaml' },
          },
        ],
        [],
        [],
      ),
    ).toThrow('invalid normalized cache refresh window input');
  });
});
