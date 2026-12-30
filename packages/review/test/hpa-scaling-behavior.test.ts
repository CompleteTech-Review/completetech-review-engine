import { describe, expect, it } from 'vitest';
import { assessHpaScalingBehavior } from '../src/hpa-scaling-behavior.js';

const headSha = 'a'.repeat(40);

const hpa = (spec: Record<string, unknown>) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  spec,
});

const assess = (manifest: unknown, overrides?: { file?: string; line?: number }) =>
  assessHpaScalingBehavior({
    headSha,
    changes: [
      {
        file: overrides?.file ?? 'deploy/hpa.yaml',
        ...(overrides?.line === undefined ? {} : { line: overrides.line }),
        manifest,
      },
    ],
  });

describe('offline HPA scaling behavior review', () => {
  it('accepts valid mixed Pods and Percent policies without inventing observations', () => {
    const result = assess(
      hpa({
        behavior: {
          scaleUp: {
            stabilizationWindowSeconds: 0,
            selectPolicy: 'Max',
            policies: [
              { type: 'Percent', value: 100, periodSeconds: 15 },
              { type: 'Pods', value: 4, periodSeconds: 15 },
            ],
          },
          scaleDown: {
            stabilizationWindowSeconds: 300,
            selectPolicy: 'Min',
            policies: [
              { type: 'Percent', value: 10, periodSeconds: 60 },
              { type: 'Pods', value: 2, periodSeconds: 60 },
            ],
          },
        },
      }),
      { line: 18 },
    );

    expect(result.observations).toEqual([]);
  });

  it('accepts disabled scaling for scaleUp and scaleDown independently', () => {
    const result = assess(
      hpa({
        behavior: {
          scaleDown: {
            selectPolicy: 'Disabled',
          },
          scaleUp: {
            selectPolicy: 'Disabled',
            policies: [],
          },
        },
      }),
    );

    expect(result.observations).toEqual([]);
  });

  it('accepts omitted behavior and omitted optional fields without inventing defaults', () => {
    expect(assess(hpa({})).observations).toEqual([]);
    expect(assess(hpa({ behavior: {} })).observations).toEqual([]);
    expect(assess(hpa({ behavior: { scaleUp: {} } })).observations).toEqual([]);
    expect(assess(hpa({ behavior: { scaleDown: null } })).observations).toEqual([]);
    expect(
      assess(
        hpa({
          behavior: {
            scaleUp: {
              stabilizationWindowSeconds: null,
              selectPolicy: null,
              policies: null,
            },
          },
        }),
      ).observations,
    ).toEqual([]);
  });

  it('accepts Kubernetes documented boundary values', () => {
    const result = assess(
      hpa({
        behavior: {
          scaleUp: {
            stabilizationWindowSeconds: 0,
            selectPolicy: 'Max',
            policies: [
              { type: 'Pods', value: 1, periodSeconds: 1 },
              { type: 'Percent', value: 2147483647, periodSeconds: 1800 },
            ],
          },
          scaleDown: {
            stabilizationWindowSeconds: 3600,
            selectPolicy: 'Min',
            policies: [{ type: 'Percent', value: 200, periodSeconds: 1800 }],
          },
        },
      }),
    );

    expect(result.observations).toEqual([]);
  });

  it('reports malformed stabilizationWindowSeconds outside 0..3600 independently per direction', () => {
    const result = assess(
      hpa({
        behavior: {
          scaleUp: { stabilizationWindowSeconds: -1 },
          scaleDown: { stabilizationWindowSeconds: 3601 },
        },
      }),
      { file: 'deploy/api/hpa.yaml', line: 22 },
    );

    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]).toMatchObject({
      code: 'invalid-stabilization-window',
      direction: 'scaleUp',
      file: 'deploy/api/hpa.yaml',
      line: 22,
      headSha,
      evidenceLevel: 'model_inferred',
    });
    expect(result.observations[1]).toMatchObject({
      code: 'invalid-stabilization-window',
      direction: 'scaleDown',
      file: 'deploy/api/hpa.yaml',
      line: 22,
      headSha,
      evidenceLevel: 'model_inferred',
    });

    for (const bad of [1.5, '60', true, NaN, Infinity]) {
      const obs = assess(
        hpa({ behavior: { scaleUp: { stabilizationWindowSeconds: bad } } }),
      ).observations;
      expect(obs.map((o) => o.code)).toEqual(['invalid-stabilization-window']);
    }
  });

  it('reports invalid selectPolicy values', () => {
    const result = assess(
      hpa({
        behavior: {
          scaleUp: { selectPolicy: 'max' },
          scaleDown: { selectPolicy: 'Average' },
        },
      }),
      { line: 9 },
    );

    expect(result.observations.map((o) => ({ code: o.code, direction: o.direction }))).toEqual([
      { code: 'invalid-select-policy', direction: 'scaleUp' },
      { code: 'invalid-select-policy', direction: 'scaleDown' },
    ]);
    for (const observation of result.observations) {
      expect(observation.line).toBe(9);
      expect(observation.headSha).toBe(headSha);
      expect(observation.evidenceLevel).toBe('model_inferred');
    }
  });

  it('reports invalid behavior, scaling rules and non-array policies containers', () => {
    expect(assess(hpa({ behavior: 'auto' })).observations).toMatchObject([
      { code: 'invalid-behavior', evidenceLevel: 'model_inferred', headSha },
    ]);
    expect(assess(hpa({ behavior: [] })).observations).toMatchObject([
      { code: 'invalid-behavior', evidenceLevel: 'model_inferred', headSha },
    ]);
    expect(
      assess(hpa({ behavior: { scaleUp: 'fast', scaleDown: [] } })).observations.map((o) => ({
        code: o.code,
        direction: o.direction,
      })),
    ).toEqual([
      { code: 'invalid-scaling-rules', direction: 'scaleUp' },
      { code: 'invalid-scaling-rules', direction: 'scaleDown' },
    ]);
    expect(
      assess(hpa({ behavior: { scaleUp: { policies: {} } } })).observations.map((o) => ({
        code: o.code,
        direction: o.direction,
      })),
    ).toEqual([{ code: 'invalid-policies', direction: 'scaleUp' }]);
  });

  it('reports invalid policy entries with type, value and period errors and preserves policyIndex', () => {
    const result = assess(
      hpa({
        behavior: {
          scaleUp: {
            policies: [
              'not-an-object',
              { type: 'Percent', value: 100, periodSeconds: 15 },
              { type: 'Replicas', value: 0, periodSeconds: 1801 },
              { type: 'Pods', value: 2147483648, periodSeconds: 0 },
              { type: 'Percent', value: 1.5, periodSeconds: '15' },
            ],
          },
          scaleDown: {
            policies: [{ type: 'Pods', value: -3, periodSeconds: 30.5 }],
          },
        },
      }),
      { file: 'deploy/worker/hpa.yaml', line: 41 },
    );

    expect(
      result.observations.map((o) => ({
        code: o.code,
        direction: o.direction,
        policyIndex: o.policyIndex,
      })),
    ).toEqual([
      { code: 'invalid-policy', direction: 'scaleUp', policyIndex: 0 },
      { code: 'invalid-policy-type', direction: 'scaleUp', policyIndex: 2 },
      { code: 'invalid-policy-value', direction: 'scaleUp', policyIndex: 2 },
      { code: 'invalid-policy-period', direction: 'scaleUp', policyIndex: 2 },
      { code: 'invalid-policy-value', direction: 'scaleUp', policyIndex: 3 },
      { code: 'invalid-policy-period', direction: 'scaleUp', policyIndex: 3 },
      { code: 'invalid-policy-value', direction: 'scaleUp', policyIndex: 4 },
      { code: 'invalid-policy-period', direction: 'scaleUp', policyIndex: 4 },
      { code: 'invalid-policy-value', direction: 'scaleDown', policyIndex: 0 },
      { code: 'invalid-policy-period', direction: 'scaleDown', policyIndex: 0 },
    ]);

    for (const observation of result.observations) {
      expect(observation.file).toBe('deploy/worker/hpa.yaml');
      expect(observation.line).toBe(41);
      expect(observation.headSha).toBe(headSha);
      expect(observation.evidenceLevel).toBe('model_inferred');
    }
  });

  it('bounds policy inspection per direction at 100 entries', () => {
    const policies = Array.from({ length: 101 }, () => ({
      type: 'Pods',
      value: 1,
      periodSeconds: 60,
    }));
    const result = assess(hpa({ behavior: { scaleUp: { policies } } }));
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'too-many-policies',
      direction: 'scaleUp',
      headSha,
      evidenceLevel: 'model_inferred',
    });
  });

  it('ignores unrelated objects and unsupported API versions', () => {
    const badBehavior = { scaleUp: { stabilizationWindowSeconds: -10 } };
    expect(
      assess({ apiVersion: 'v1', kind: 'Service', spec: { behavior: badBehavior } }).observations,
    ).toEqual([]);
    expect(
      assess({ ...hpa({ behavior: badBehavior }), apiVersion: 'autoscaling/v1' }).observations,
    ).toEqual([]);
    expect(
      assess({ ...hpa({ behavior: badBehavior }), apiVersion: 'autoscaling/v2beta2' }).observations,
    ).toEqual([]);
  });

  it('preserves distinct supplied file coordinates and omits line when absent', () => {
    const manifest = hpa({ behavior: { scaleDown: { selectPolicy: 'Wrong' } } });
    const result = assessHpaScalingBehavior({
      headSha,
      changes: [
        { file: ' hpa.yaml', manifest },
        { file: 'hpa.yaml', line: 7, manifest },
      ],
    });

    expect(result.observations.map((o) => ({ file: o.file, line: o.line }))).toEqual([
      { file: ' hpa.yaml', line: undefined },
      { file: 'hpa.yaml', line: 7 },
    ]);
    expect('line' in (result.observations[0] ?? {})).toBe(false);
  });

  it('rejects malformed headSha, blank/oversized paths and oversized change batches', () => {
    expect(() => assessHpaScalingBehavior({ headSha: 'bad', changes: [] })).toThrow();
    expect(() =>
      assessHpaScalingBehavior({ headSha, changes: [{ file: '   ', manifest: {} }] }),
    ).toThrow();
    expect(() =>
      assessHpaScalingBehavior({
        headSha,
        changes: [{ file: ` ${'x'.repeat(1024)}`, manifest: {} }],
      }),
    ).toThrow();
    expect(() =>
      assessHpaScalingBehavior({
        headSha,
        changes: Array.from({ length: 101 }, () => ({ file: 'x.yaml', manifest: {} })),
      }),
    ).toThrow();
  });
});
