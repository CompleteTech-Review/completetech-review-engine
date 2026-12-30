import { describe, expect, it } from 'vitest';
import { reviewCacheExpiry } from '../src/cache-expiry-coverage.js';

const setting = (
  environment: string,
  resource: string,
  seconds: unknown,
  file = 'cache.yaml',
  line = 8,
) => ({
  environment,
  resource,
  expiry: { state: 'finite' as const, seconds },
  source: { file, line },
});

const requirement = (
  environment: string,
  resource: string,
  seconds: unknown,
  file = 'policy.yaml',
  line = 3,
) => ({
  environment,
  resource,
  maxLifetime: { state: 'finite' as const, seconds },
  source: { file, line },
});

const run = (settings: unknown[], requirements: unknown[]) =>
  reviewCacheExpiry({ settings, requirements });

describe('offline cache expiry coverage review', () => {
  it('compares finite durations in seconds and reports equality and over-limit only', () => {
    const equal = run([setting('prod', 'sessions', 300)], [requirement('prod', 'sessions', 300)]);
    expect(equal.unit).toBe('seconds');
    expect(equal.observations).toEqual([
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

    const over = run([setting('prod', 'sessions', 301)], [requirement('prod', 'sessions', 300)]);
    expect(over.observations).toEqual([
      expect.objectContaining({
        code: 'over-limit',
        configuredSeconds: 301,
        requiredMaxSeconds: 300,
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const under = run([setting('prod', 'sessions', 299)], [requirement('prod', 'sessions', 300)]);
    expect(under.observations).toEqual([]);
  });

  it('distinguishes explicitly disabled expiry from unknown expiry', () => {
    const disabled = run(
      [
        {
          environment: 'prod',
          resource: 'sessions',
          expiry: { state: 'disabled' },
          source: { file: 'cache.yaml', line: 12 },
        },
      ],
      [requirement('prod', 'sessions', 300)],
    );
    expect(disabled.observations).toEqual([
      {
        code: 'expiry-disabled',
        environment: 'prod',
        resource: 'sessions',
        requiredMaxSeconds: 300,
        sources: [
          { role: 'setting', file: 'cache.yaml', line: 12 },
          { role: 'requirement', file: 'policy.yaml', line: 3 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const unknownSetting = run(
      [
        {
          environment: 'prod',
          resource: 'sessions',
          expiry: { state: 'unknown' },
          source: { file: 'cache.yaml', line: 12 },
        },
      ],
      [requirement('prod', 'sessions', 300)],
    );
    expect(unknownSetting.observations[0]?.code).toBe('expiry-not-comparable');

    const unknownRequirement = run(
      [setting('prod', 'sessions', 60)],
      [
        {
          environment: 'prod',
          resource: 'sessions',
          maxLifetime: { state: 'unknown' },
          source: { file: 'policy.yaml', line: 5 },
        },
      ],
    );
    expect(unknownRequirement.observations[0]?.code).toBe('expiry-not-comparable');
  });

  it('reports missing requirements and missing settings distinctly', () => {
    expect(run([setting('prod', 'sessions', 60)], []).observations[0]).toMatchObject({
      code: 'missing-requirement',
      environment: 'prod',
      resource: 'sessions',
      sources: [{ role: 'setting', file: 'cache.yaml', line: 8 }],
      evidenceLevel: 'model_inferred',
    });

    expect(run([], [requirement('prod', 'sessions', 60)]).observations[0]).toMatchObject({
      code: 'missing-setting',
      environment: 'prod',
      resource: 'sessions',
      sources: [{ role: 'requirement', file: 'policy.yaml', line: 3 }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports conflicting settings and conflicting requirements with deterministic sources', () => {
    const settingConflict = run(
      [
        setting('prod', 'sessions', 300, 'z.yaml', 9),
        {
          environment: 'prod',
          resource: 'sessions',
          expiry: { state: 'disabled' },
          source: { file: 'a.yaml', line: 2 },
        },
      ],
      [requirement('prod', 'sessions', 600)],
    );
    expect(settingConflict.observations).toHaveLength(1);
    expect(settingConflict.observations[0]).toMatchObject({
      code: 'conflicting-settings',
      evidenceLevel: 'model_inferred',
    });
    expect(settingConflict.observations[0]?.configuredSeconds).toBeUndefined();
    expect(settingConflict.observations[0]?.sources.map((s) => s.file)).toEqual([
      'a.yaml',
      'policy.yaml',
      'z.yaml',
    ]);

    const requirementConflict = run(
      [setting('prod', 'sessions', 300)],
      [
        requirement('prod', 'sessions', 300, 'z-policy.yaml', 4),
        requirement('prod', 'sessions', 600, 'a-policy.yaml', 1),
      ],
    );
    expect(requirementConflict.observations).toHaveLength(1);
    expect(requirementConflict.observations[0]).toMatchObject({
      code: 'conflicting-requirements',
      evidenceLevel: 'model_inferred',
    });
    expect(requirementConflict.observations[0]?.requiredMaxSeconds).toBeUndefined();
    expect(requirementConflict.observations[0]?.sources.map((s) => s.file)).toEqual([
      'a-policy.yaml',
      'cache.yaml',
      'z-policy.yaml',
    ]);
  });

  it('keeps the same cache resource name independent across environments', () => {
    const result = run(
      [setting('staging', 'sessions', 300), setting('prod', 'sessions', 900)],
      [requirement('prod', 'sessions', 600), requirement('staging', 'sessions', 300)],
    );
    expect(result.observations.map(({ environment, code }) => [environment, code])).toEqual([
      ['prod', 'over-limit'],
      ['staging', 'at-limit'],
    ]);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '300', null])(
    'rejects invalid duration %s without exposing raw configuration',
    (seconds) => {
      const secretFile = 'secret-cache-config.yaml';
      let settingError: unknown;
      try {
        run([setting('prod', 'secret-resource', seconds, secretFile)], []);
      } catch (err) {
        settingError = err;
      }
      expect(settingError).toBeInstanceOf(Error);
      expect((settingError as Error).message).toBe('invalid normalized cache expiry input');
      expect((settingError as Error).message).not.toContain(secretFile);
      expect((settingError as Error).message).not.toContain('secret-resource');

      let reqError: unknown;
      try {
        run([], [requirement('prod', 'secret-resource', seconds, secretFile)]);
      } catch (err) {
        reqError = err;
      }
      expect(reqError).toBeInstanceOf(Error);
      expect((reqError as Error).message).toBe('invalid normalized cache expiry input');
      expect((reqError as Error).message).not.toContain(secretFile);
      expect((reqError as Error).message).not.toContain('secret-resource');
    },
  );

  it('rejects oversized inputs, invalid coordinates, and unexpected keys', () => {
    expect(() =>
      run(
        Array.from({ length: 1001 }, () => setting('prod', 'sessions', 60)),
        [],
      ),
    ).toThrow('invalid normalized cache expiry input');

    expect(() =>
      run([{ ...setting('prod', 'sessions', 60), source: { file: '  ', line: 0 } }], []),
    ).toThrow('invalid normalized cache expiry input');

    expect(() => reviewCacheExpiry({ settings: [], requirements: [], extra: 'nope' })).toThrow(
      'invalid normalized cache expiry input',
    );

    expect(() =>
      run(
        [
          {
            environment: 'prod',
            resource: 'sessions',
            expiry: { state: 'disabled', seconds: 0 },
            source: { file: 'cache.yaml' },
          },
        ],
        [],
      ),
    ).toThrow('invalid normalized cache expiry input');
  });
});
