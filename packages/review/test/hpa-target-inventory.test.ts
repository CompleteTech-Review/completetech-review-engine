import { describe, expect, it } from 'vitest';
import { compareHpaTargetInventory } from '../src/hpa-target-inventory.js';

const headSha = 'a'.repeat(40);
const oldHeadSha = 'b'.repeat(40);
const clusterScope = 'prod-us-east-1';

const hpa = (
  spec: Record<string, unknown>,
  metadata: Record<string, unknown> = { namespace: 'payments' },
) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata,
  spec,
});

const webRef = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'web' };

const baseTarget = {
  namespace: 'payments',
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name: 'web',
};

describe('offline HPA target inventory comparison', () => {
  it('matches a declared target exactly and keeps scaling support unknown by default', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        {
          file: 'deploy/hpa.yaml',
          line: 12,
          manifest: hpa({ scaleTargetRef: webRef }),
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [baseTarget],
      },
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'target-declared',
      file: 'deploy/hpa.yaml',
      line: 12,
      headSha,
      clusterScope,
      evidenceLevel: 'model_inferred',
      scalingSupport: 'unknown',
      target: baseTarget,
    });
  });

  it('reports explicitly evidenced scaling support when present on a unique match', () => {
    const supported = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [{ file: 'deploy/a.yaml', manifest: hpa({ scaleTargetRef: webRef }) }],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [{ ...baseTarget, scaleSubresource: 'supported' }],
      },
    });
    expect(supported.observations[0]).toMatchObject({
      code: 'target-declared',
      evidenceLevel: 'model_inferred',
      scalingSupport: 'supported',
    });

    const unsupported = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [{ file: 'deploy/b.yaml', manifest: hpa({ scaleTargetRef: webRef }) }],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [{ ...baseTarget, scaleSubresource: 'unsupported' }],
      },
    });
    expect(unsupported.observations[0]).toMatchObject({
      code: 'target-declared',
      evidenceLevel: 'model_inferred',
      scalingSupport: 'unsupported',
    });
  });

  it('distinguishes identical target names in different namespaces', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        {
          file: 'deploy/payments/hpa.yaml',
          line: 5,
          manifest: hpa({ scaleTargetRef: webRef }, { namespace: 'payments' }),
        },
        {
          file: 'deploy/billing/hpa.yaml',
          line: 8,
          manifest: hpa({ scaleTargetRef: webRef }, { namespace: 'billing' }),
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [{ ...baseTarget, namespace: 'payments', scaleSubresource: 'supported' }],
      },
    });

    expect(result.observations.map((o) => ({ file: o.file, code: o.code }))).toEqual([
      { file: 'deploy/payments/hpa.yaml', code: 'target-declared' },
      { file: 'deploy/billing/hpa.yaml', code: 'target-absent' },
    ]);
    expect(result.observations[1]).toMatchObject({
      line: 8,
      evidenceLevel: 'model_inferred',
      scalingSupport: 'unknown',
      target: { ...baseTarget, namespace: 'billing' },
    });
  });

  it('requires exact matches across apiVersion, kind and name', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        {
          file: 'deploy/hpa.yaml',
          manifest: hpa({
            scaleTargetRef: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'web' },
          }),
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [
          baseTarget,
          { ...baseTarget, apiVersion: 'apps/v1beta1', kind: 'StatefulSet' },
          { ...baseTarget, name: 'web ' },
        ],
      },
    });

    expect(result.observations[0]).toMatchObject({
      code: 'target-absent',
      evidenceLevel: 'model_inferred',
      scalingSupport: 'unknown',
    });
  });

  it('reports unknown coverage instead of absent when inventory is incomplete', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        {
          file: 'deploy/present.yaml',
          line: 3,
          manifest: hpa({ scaleTargetRef: webRef }, { namespace: 'payments' }),
        },
        {
          file: 'deploy/missing.yaml',
          line: 7,
          manifest: hpa({ scaleTargetRef: webRef }, { namespace: 'billing' }),
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: false,
        targets: [baseTarget],
      },
    });

    expect(result.observations.map((o) => ({ file: o.file, code: o.code }))).toEqual([
      { file: 'deploy/present.yaml', code: 'target-declared' },
      { file: 'deploy/missing.yaml', code: 'coverage-unknown' },
    ]);
    expect(result.observations[1]?.scalingSupport).toBe('unknown');
    expect(result.observations[1]?.evidenceLevel).toBe('model_inferred');
  });

  it('reports conflict and unknown coverage for duplicate target identities', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        {
          file: 'deploy/dup.yaml',
          line: 10,
          manifest: hpa({ scaleTargetRef: webRef }, { namespace: 'payments' }),
        },
        {
          file: 'deploy/other.yaml',
          line: 11,
          manifest: hpa({ scaleTargetRef: webRef }, { namespace: 'billing' }),
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [
          { ...baseTarget, scaleSubresource: 'supported' },
          { ...baseTarget, scaleSubresource: 'unsupported' },
        ],
      },
    });

    expect(result.observations[0]).toMatchObject({
      code: 'inventory-conflict',
      file: 'deploy/dup.yaml',
      line: 10,
      evidenceLevel: 'model_inferred',
      scalingSupport: 'unknown',
    });
    expect(result.observations[1]).toMatchObject({
      code: 'coverage-unknown',
      file: 'deploy/other.yaml',
      line: 11,
      evidenceLevel: 'model_inferred',
      scalingSupport: 'unknown',
    });
  });

  it('reports a missing namespace without guessing a default', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        {
          file: 'deploy/no-ns.yaml',
          line: 2,
          manifest: hpa({ scaleTargetRef: webRef }, {}),
        },
        {
          file: 'deploy/blank-ns.yaml',
          line: 9,
          manifest: hpa({ scaleTargetRef: webRef }, { namespace: '   ' }),
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [{ ...baseTarget, namespace: 'default', scaleSubresource: 'supported' }],
      },
    });

    expect(result.observations.map((o) => ({ file: o.file, line: o.line, code: o.code }))).toEqual([
      { file: 'deploy/no-ns.yaml', line: 2, code: 'missing-namespace' },
      { file: 'deploy/blank-ns.yaml', line: 9, code: 'missing-namespace' },
    ]);
    for (const observation of result.observations) {
      expect(observation.evidenceLevel).toBe('model_inferred');
      expect(observation.scalingSupport).toBe('unknown');
      expect(observation.target).toBeUndefined();
    }
  });

  it('reports invalid scaleTargetRef without matching inventory', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        {
          file: 'deploy/bad-ref.yaml',
          line: 6,
          manifest: hpa({ scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment' } }),
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [baseTarget],
      },
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'invalid-target',
      file: 'deploy/bad-ref.yaml',
      line: 6,
      evidenceLevel: 'model_inferred',
      scalingSupport: 'unknown',
    });
  });

  it('refuses inventory bound to an old head or different cluster scope', () => {
    expect(() =>
      compareHpaTargetInventory({
        headSha,
        clusterScope,
        changes: [{ file: 'deploy/hpa.yaml', manifest: hpa({ scaleTargetRef: webRef }) }],
        inventory: {
          headSha: oldHeadSha,
          clusterScope,
          complete: true,
          targets: [baseTarget],
        },
      }),
    ).toThrow(/headSha/i);

    expect(() =>
      compareHpaTargetInventory({
        headSha,
        clusterScope,
        changes: [{ file: 'deploy/hpa.yaml', manifest: hpa({ scaleTargetRef: webRef }) }],
        inventory: {
          headSha,
          clusterScope: 'staging-us-west-2',
          complete: true,
          targets: [baseTarget],
        },
      }),
    ).toThrow(/clusterScope/i);
  });

  it('ignores unrelated objects and other API versions', () => {
    const result = compareHpaTargetInventory({
      headSha,
      clusterScope,
      changes: [
        { file: 'deploy/svc.yaml', manifest: { apiVersion: 'v1', kind: 'Service' } },
        {
          file: 'deploy/old-hpa.yaml',
          manifest: { ...hpa({ scaleTargetRef: webRef }), apiVersion: 'autoscaling/v1' },
        },
      ],
      inventory: {
        headSha,
        clusterScope,
        complete: true,
        targets: [],
      },
    });

    expect(result.observations).toEqual([]);
  });

  it('rejects oversized batches and malformed scopes', () => {
    expect(() =>
      compareHpaTargetInventory({
        headSha: 'bad',
        clusterScope,
        changes: [],
        inventory: { headSha: 'bad', clusterScope, complete: true, targets: [] },
      }),
    ).toThrow();

    expect(() =>
      compareHpaTargetInventory({
        headSha,
        clusterScope,
        changes: Array.from({ length: 101 }, () => ({ file: 'x', manifest: {} })),
        inventory: { headSha, clusterScope, complete: true, targets: [] },
      }),
    ).toThrow();

    expect(() =>
      compareHpaTargetInventory({
        headSha,
        clusterScope,
        changes: [],
        inventory: {
          headSha,
          clusterScope,
          complete: true,
          targets: Array.from({ length: 1001 }, (_, i) => ({
            ...baseTarget,
            name: `web-${i}`,
          })),
        },
      }),
    ).toThrow();
  });
});
