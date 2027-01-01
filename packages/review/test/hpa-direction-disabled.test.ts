import { describe, expect, it } from 'vitest';
import { compareHpaDirectionDisabled } from '../src/hpa-direction-disabled.js';

const headSha = 'b'.repeat(40);

interface HpaOptions {
  namespace?: unknown;
  name?: unknown;
  target?: { apiVersion?: unknown; kind?: unknown; name?: unknown } | unknown;
  behavior?: unknown;
  spec?: unknown;
  apiVersion?: string;
  kind?: string;
}

const makeHpa = (options: HpaOptions = {}) => {
  const metadata: Record<string, unknown> = {};
  if ('namespace' in options) {
    if (options.namespace !== undefined) metadata.namespace = options.namespace;
  } else {
    metadata.namespace = 'payments';
  }
  if ('name' in options) {
    if (options.name !== undefined) metadata.name = options.name;
  } else {
    metadata.name = 'checkout-hpa';
  }

  const spec =
    'spec' in options
      ? options.spec
      : {
          scaleTargetRef:
            'target' in options
              ? options.target
              : {
                  apiVersion: 'apps/v1',
                  kind: 'Deployment',
                  name: 'checkout-api',
                },
          ...(options.behavior === undefined ? {} : { behavior: options.behavior }),
        };

  return {
    apiVersion: options.apiVersion ?? 'autoscaling/v2',
    kind: options.kind ?? 'HorizontalPodAutoscaler',
    metadata,
    spec,
  };
};

describe('offline HPA direction-disabled comparison', () => {
  it('detects scaleUp and scaleDown independently when explicitly enabled becomes Disabled', () => {
    const result = compareHpaDirectionDisabled({
      headSha,
      before: [
        {
          file: 'deploy/base/hpa.yaml',
          line: 10,
          manifest: makeHpa({
            behavior: {
              scaleUp: { selectPolicy: 'Max' },
              scaleDown: { selectPolicy: 'Min' },
            },
          }),
        },
      ],
      after: [
        {
          file: 'deploy/prod/hpa.yaml',
          line: 24,
          manifest: makeHpa({
            behavior: {
              scaleUp: { selectPolicy: 'Disabled' },
              scaleDown: { selectPolicy: 'Disabled' },
            },
          }),
        },
      ],
    });

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.headSha).toBe(headSha);
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]).toMatchObject({
      code: 'direction-disabled',
      headSha,
      evidenceLevel: 'model_inferred',
      hpa: { namespace: 'payments', name: 'checkout-hpa' },
      target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'checkout-api' },
      direction: 'scaleDown',
      beforeSelectPolicy: 'Min',
      afterSelectPolicy: 'Disabled',
      beforeLocation: { file: 'deploy/base/hpa.yaml', line: 10 },
      afterLocation: { file: 'deploy/prod/hpa.yaml', line: 24 },
    });
    expect(result.observations[1]).toMatchObject({
      code: 'direction-disabled',
      headSha,
      evidenceLevel: 'model_inferred',
      hpa: { namespace: 'payments', name: 'checkout-hpa' },
      target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'checkout-api' },
      direction: 'scaleUp',
      beforeSelectPolicy: 'Max',
      afterSelectPolicy: 'Disabled',
      beforeLocation: { file: 'deploy/base/hpa.yaml', line: 10 },
      afterLocation: { file: 'deploy/prod/hpa.yaml', line: 24 },
    });
  });

  it('reports only the direction that became Disabled while leaving the other quiet', () => {
    const scaleDownOnly = compareHpaDirectionDisabled({
      headSha,
      before: [
        {
          file: 'hpa.yaml',
          manifest: makeHpa({
            behavior: {
              scaleUp: { selectPolicy: 'Max' },
              scaleDown: { selectPolicy: 'Min' },
            },
          }),
        },
      ],
      after: [
        {
          file: 'hpa.yaml',
          line: 14,
          manifest: makeHpa({
            behavior: {
              scaleUp: { selectPolicy: 'Min' },
              scaleDown: { selectPolicy: 'Disabled' },
            },
          }),
        },
      ],
    });

    expect(scaleDownOnly.observations).toHaveLength(1);
    expect(scaleDownOnly.observations[0]).toMatchObject({
      code: 'direction-disabled',
      direction: 'scaleDown',
      beforeSelectPolicy: 'Min',
      afterSelectPolicy: 'Disabled',
      beforeLocation: { file: 'hpa.yaml' },
      afterLocation: { file: 'hpa.yaml', line: 14 },
    });
    expect('line' in (scaleDownOnly.observations[0]?.beforeLocation ?? {})).toBe(false);
  });

  it('does not report unchanged Disabled or re-enablement', () => {
    const result = compareHpaDirectionDisabled({
      headSha,
      before: [
        {
          file: 'before/hpa.yaml',
          manifest: makeHpa({
            name: 'stays-disabled',
            behavior: {
              scaleUp: { selectPolicy: 'Disabled' },
              scaleDown: { selectPolicy: 'Disabled' },
            },
          }),
        },
        {
          file: 'before/reenabled.yaml',
          manifest: makeHpa({
            name: 'reenabled-hpa',
            behavior: {
              scaleUp: { selectPolicy: 'Disabled' },
              scaleDown: { selectPolicy: 'Disabled' },
            },
          }),
        },
      ],
      after: [
        {
          file: 'after/hpa.yaml',
          manifest: makeHpa({
            name: 'stays-disabled',
            behavior: {
              scaleUp: { selectPolicy: 'Disabled' },
              scaleDown: { selectPolicy: 'Disabled' },
            },
          }),
        },
        {
          file: 'after/reenabled.yaml',
          manifest: makeHpa({
            name: 'reenabled-hpa',
            behavior: {
              scaleUp: { selectPolicy: 'Max' },
              scaleDown: { selectPolicy: 'Min' },
            },
          }),
        },
      ],
    });

    expect(result.observations).toEqual([]);
  });

  it('distinguishes a target change from a confirmed direction-disabled change', () => {
    const result = compareHpaDirectionDisabled({
      headSha,
      before: [
        {
          file: 'before/hpa.yaml',
          line: 5,
          manifest: makeHpa({
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v1' },
            behavior: { scaleUp: { selectPolicy: 'Max' } },
          }),
        },
      ],
      after: [
        {
          file: 'after/hpa.yaml',
          line: 9,
          manifest: makeHpa({
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v2' },
            behavior: { scaleUp: { selectPolicy: 'Disabled' } },
          }),
        },
      ],
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'target-changed',
      headSha,
      evidenceLevel: 'model_inferred',
      hpa: { namespace: 'payments', name: 'checkout-hpa' },
      beforeTarget: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v1' },
      afterTarget: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v2' },
      beforeLocation: { file: 'before/hpa.yaml', line: 5 },
      afterLocation: { file: 'after/hpa.yaml', line: 9 },
    });
  });

  it('reports behavior-unknown instead of assuming cluster defaults when behavior information is missing or invalid', () => {
    const result = compareHpaDirectionDisabled({
      headSha,
      before: [
        {
          file: 'before/missing-behavior.yaml',
          manifest: makeHpa({ name: 'missing-before' }),
        },
        {
          file: 'before/enabled.yaml',
          manifest: makeHpa({
            name: 'missing-after',
            behavior: { scaleUp: { selectPolicy: 'Max' } },
          }),
        },
        {
          file: 'before/invalid.yaml',
          manifest: makeHpa({
            name: 'invalid-before',
            behavior: { scaleDown: { selectPolicy: 'Average' } },
          }),
        },
        {
          file: 'before/disabled.yaml',
          manifest: makeHpa({
            name: 'disabled-to-missing',
            behavior: { scaleDown: { selectPolicy: 'Disabled' } },
          }),
        },
      ],
      after: [
        {
          file: 'after/missing-behavior.yaml',
          manifest: makeHpa({
            name: 'missing-before',
            behavior: { scaleUp: { selectPolicy: 'Disabled' } },
          }),
        },
        {
          file: 'after/enabled.yaml',
          manifest: makeHpa({ name: 'missing-after' }),
        },
        {
          file: 'after/invalid.yaml',
          manifest: makeHpa({
            name: 'invalid-before',
            behavior: { scaleDown: { selectPolicy: 'Disabled' } },
          }),
        },
        {
          file: 'after/disabled.yaml',
          manifest: makeHpa({ name: 'disabled-to-missing' }),
        },
      ],
    });

    expect(
      result.observations.map((o) => ({
        code: o.code,
        hpa: o.hpa?.name,
        direction: o.direction,
        beforeSelectPolicy: o.beforeSelectPolicy,
        afterSelectPolicy: o.afterSelectPolicy,
      })),
    ).toEqual([
      {
        code: 'behavior-unknown',
        hpa: 'disabled-to-missing',
        direction: 'scaleDown',
        beforeSelectPolicy: 'Disabled',
        afterSelectPolicy: undefined,
      },
      {
        code: 'behavior-unknown',
        hpa: 'invalid-before',
        direction: 'scaleDown',
        beforeSelectPolicy: undefined,
        afterSelectPolicy: 'Disabled',
      },
      {
        code: 'behavior-unknown',
        hpa: 'missing-after',
        direction: 'scaleUp',
        beforeSelectPolicy: 'Max',
        afterSelectPolicy: undefined,
      },
      {
        code: 'behavior-unknown',
        hpa: 'missing-before',
        direction: 'scaleUp',
        beforeSelectPolicy: undefined,
        afterSelectPolicy: 'Disabled',
      },
    ]);
  });

  it('produces identical deterministic ordering regardless of input manifest order', () => {
    const beforeA = {
      file: 'z/hpa.yaml',
      line: 3,
      manifest: makeHpa({
        namespace: 'zeta',
        name: 'hpa-z',
        behavior: { scaleUp: { selectPolicy: 'Max' } },
      }),
    };
    const beforeB = {
      file: 'a/hpa.yaml',
      line: 1,
      manifest: makeHpa({
        namespace: 'alpha',
        name: 'hpa-a',
        behavior: {
          scaleUp: { selectPolicy: 'Max' },
          scaleDown: { selectPolicy: 'Min' },
        },
      }),
    };
    const afterA = {
      file: 'z/hpa.yaml',
      line: 8,
      manifest: makeHpa({
        namespace: 'zeta',
        name: 'hpa-z',
        behavior: { scaleUp: { selectPolicy: 'Disabled' } },
      }),
    };
    const afterB = {
      file: 'a/hpa.yaml',
      line: 4,
      manifest: makeHpa({
        namespace: 'alpha',
        name: 'hpa-a',
        behavior: {
          scaleUp: { selectPolicy: 'Disabled' },
          scaleDown: { selectPolicy: 'Disabled' },
        },
      }),
    };

    const first = compareHpaDirectionDisabled({
      headSha,
      before: [beforeA, beforeB],
      after: [afterA, afterB],
    });
    const second = compareHpaDirectionDisabled({
      headSha,
      before: [beforeB, beforeA],
      after: [afterB, afterA],
    });

    expect(first).toEqual(second);
    expect(
      first.observations.map((o) => `${o.hpa?.namespace}/${o.hpa?.name}:${o.direction}`),
    ).toEqual(['alpha/hpa-a:scaleDown', 'alpha/hpa-a:scaleUp', 'zeta/hpa-z:scaleUp']);
  });

  it('reports duplicate identities without arbitrarily selecting one declaration', () => {
    const result = compareHpaDirectionDisabled({
      headSha,
      before: [
        {
          file: 'b/hpa.yaml',
          line: 20,
          manifest: makeHpa({ behavior: { scaleUp: { selectPolicy: 'Max' } } }),
        },
        {
          file: 'a/hpa.yaml',
          line: 5,
          manifest: makeHpa({ behavior: { scaleUp: { selectPolicy: 'Min' } } }),
        },
      ],
      after: [
        {
          file: 'after/hpa.yaml',
          line: 12,
          manifest: makeHpa({ behavior: { scaleUp: { selectPolicy: 'Disabled' } } }),
        },
      ],
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'duplicate-identity',
      headSha,
      evidenceLevel: 'model_inferred',
      hpa: { namespace: 'payments', name: 'checkout-hpa' },
      beforeLocations: [
        { file: 'a/hpa.yaml', line: 5 },
        { file: 'b/hpa.yaml', line: 20 },
      ],
      afterLocations: [{ file: 'after/hpa.yaml', line: 12 }],
    });
  });

  it('reports missing or invalid identity declarations and ignores non-retained or unrelated manifests', () => {
    const result = compareHpaDirectionDisabled({
      headSha,
      before: [
        {
          file: 'before/missing-ns.yaml',
          line: 2,
          manifest: makeHpa({ namespace: undefined }),
        },
        {
          file: 'before/missing-target.yaml',
          manifest: makeHpa({ target: { apiVersion: 'apps/v1', kind: 'Deployment' } }),
        },
        {
          file: 'before/removed.yaml',
          manifest: makeHpa({
            name: 'removed-hpa',
            behavior: { scaleUp: { selectPolicy: 'Max' } },
          }),
        },
        {
          file: 'before/service.yaml',
          manifest: { apiVersion: 'v1', kind: 'Service', metadata: { name: 'svc' } },
        },
      ],
      after: [
        {
          file: 'after/added.yaml',
          manifest: makeHpa({
            name: 'added-hpa',
            behavior: { scaleUp: { selectPolicy: 'Disabled' } },
          }),
        },
        {
          file: 'after/v1.yaml',
          manifest: makeHpa({ apiVersion: 'autoscaling/v1' }),
        },
      ],
    });

    expect(
      result.observations.map((o) => ({
        code: o.code,
        side: o.side,
        beforeLocation: o.beforeLocation,
      })),
    ).toEqual([
      {
        code: 'invalid-identity',
        side: 'before',
        beforeLocation: { file: 'before/missing-ns.yaml', line: 2 },
      },
      {
        code: 'invalid-identity',
        side: 'before',
        beforeLocation: { file: 'before/missing-target.yaml' },
      },
    ]);
  });

  it('rejects malformed headSha, blank/oversized paths and oversized change arrays', () => {
    expect(() => compareHpaDirectionDisabled({ headSha: 'bad', before: [], after: [] })).toThrow();
    expect(() =>
      compareHpaDirectionDisabled({
        headSha,
        before: [{ file: '   ', manifest: {} }],
        after: [],
      }),
    ).toThrow();
    expect(() =>
      compareHpaDirectionDisabled({
        headSha,
        before: [{ file: 'x'.repeat(1025), manifest: {} }],
        after: [],
      }),
    ).toThrow();
    expect(() =>
      compareHpaDirectionDisabled({
        headSha,
        before: Array.from({ length: 101 }, () => ({ file: 'x.yaml', manifest: {} })),
        after: [],
      }),
    ).toThrow();
    expect(() =>
      compareHpaDirectionDisabled({
        headSha,
        before: [],
        after: Array.from({ length: 101 }, () => ({ file: 'x.yaml', manifest: {} })),
      }),
    ).toThrow();
  });
});
