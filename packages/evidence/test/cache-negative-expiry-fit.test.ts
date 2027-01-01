import { describe, expect, it } from 'vitest';
import { reviewCacheNegativeExpiry } from '../src/cache-negative-expiry-fit.js';

const defaultPolicy = (
  environment: string,
  keySpace: string,
  missRetention: unknown,
  options: {
    hitTtl?: unknown;
    invalidation?: unknown;
    file?: string;
    line?: number;
  } = {},
) => ({
  environment,
  keySpace,
  scope: { kind: 'default' as const },
  ...(options.hitTtl === undefined ? {} : { hitTtl: options.hitTtl }),
  missRetention,
  invalidation: options.invalidation ?? { state: 'none' as const },
  source: {
    file: options.file ?? 'cache.yaml',
    ...(options.line === undefined ? {} : { line: options.line }),
  },
});

const overridePolicy = (
  environment: string,
  keySpace: string,
  key: string,
  missRetention: unknown,
  options: {
    hitTtl?: unknown;
    invalidation?: unknown;
    file?: string;
    line?: number;
  } = {},
) => ({
  environment,
  keySpace,
  scope: { kind: 'key' as const, key },
  ...(options.hitTtl === undefined ? {} : { hitTtl: options.hitTtl }),
  missRetention,
  invalidation: options.invalidation ?? { state: 'none' as const },
  source: {
    file: options.file ?? 'overrides.yaml',
    ...(options.line === undefined ? {} : { line: options.line }),
  },
});

const limit = (
  environment: string,
  keySpace: string,
  maxVisibilityDelay: unknown,
  options: {
    key?: string;
    file?: string;
    line?: number;
  } = {},
) => ({
  environment,
  keySpace,
  ...(options.key === undefined ? {} : { scope: { kind: 'key' as const, key: options.key } }),
  maxVisibilityDelay,
  source: {
    file: options.file ?? 'freshness.yaml',
    ...(options.line === undefined ? {} : { line: options.line }),
  },
});

const run = (policies: unknown[], visibilityLimits: unknown[]) =>
  reviewCacheNegativeExpiry({ policies, visibilityLimits });

describe('offline cache negative expiry fit review', () => {
  it('flags a short hit TTL when effective miss TTL exceeds the supplied limit', () => {
    const result = run(
      [
        defaultPolicy(
          'prod',
          'users',
          { state: 'finite', seconds: 300 },
          {
            hitTtl: { state: 'finite', seconds: 5 },
            invalidation: { state: 'none' },
            file: 'users-cache.yaml',
            line: 14,
          },
        ),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 60 }, { file: 'sla.yaml', line: 9 })],
    );

    expect(result.unit).toBe('seconds');
    expect(result.observations).toEqual([
      {
        code: 'miss-over-limit',
        environment: 'prod',
        keySpace: 'users',
        policyScope: 'default',
        effectiveMissState: 'finite',
        effectiveMissSeconds: 300,
        hitTtlSeconds: 5,
        maxVisibilityDelaySeconds: 60,
        invalidationState: 'none',
        sources: [
          { role: 'visibility-limit', file: 'sla.yaml', line: 9 },
          { role: 'default-policy', file: 'users-cache.yaml', line: 14 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports equality at the stated limit and stays quiet strictly below it', () => {
    const atLimit = run(
      [defaultPolicy('prod', 'users', { state: 'finite', seconds: 60 })],
      [limit('prod', 'users', { state: 'finite', seconds: 60 })],
    );
    expect(atLimit.observations).toEqual([
      {
        code: 'miss-at-limit',
        environment: 'prod',
        keySpace: 'users',
        policyScope: 'default',
        effectiveMissState: 'finite',
        effectiveMissSeconds: 60,
        maxVisibilityDelaySeconds: 60,
        invalidationState: 'none',
        sources: [
          { role: 'default-policy', file: 'cache.yaml' },
          { role: 'visibility-limit', file: 'freshness.yaml' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const underLimit = run(
      [defaultPolicy('prod', 'users', { state: 'finite', seconds: 59 })],
      [limit('prod', 'users', { state: 'finite', seconds: 60 })],
    );
    expect(underLimit.observations).toEqual([]);
  });

  it('evaluates per-key overrides independently from inherited defaults', () => {
    const tightening = run(
      [
        defaultPolicy('prod', 'users', { state: 'finite', seconds: 300 }, { line: 4 }),
        overridePolicy('prod', 'users', 'by-id', { state: 'finite', seconds: 30 }, { line: 12 }),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 60 }, { line: 2 })],
    );
    expect(tightening.observations).toEqual([
      {
        code: 'miss-over-limit',
        environment: 'prod',
        keySpace: 'users',
        policyScope: 'default',
        effectiveMissState: 'finite',
        effectiveMissSeconds: 300,
        maxVisibilityDelaySeconds: 60,
        invalidationState: 'none',
        sources: [
          { role: 'default-policy', file: 'cache.yaml', line: 4 },
          { role: 'visibility-limit', file: 'freshness.yaml', line: 2 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const loosening = run(
      [
        defaultPolicy('prod', 'users', { state: 'finite', seconds: 30 }, { line: 4 }),
        overridePolicy('prod', 'users', 'by-slug', { state: 'finite', seconds: 180 }, { line: 15 }),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 60 }, { line: 2 })],
    );
    expect(loosening.observations).toEqual([
      {
        code: 'miss-over-limit',
        environment: 'prod',
        keySpace: 'users',
        policyScope: 'override',
        key: 'by-slug',
        effectiveMissState: 'finite',
        effectiveMissSeconds: 180,
        maxVisibilityDelaySeconds: 60,
        invalidationState: 'none',
        sources: [
          { role: 'visibility-limit', file: 'freshness.yaml', line: 2 },
          { role: 'override-policy', file: 'overrides.yaml', line: 15 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes disabled negative caching from indefinite retention', () => {
    const disabled = run(
      [defaultPolicy('prod', 'users', { state: 'disabled' })],
      [limit('prod', 'users', { state: 'finite', seconds: 60 })],
    );
    expect(disabled.observations).toEqual([]);

    const indefinite = run(
      [defaultPolicy('prod', 'users', { state: 'indefinite' })],
      [limit('prod', 'users', { state: 'finite', seconds: 60 })],
    );
    expect(indefinite.observations).toEqual([
      {
        code: 'indefinite-retention',
        environment: 'prod',
        keySpace: 'users',
        policyScope: 'default',
        effectiveMissState: 'indefinite',
        maxVisibilityDelaySeconds: 60,
        invalidationState: 'none',
        sources: [
          { role: 'default-policy', file: 'cache.yaml' },
          { role: 'visibility-limit', file: 'freshness.yaml' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accounts for explicit bypass and guaranteed invalidation on creation', () => {
    const bypass = run(
      [
        defaultPolicy(
          'prod',
          'users',
          { state: 'indefinite' },
          { invalidation: { state: 'bypass' } },
        ),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 30 })],
    );
    expect(bypass.observations).toEqual([]);

    const invalidated = run(
      [
        defaultPolicy(
          'prod',
          'users',
          { state: 'finite', seconds: 600 },
          { invalidation: { state: 'guaranteed-invalidation' } },
        ),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 30 })],
    );
    expect(invalidated.observations).toEqual([]);
  });

  it('reports unknown invalidation guarantees when miss retention exceeds the limit or is indefinite', () => {
    const finiteUnknown = run(
      [
        defaultPolicy(
          'prod',
          'users',
          { state: 'finite', seconds: 120 },
          { invalidation: { state: 'unknown' } },
        ),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 60 })],
    );
    expect(finiteUnknown.observations).toEqual([
      {
        code: 'invalidation-unknown',
        environment: 'prod',
        keySpace: 'users',
        policyScope: 'default',
        effectiveMissState: 'finite',
        effectiveMissSeconds: 120,
        maxVisibilityDelaySeconds: 60,
        invalidationState: 'unknown',
        sources: [
          { role: 'default-policy', file: 'cache.yaml' },
          { role: 'visibility-limit', file: 'freshness.yaml' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const indefiniteUnknown = run(
      [
        defaultPolicy(
          'prod',
          'users',
          { state: 'indefinite' },
          { invalidation: { state: 'unknown' } },
        ),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 60 })],
    );
    expect(indefiniteUnknown.observations[0]).toMatchObject({
      code: 'invalidation-unknown',
      effectiveMissState: 'indefinite',
      maxVisibilityDelaySeconds: 60,
      invalidationState: 'unknown',
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps two key spaces completely independent', () => {
    const result = run(
      [
        defaultPolicy('prod', 'users', { state: 'finite', seconds: 300 }, { file: 'users.yaml' }),
        defaultPolicy(
          'prod',
          'billing',
          { state: 'finite', seconds: 20 },
          { file: 'billing.yaml' },
        ),
        overridePolicy(
          'prod',
          'billing',
          'invoices',
          { state: 'indefinite' },
          { file: 'billing-overrides.yaml' },
        ),
      ],
      [
        limit('prod', 'billing', { state: 'finite', seconds: 60 }, { file: 'billing-sla.yaml' }),
        limit('prod', 'users', { state: 'finite', seconds: 60 }, { file: 'users-sla.yaml' }),
      ],
    );

    expect(
      result.observations.map(({ keySpace, policyScope, key, code }) => [
        keySpace,
        policyScope,
        key ?? null,
        code,
      ]),
    ).toEqual([
      ['billing', 'override', 'invoices', 'indefinite-retention'],
      ['users', 'default', null, 'miss-over-limit'],
    ]);
  });

  it('reports missing policies, missing limits, unknown retention/limits, and conflicts deterministically', () => {
    expect(
      run([], [limit('prod', 'users', { state: 'finite', seconds: 60 })]).observations[0],
    ).toMatchObject({
      code: 'missing-policy',
      environment: 'prod',
      keySpace: 'users',
      policyScope: 'default',
      evidenceLevel: 'model_inferred',
    });

    expect(
      run([defaultPolicy('prod', 'users', { state: 'finite', seconds: 60 })], []).observations[0],
    ).toMatchObject({
      code: 'missing-limit',
      environment: 'prod',
      keySpace: 'users',
      policyScope: 'default',
      evidenceLevel: 'model_inferred',
    });

    expect(
      run(
        [defaultPolicy('prod', 'users', { state: 'unknown' })],
        [limit('prod', 'users', { state: 'finite', seconds: 60 })],
      ).observations[0]?.code,
    ).toBe('not-comparable');

    expect(
      run(
        [defaultPolicy('prod', 'users', { state: 'finite', seconds: 60 })],
        [limit('prod', 'users', { state: 'unknown' })],
      ).observations[0]?.code,
    ).toBe('not-comparable');

    const policyConflict = run(
      [
        defaultPolicy('prod', 'users', { state: 'finite', seconds: 60 }, { file: 'b.yaml' }),
        defaultPolicy('prod', 'users', { state: 'disabled' }, { file: 'a.yaml' }),
      ],
      [limit('prod', 'users', { state: 'finite', seconds: 60 }, { file: 'c.yaml' })],
    );
    expect(policyConflict.observations).toHaveLength(1);
    expect(policyConflict.observations[0]).toMatchObject({
      code: 'conflicting-policies',
      evidenceLevel: 'model_inferred',
    });
    expect(policyConflict.observations[0]?.effectiveMissSeconds).toBeUndefined();
    expect(policyConflict.observations[0]?.sources.map((s) => s.file)).toEqual([
      'a.yaml',
      'b.yaml',
      'c.yaml',
    ]);

    const limitConflict = run(
      [defaultPolicy('prod', 'users', { state: 'finite', seconds: 60 }, { file: 'a.yaml' })],
      [
        limit('prod', 'users', { state: 'finite', seconds: 30 }, { file: 'z.yaml' }),
        limit('prod', 'users', { state: 'finite', seconds: 90 }, { file: 'b.yaml' }),
      ],
    );
    expect(limitConflict.observations).toHaveLength(1);
    expect(limitConflict.observations[0]).toMatchObject({
      code: 'conflicting-limits',
      evidenceLevel: 'model_inferred',
    });
    expect(limitConflict.observations[0]?.maxVisibilityDelaySeconds).toBeUndefined();
    expect(limitConflict.observations[0]?.sources.map((s) => s.file)).toEqual([
      'a.yaml',
      'b.yaml',
      'z.yaml',
    ]);
  });

  it('produces identical output regardless of input ordering', () => {
    const p1 = defaultPolicy('staging', 'orders', { state: 'finite', seconds: 120 }, { line: 10 });
    const p2 = defaultPolicy('prod', 'users', { state: 'finite', seconds: 300 }, { line: 4 });
    const l1 = limit('prod', 'users', { state: 'finite', seconds: 60 }, { line: 2 });
    const l2 = limit('staging', 'orders', { state: 'finite', seconds: 60 }, { line: 3 });

    expect(run([p1, p2], [l1, l2])).toEqual(run([p2, p1], [l2, l1]));
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '60', null])(
    'rejects invalid duration %s without echoing raw configuration',
    (seconds) => {
      const secretFile = 'secret-negative-cache.yaml';
      let policyError: unknown;
      try {
        run(
          [
            defaultPolicy(
              'prod',
              'secret-space',
              { state: 'finite', seconds },
              { file: secretFile },
            ),
          ],
          [],
        );
      } catch (err) {
        policyError = err;
      }
      expect(policyError).toBeInstanceOf(Error);
      expect((policyError as Error).message).toBe('invalid normalized cache negative expiry input');
      expect((policyError as Error).message).not.toContain(secretFile);
      expect((policyError as Error).message).not.toContain('secret-space');

      let limitError: unknown;
      try {
        run(
          [],
          [limit('prod', 'secret-space', { state: 'finite', seconds }, { file: secretFile })],
        );
      } catch (err) {
        limitError = err;
      }
      expect(limitError).toBeInstanceOf(Error);
      expect((limitError as Error).message).toBe('invalid normalized cache negative expiry input');
      expect((limitError as Error).message).not.toContain(secretFile);
      expect((limitError as Error).message).not.toContain('secret-space');
    },
  );

  it('rejects malformed, incomplete, oversized, and unexpected inputs', () => {
    const err = 'invalid normalized cache negative expiry input';

    expect(() => reviewCacheNegativeExpiry(null)).toThrow(err);
    expect(() => reviewCacheNegativeExpiry({ policies: [] })).toThrow(err);
    expect(() =>
      reviewCacheNegativeExpiry({ policies: [], visibilityLimits: [], extra: true }),
    ).toThrow(err);

    // Extra keys on tagged unions
    expect(() =>
      run([defaultPolicy('prod', 'users', { state: 'disabled', seconds: 0 })], []),
    ).toThrow(err);
    expect(() =>
      run([defaultPolicy('prod', 'users', { state: 'indefinite', seconds: 60 })], []),
    ).toThrow(err);
    expect(() =>
      run(
        [
          defaultPolicy(
            'prod',
            'users',
            { state: 'finite', seconds: 60 },
            { invalidation: { state: 'bypass', extra: 1 } },
          ),
        ],
        [],
      ),
    ).toThrow(err);

    // Invalid state tag / missing invalidation / missing key on override
    expect(() => run([defaultPolicy('prod', 'users', { state: 'never' })], [])).toThrow(err);
    expect(() =>
      run(
        [
          {
            environment: 'prod',
            keySpace: 'users',
            scope: { kind: 'default' },
            missRetention: { state: 'finite', seconds: 60 },
            source: { file: 'cache.yaml' },
          },
        ],
        [],
      ),
    ).toThrow(err);
    expect(() =>
      run(
        [
          {
            environment: 'prod',
            keySpace: 'users',
            scope: { kind: 'key' },
            missRetention: { state: 'finite', seconds: 60 },
            invalidation: { state: 'none' },
            source: { file: 'cache.yaml' },
          },
        ],
        [],
      ),
    ).toThrow(err);

    // Invalid source coordinates
    expect(() =>
      run(
        [defaultPolicy('prod', 'users', { state: 'finite', seconds: 60 }, { file: '  ', line: 0 })],
        [],
      ),
    ).toThrow(err);

    // Oversized input arrays
    expect(() =>
      run(
        Array.from({ length: 1001 }, () =>
          defaultPolicy('prod', 'users', { state: 'finite', seconds: 60 }),
        ),
        [],
      ),
    ).toThrow(err);

    // Oversized unique targets / output bound
    expect(() =>
      run(
        Array.from({ length: 600 }, (_, i) =>
          defaultPolicy('prod', `space-${i}`, { state: 'finite', seconds: 60 }),
        ),
        Array.from({ length: 600 }, (_, i) =>
          limit('prod', `other-${i}`, { state: 'finite', seconds: 60 }),
        ),
      ),
    ).toThrow(err);
  });
});
