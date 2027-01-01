import { describe, expect, it } from 'vitest';
import { reviewCacheRefreshExpiryOverlap } from '../src/cache-refresh-expiry-overlap.js';

interface ScheduleOverrides {
  environment?: string;
  cache?: string;
  key?: string;
  initialExpiry?: unknown;
  offsetSeconds?: unknown;
  intervalSeconds?: unknown;
  completionDelaySeconds?: unknown;
  ttl?: unknown;
  file?: string;
  line?: number;
}

const schedule = (overrides: ScheduleOverrides = {}) => ({
  environment: 'environment' in overrides ? overrides.environment : 'prod',
  cache: 'cache' in overrides ? overrides.cache : 'sessions',
  key: 'key' in overrides ? overrides.key : 'user:profile',
  initialExpiry:
    'initialExpiry' in overrides ? overrides.initialExpiry : { state: 'finite', seconds: 100 },
  refresh: {
    offsetSeconds: 'offsetSeconds' in overrides ? overrides.offsetSeconds : 60,
    intervalSeconds: 'intervalSeconds' in overrides ? overrides.intervalSeconds : 120,
    completionDelaySeconds:
      'completionDelaySeconds' in overrides ? overrides.completionDelaySeconds : 40,
    ttl: 'ttl' in overrides ? overrides.ttl : { state: 'finite', seconds: 120 },
  },
  source: {
    file: 'file' in overrides ? overrides.file : 'cache-refresh.yaml',
    line: 'line' in overrides ? overrides.line : 10,
  },
});

const run = (horizonSeconds: unknown, schedules: unknown[]) =>
  reviewCacheRefreshExpiryOverlap({ horizonSeconds, schedules });

describe('offline cache refresh expiry overlap review', () => {
  it('accepts exact expiry handoff for both initial fill and recurring refreshes', () => {
    const result = run(1000, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 60,
        completionDelaySeconds: 40,
        intervalSeconds: 120,
        ttl: { state: 'finite', seconds: 120 },
      }),
    ]);

    expect(result).toEqual({
      unit: 'seconds',
      horizonSeconds: 1000,
      observations: [],
    });
  });

  it('reports no gap when initial expiry already covers the full horizon', () => {
    const result = run(100, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 500,
        completionDelaySeconds: 10,
        intervalSeconds: 60,
        ttl: { state: 'finite', seconds: 10 },
      }),
    ]);

    expect(result.observations).toEqual([]);
  });

  it('reports a cold-start gap for a late first fill and clamps it to the horizon', () => {
    const full = run(300, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 80,
        completionDelaySeconds: 40,
        intervalSeconds: 120,
        ttl: { state: 'finite', seconds: 60 },
      }),
    ]);
    expect(full.observations).toEqual([
      {
        code: 'cold-start-gap',
        environment: 'prod',
        cache: 'sessions',
        key: 'user:profile',
        gap: { startSeconds: 100, endSeconds: 120 },
        sources: [{ file: 'cache-refresh.yaml', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const clamped = run(110, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 80,
        completionDelaySeconds: 40,
      }),
    ]);
    expect(clamped.observations[0]).toMatchObject({
      code: 'cold-start-gap',
      gap: { startSeconds: 100, endSeconds: 110 },
      evidenceLevel: 'model_inferred',
    });

    const coldCache = run(60, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 0 },
        offsetSeconds: 0,
        completionDelaySeconds: 15,
      }),
    ]);
    expect(coldCache.observations[0]).toMatchObject({
      code: 'cold-start-gap',
      gap: { startSeconds: 0, endSeconds: 15 },
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports a recurring gap when interval exceeds TTL and separates it from cold-start gaps', () => {
    const result = run(500, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 60,
        completionDelaySeconds: 20,
        intervalSeconds: 120,
        ttl: { state: 'finite', seconds: 90 },
      }),
    ]);
    expect(result.observations).toEqual([
      {
        code: 'recurring-gap',
        environment: 'prod',
        cache: 'sessions',
        key: 'user:profile',
        gap: { startSeconds: 170, endSeconds: 200 },
        sources: [{ file: 'cache-refresh.yaml', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const clamped = run(180, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 60,
        completionDelaySeconds: 20,
        intervalSeconds: 120,
        ttl: { state: 'finite', seconds: 90 },
      }),
    ]);
    expect(clamped.observations[0]).toMatchObject({
      code: 'recurring-gap',
      gap: { startSeconds: 170, endSeconds: 180 },
    });

    const endsAtBoundary = run(170, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 60,
        completionDelaySeconds: 20,
        intervalSeconds: 120,
        ttl: { state: 'finite', seconds: 90 },
      }),
    ]);
    expect(endsAtBoundary.observations).toEqual([]);
  });

  it('models TTL reset on success even when first refresh TTL expires before initial expiry', () => {
    const result = run(300, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 200 },
        offsetSeconds: 10,
        completionDelaySeconds: 10,
        intervalSeconds: 100,
        ttl: { state: 'finite', seconds: 50 },
      }),
    ]);

    expect(result.observations).toEqual([
      {
        code: 'recurring-gap',
        environment: 'prod',
        cache: 'sessions',
        key: 'user:profile',
        gap: { startSeconds: 70, endSeconds: 120 },
        sources: [{ file: 'cache-refresh.yaml', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('evaluates different offsets in the same cache independently in deterministic order', () => {
    const result = run(400, [
      schedule({
        cache: 'shared-cache',
        key: 'key:z',
        initialExpiry: { state: 'finite', seconds: 50 },
        offsetSeconds: 70,
        completionDelaySeconds: 10,
        intervalSeconds: 60,
        ttl: { state: 'finite', seconds: 60 },
        file: 'z.yaml',
      }),
      schedule({
        cache: 'shared-cache',
        key: 'key:a',
        initialExpiry: { state: 'finite', seconds: 50 },
        offsetSeconds: 10,
        completionDelaySeconds: 10,
        intervalSeconds: 60,
        ttl: { state: 'finite', seconds: 60 },
        file: 'a.yaml',
      }),
      schedule({
        cache: 'shared-cache',
        key: 'key:m',
        initialExpiry: { state: 'finite', seconds: 50 },
        offsetSeconds: 20,
        completionDelaySeconds: 10,
        intervalSeconds: 60,
        ttl: { state: 'finite', seconds: 40 },
        file: 'm.yaml',
      }),
    ]);

    expect(result.observations.map((item) => [item.cache, item.key, item.code, item.gap])).toEqual([
      ['shared-cache', 'key:m', 'recurring-gap', { startSeconds: 70, endSeconds: 90 }],
      ['shared-cache', 'key:z', 'cold-start-gap', { startSeconds: 50, endSeconds: 80 }],
    ]);
  });

  it('reports absent TTL on initial expiry or refresh without assuming defaults', () => {
    const absentInitial = run(300, [
      schedule({
        key: 'absent-initial',
        initialExpiry: { state: 'absent' },
        ttl: { state: 'finite', seconds: 120 },
      }),
    ]);
    expect(absentInitial.observations).toEqual([
      {
        code: 'absent-ttl',
        environment: 'prod',
        cache: 'sessions',
        key: 'absent-initial',
        sources: [{ file: 'cache-refresh.yaml', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const absentRefresh = run(300, [
      schedule({
        key: 'absent-refresh',
        initialExpiry: { state: 'finite', seconds: 100 },
        ttl: { state: 'absent' },
      }),
    ]);
    expect(absentRefresh.observations).toEqual([
      {
        code: 'absent-ttl',
        environment: 'prod',
        cache: 'sessions',
        key: 'absent-refresh',
        sources: [{ file: 'cache-refresh.yaml', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('flags unsupported overlapping refreshes while allowing completion equal to interval', () => {
    const overlapping = run(300, [
      schedule({
        intervalSeconds: 60,
        completionDelaySeconds: 61,
      }),
    ]);
    expect(overlapping.observations).toEqual([
      {
        code: 'overlapping-refresh-unsupported',
        environment: 'prod',
        cache: 'sessions',
        key: 'user:profile',
        sources: [{ file: 'cache-refresh.yaml', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const boundary = run(300, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 60 },
        offsetSeconds: 0,
        intervalSeconds: 60,
        completionDelaySeconds: 60,
        ttl: { state: 'finite', seconds: 60 },
      }),
    ]);
    expect(boundary.observations).toEqual([]);
  });

  it('handles maximum safe integer horizons directly without iterating', () => {
    const maxHorizon = Number.MAX_SAFE_INTEGER;
    const result = run(maxHorizon, [
      schedule({
        initialExpiry: { state: 'finite', seconds: maxHorizon - 10 },
        offsetSeconds: maxHorizon - 5,
        completionDelaySeconds: 100,
        intervalSeconds: 200,
        ttl: { state: 'finite', seconds: 200 },
      }),
    ]);

    expect(result.observations).toEqual([
      {
        code: 'cold-start-gap',
        environment: 'prod',
        cache: 'sessions',
        key: 'user:profile',
        gap: { startSeconds: maxHorizon - 10, endSeconds: maxHorizon },
        sources: [{ file: 'cache-refresh.yaml', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const hugeInterval = run(maxHorizon, [
      schedule({
        initialExpiry: { state: 'finite', seconds: maxHorizon },
        offsetSeconds: maxHorizon,
        completionDelaySeconds: maxHorizon,
        intervalSeconds: maxHorizon,
        ttl: { state: 'finite', seconds: maxHorizon },
      }),
    ]);
    expect(hugeInterval.observations).toEqual([]);
  });

  it('reports conflicting schedules for the same environment, cache, and key', () => {
    const result = run(300, [
      schedule({ offsetSeconds: 10, file: 'z.yaml', line: 20 }),
      schedule({ offsetSeconds: 20, file: 'a.yaml', line: 5 }),
    ]);

    expect(result.observations).toEqual([
      {
        code: 'conflicting-schedules',
        environment: 'prod',
        cache: 'sessions',
        key: 'user:profile',
        sources: [
          { file: 'a.yaml', line: 5 },
          { file: 'z.yaml', line: 20 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('deduplicates identical schedules for the same key and preserves sorted sources', () => {
    const result = run(300, [
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 80,
        completionDelaySeconds: 40,
        file: 'z.yaml',
        line: 9,
      }),
      schedule({
        initialExpiry: { state: 'finite', seconds: 100 },
        offsetSeconds: 80,
        completionDelaySeconds: 40,
        file: 'a.yaml',
        line: 2,
      }),
    ]);

    expect(result.observations).toEqual([
      {
        code: 'cold-start-gap',
        environment: 'prod',
        cache: 'sessions',
        key: 'user:profile',
        gap: { startSeconds: 100, endSeconds: 120 },
        sources: [
          { file: 'a.yaml', line: 2 },
          { file: 'z.yaml', line: 9 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '60', null])(
    'rejects invalid horizon or positive duration %s without echoing raw values',
    (invalid) => {
      const secretFile = 'secret-refresh.yaml';
      const secretKey = 'secret-key-name';

      const assertSafeError = (fn: () => unknown) => {
        let error: unknown;
        try {
          fn();
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('invalid normalized cache refresh schedule input');
        expect((error as Error).message).not.toContain(secretFile);
        expect((error as Error).message).not.toContain(secretKey);
      };

      assertSafeError(() => run(invalid, []));
      assertSafeError(() =>
        run(300, [schedule({ key: secretKey, intervalSeconds: invalid, file: secretFile })]),
      );
      assertSafeError(() =>
        run(300, [
          schedule({
            key: secretKey,
            ttl: { state: 'finite', seconds: invalid },
            file: secretFile,
          }),
        ]),
      );
    },
  );

  it('rejects negative or non-integer non-negative durations, oversized arrays, and unexpected keys', () => {
    expect(() => run(300, [schedule({ initialExpiry: { state: 'finite', seconds: -1 } })])).toThrow(
      'invalid normalized cache refresh schedule input',
    );
    expect(() => run(300, [schedule({ offsetSeconds: -1 })])).toThrow(
      'invalid normalized cache refresh schedule input',
    );
    expect(() => run(300, [schedule({ completionDelaySeconds: 1.5 })])).toThrow(
      'invalid normalized cache refresh schedule input',
    );
    expect(() =>
      run(
        300,
        Array.from({ length: 1001 }, () => schedule()),
      ),
    ).toThrow('invalid normalized cache refresh schedule input');
    expect(() =>
      reviewCacheRefreshExpiryOverlap({ horizonSeconds: 300, schedules: [], extra: true }),
    ).toThrow('invalid normalized cache refresh schedule input');
    expect(() => run(300, [schedule({ initialExpiry: { state: 'absent', seconds: 0 } })])).toThrow(
      'invalid normalized cache refresh schedule input',
    );
    expect(() => run(300, [schedule({ cache: 'invalid cache name' })])).toThrow(
      'invalid normalized cache refresh schedule input',
    );
    expect(() => run(300, [{ ...schedule(), source: { file: '  ', line: 0 } }])).toThrow(
      'invalid normalized cache refresh schedule input',
    );
  });
});
