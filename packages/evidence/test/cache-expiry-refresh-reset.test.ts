import { describe, expect, it } from 'vitest';
import { reviewCacheExpiryRefreshReset } from '../src/cache-expiry-refresh-reset.js';

const setting = (
  expiry: unknown,
  file = 'cache.yaml',
  line = 8,
  environment = 'prod',
  resource = 'sessions',
) => ({ environment, resource, expiry, source: { file, line } });
const requirement = (
  seconds: unknown,
  file = 'policy.yaml',
  line = 3,
  environment = 'prod',
  resource = 'sessions',
) => ({
  environment,
  resource,
  maxLifetime: { state: 'finite' as const, seconds },
  source: { file, line },
});
const fixed = (seconds: unknown) => ({ mode: 'fixed', seconds });
const sliding = (
  seconds: unknown,
  absoluteCap: unknown = { state: 'absent' },
  refreshEnabled = true,
) => ({
  mode: 'sliding',
  seconds,
  absoluteCap,
  refreshEnabled,
});
const run = (settings: unknown[], requirements: unknown[]) =>
  reviewCacheExpiryRefreshReset({ settings, requirements });

describe('offline cache expiry refresh reset review', () => {
  it('compares fixed expiration at equal boundaries and attributes source lines', () => {
    expect(run([setting(fixed(300))], [requirement(300)]).observations).toEqual([
      {
        code: 'at-limit',
        environment: 'prod',
        resource: 'sessions',
        configuredSeconds: 300,
        requiredMaxSeconds: 300,
        sources: [
          { role: 'setting', file: 'cache.yaml', line: 8 },
          { role: 'requirement', file: 'policy.yaml', line: 3 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(run([setting(fixed(301))], [requirement(300)]).observations[0]).toMatchObject({
      code: 'over-limit',
      configuredSeconds: 301,
      requiredMaxSeconds: 300,
    });
  });

  it('does not treat a sliding timeout alone as a maximum age', () => {
    expect(run([setting(sliding(60))], [requirement(300)]).observations[0]).toMatchObject({
      code: 'sliding-without-cap',
      requiredMaxSeconds: 300,
      sources: [
        { role: 'setting', file: 'cache.yaml', line: 8 },
        { role: 'requirement', file: 'policy.yaml', line: 3 },
      ],
    });
  });

  it('uses an independent absolute cap and compares exact seconds', () => {
    const result = run(
      [setting(sliding(60, { state: 'finite', seconds: 300 }))],
      [requirement(300)],
    );
    expect(result.unit).toBe('seconds');
    expect(result.observations[0]).toMatchObject({ code: 'at-limit', configuredSeconds: 300 });
    expect(
      run([setting(sliding(60, { state: 'finite', seconds: 301 }))], [requirement(300)])
        .observations[0],
    ).toMatchObject({ code: 'over-limit', configuredSeconds: 301 });
  });

  it('treats explicitly disabled refresh as fixed expiration', () => {
    expect(
      run([setting(sliding(60, { state: 'absent' }, false))], [requirement(60)]).observations[0],
    ).toMatchObject({ code: 'at-limit', configuredSeconds: 60 });
    expect(
      run([setting(sliding(60, { state: 'unknown' }))], [requirement(300)]).observations[0],
    ).toMatchObject({ code: 'expiry-not-comparable' });
  });

  it('distinguishes missing, unknown, and contradictory observations', () => {
    expect(
      run([setting(sliding(60, { state: 'unknown' }))], [requirement(300)]).observations[0]?.code,
    ).toBe('expiry-not-comparable');
    expect(run([], [requirement(300)]).observations[0]?.code).toBe('missing-setting');
    expect(run([setting(fixed(60))], []).observations[0]?.code).toBe('missing-requirement');
    expect(
      run([setting(fixed(60)), setting(sliding(60))], [requirement(300)]).observations[0]?.code,
    ).toBe('conflicting-settings');
  });

  it('keeps resources separate by environment', () => {
    const result = run(
      [setting(fixed(300), 'a.yaml', 1, 'staging'), setting(fixed(900), 'b.yaml', 2)],
      [requirement(300, 'policy.yaml', 1, 'staging'), requirement(600)],
    );
    expect(result.observations.map(({ environment, code }) => [environment, code])).toEqual([
      ['prod', 'over-limit'],
      ['staging', 'at-limit'],
    ]);
  });

  it('rejects malformed bounded input with a generic error', () => {
    expect(() => run([setting(fixed(0))], [])).toThrow(
      'invalid normalized cache expiry refresh input',
    );
    expect(() =>
      reviewCacheExpiryRefreshReset({ settings: [], requirements: [], extra: true }),
    ).toThrow('invalid normalized cache expiry refresh input');
  });
});
