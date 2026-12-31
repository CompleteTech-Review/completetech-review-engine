import { describe, expect, it } from 'vitest';
import { reviewCacheStaleServingWindow } from '../src/cache-stale-serving-window.js';

const setting = (
  environment: string,
  resource: string,
  freshness: unknown,
  staleWhileRevalidate?: unknown,
  staleIfError?: unknown,
  file = 'cache.yaml',
) => ({
  environment,
  resource,
  freshness,
  ...(staleWhileRevalidate === undefined ? {} : { staleWhileRevalidate }),
  ...(staleIfError === undefined ? {} : { staleIfError }),
  source: { file, line: 8 },
});
const req = (environment: string, resource: string, seconds: unknown, file = 'policy.yaml') => ({
  environment,
  resource,
  maxAge: { state: 'finite', seconds },
  source: { file, line: 3 },
});
const finite = (seconds: number) => ({ state: 'finite', seconds });
const run = (settings: unknown[], requirements: unknown[]) =>
  reviewCacheStaleServingWindow({ settings, requirements });

describe('offline cache stale-serving window review', () => {
  it('measures each stale mode from freshness expiry and evaluates alternative modes independently', () => {
    const result = run(
      [setting('prod', 'sessions', finite(70), finite(40), finite(45))],
      [req('prod', 'sessions', 100)],
    );
    expect(
      result.observations.map(({ mode, code, totalMaxAgeSeconds }) => [
        mode,
        code,
        totalMaxAgeSeconds,
      ]),
    ).toEqual([
      ['freshness', 'within-limit', 70],
      ['stale-while-revalidate', 'over-limit', 110],
      ['stale-if-error', 'over-limit', 115],
    ]);
    expect(result.observations[1]?.sources).toEqual([
      { role: 'setting', file: 'cache.yaml', line: 8 },
      { role: 'requirement', file: 'policy.yaml', line: 3 },
    ]);
    expect(
      result.observations.every((observation) => observation.evidenceLevel === 'model_inferred'),
    ).toBe(true);
  });

  it('handles equality and separately catches an excessive individual window', () => {
    const result = run(
      [setting('prod', 'sessions', finite(60), finite(40), finite(41))],
      [req('prod', 'sessions', 100)],
    );
    expect(result.observations.map(({ mode, code }) => [mode, code])).toEqual([
      ['freshness', 'within-limit'],
      ['stale-while-revalidate', 'at-limit'],
      ['stale-if-error', 'over-limit'],
    ]);
  });

  it('keeps disabled, unknown, and absent stale settings distinct', () => {
    const result = run(
      [
        setting('prod', 'a', finite(20), { state: 'disabled' }),
        setting('prod', 'b', finite(20), { state: 'unknown' }),
        setting('prod', 'c', finite(20)),
      ],
      [req('prod', 'a', 30), req('prod', 'b', 30), req('prod', 'c', 30)],
    );
    expect(result.observations.map(({ resource, mode, code }) => [resource, mode, code])).toEqual([
      ['a', 'freshness', 'within-limit'],
      ['a', 'stale-while-revalidate', 'window-disabled'],
      ['b', 'freshness', 'within-limit'],
      ['b', 'stale-while-revalidate', 'window-unknown'],
      ['c', 'freshness', 'within-limit'],
    ]);
  });

  it('reports conflicts, missing requirements, and isolates equal resource names by environment', () => {
    const result = run(
      [
        setting('prod', 'conflict', finite(10), finite(10)),
        setting('prod', 'conflict', finite(10), finite(11)),
        setting('prod', 'orphan', finite(20)),
        setting('prod', 'shared', finite(20), finite(10)),
        setting('stage', 'shared', finite(80), finite(10)),
      ],
      [req('prod', 'conflict', 50), req('prod', 'shared', 30), req('stage', 'shared', 100)],
    );
    expect(
      result.observations
        .filter((item) => item.resource === 'conflict')
        .map(({ mode, code }) => [mode, code]),
    ).toEqual([
      ['freshness', 'within-limit'],
      ['stale-while-revalidate', 'conflicting-settings'],
    ]);
    expect(result.observations.find((item) => item.resource === 'orphan')).toMatchObject({
      mode: 'freshness',
      code: 'missing-requirement',
    });
    expect(
      result.observations
        .filter((item) => item.resource === 'shared' && item.mode === 'freshness')
        .map(({ environment, code }) => [environment, code]),
    ).toEqual([
      ['prod', 'within-limit'],
      ['stage', 'within-limit'],
    ]);
  });

  it('reports missing requirements and rejects unsafe input and arithmetic overflow', () => {
    expect(run([], [req('prod', 'x', 3)]).observations).toMatchObject([
      { mode: 'freshness', code: 'missing-setting' },
    ]);
    const overflow = run(
      [setting('prod', 'x', finite(Number.MAX_SAFE_INTEGER), finite(2))],
      [req('prod', 'x', Number.MAX_SAFE_INTEGER)],
    );
    expect(overflow.observations.find(({ mode }) => mode === 'stale-while-revalidate')?.code).toBe(
      'duration-overflow',
    );
    expect(() => run([setting('prod', 'x', finite(1), finite(0))], [])).toThrow(
      'invalid normalized cache stale-serving input',
    );
  });
});
