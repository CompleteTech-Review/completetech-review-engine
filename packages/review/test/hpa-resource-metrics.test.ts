import { describe, expect, it } from 'vitest';
import { assessHpaResourceMetrics } from '../src/hpa-resource-metrics.js';

const headSha = 'a'.repeat(40);

const hpa = (spec: Record<string, unknown>) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  spec,
});

const assess = (manifest: unknown) =>
  assessHpaResourceMetrics({
    headSha,
    changes: [{ file: 'deploy/hpa.yaml', line: 8, manifest }],
  });

describe('offline HPA resource metrics review', () => {
  it('accepts valid CPU utilization above 100 as a valid model_inferred observation', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: 150 },
            },
          },
        ],
      }),
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'resource-metric-valid',
      status: 'valid',
      headSha,
      file: 'deploy/hpa.yaml',
      line: 8,
      metricIndex: 0,
      metricType: 'Resource',
      resourceName: 'cpu',
      targetType: 'Utilization',
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects zero, negative, fractional, and non-numeric averageUtilization values', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: 0 },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: -10 },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'Utilization', averageUtilization: 75.5 },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: '80' },
            },
          },
        ],
      }),
    );

    expect(
      result.observations.map((o) => ({ i: o.metricIndex, code: o.code, status: o.status })),
    ).toEqual([
      { i: 0, code: 'invalid-average-utilization', status: 'invalid' },
      { i: 1, code: 'invalid-average-utilization', status: 'invalid' },
      { i: 2, code: 'invalid-average-utilization', status: 'invalid' },
      { i: 3, code: 'invalid-average-utilization', status: 'invalid' },
    ]);
    for (const observation of result.observations) {
      expect(observation.evidenceLevel).toBe('model_inferred');
      expect(observation.headSha).toBe(headSha);
      expect(observation.file).toBe('deploy/hpa.yaml');
    }
  });

  it('reports a missing averageUtilization on a Utilization target', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization' },
            },
          },
        ],
      }),
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'missing-average-utilization',
      status: 'invalid',
      metricIndex: 0,
      evidenceLevel: 'model_inferred',
    });
  });

  it('accepts a valid AverageValue target with canonical Kubernetes quantity syntax', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'AverageValue', averageValue: '500m' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'AverageValue', averageValue: '256Mi' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'AverageValue', averageValue: 2 },
            },
          },
        ],
      }),
    );

    expect(
      result.observations.map((o) => ({ i: o.metricIndex, code: o.code, status: o.status })),
    ).toEqual([
      { i: 0, code: 'resource-metric-valid', status: 'valid' },
      { i: 1, code: 'resource-metric-valid', status: 'valid' },
      { i: 2, code: 'resource-metric-valid', status: 'valid' },
    ]);
  });

  it('treats Value as an unsupported target type for a Resource metric', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Value', value: '500m' },
            },
          },
        ],
      }),
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'unsupported-target-type',
      status: 'unknown',
      metricIndex: 0,
      metricType: 'Resource',
      resourceName: 'cpu',
      targetType: 'Value',
      evidenceLevel: 'model_inferred',
      headSha,
      file: 'deploy/hpa.yaml',
      line: 8,
    });
  });

  it('reports missing resource names', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              target: { type: 'Utilization', averageUtilization: 70 },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: '   ',
              target: { type: 'Utilization', averageUtilization: 70 },
            },
          },
        ],
      }),
    );

    expect(
      result.observations.map((o) => ({ i: o.metricIndex, code: o.code, status: o.status })),
    ).toEqual([
      { i: 0, code: 'missing-resource-name', status: 'invalid' },
      { i: 1, code: 'missing-resource-name', status: 'invalid' },
    ]);
  });

  it('reports inconsistent target types and value fields', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: 70, averageValue: '500m' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'AverageValue', averageValue: '128Mi', value: '256Mi' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'Value', value: '256Mi', averageUtilization: 50 },
            },
          },
        ],
      }),
    );

    expect(
      result.observations.map((o) => ({ i: o.metricIndex, code: o.code, status: o.status })),
    ).toEqual([
      { i: 0, code: 'inconsistent-target-fields', status: 'invalid' },
      { i: 1, code: 'inconsistent-target-fields', status: 'invalid' },
      { i: 2, code: 'unsupported-target-type', status: 'unknown' },
    ]);
  });

  it('treats unsupported metric kinds, missing inventories, and unresolved quantity syntax as unknown', () => {
    const missing = assess(hpa({}));
    expect(missing.observations).toHaveLength(1);
    expect(missing.observations[0]).toMatchObject({
      code: 'metrics-omitted',
      status: 'unknown',
      headSha,
      file: 'deploy/hpa.yaml',
      line: 8,
      evidenceLevel: 'model_inferred',
    });
    expect(missing.observations[0]?.metricIndex).toBeUndefined();

    const empty = assess(hpa({ metrics: [] }));
    expect(empty.observations).toHaveLength(1);
    expect(empty.observations[0]).toMatchObject({
      code: 'metrics-omitted',
      status: 'unknown',
      headSha,
      file: 'deploy/hpa.yaml',
      line: 8,
      evidenceLevel: 'model_inferred',
    });
    expect(empty.observations[0]?.metricIndex).toBeUndefined();

    const result = assess(
      hpa({
        metrics: [
          {
            type: 'External',
            external: {
              metric: { name: 'queue_depth' },
              target: { type: 'AverageValue', averageValue: '10' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'AverageValue', averageValue: '256mb' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'AverageValue', averageValue: '${CPU_TARGET}' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'AverageValue', averageValue: '1e3Mi' },
            },
          },
        ],
      }),
    );

    expect(
      result.observations.map((o) => ({ i: o.metricIndex, code: o.code, status: o.status })),
    ).toEqual([
      { i: 0, code: 'unsupported-metric-type', status: 'unknown' },
      { i: 1, code: 'quantity-syntax-unknown', status: 'unknown' },
      { i: 2, code: 'quantity-syntax-unknown', status: 'unknown' },
      { i: 3, code: 'quantity-syntax-unknown', status: 'unknown' },
    ]);
  });

  it('rejects non-positive and empty AverageValue quantities', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'AverageValue', averageValue: 0 },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'AverageValue', averageValue: '0m' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'AverageValue', averageValue: '-128Mi' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'AverageValue', averageValue: '   ' },
            },
          },
        ],
      }),
    );

    expect(
      result.observations.map((o) => ({ i: o.metricIndex, code: o.code, status: o.status })),
    ).toEqual([
      { i: 0, code: 'invalid-quantity', status: 'invalid' },
      { i: 1, code: 'invalid-quantity', status: 'invalid' },
      { i: 2, code: 'invalid-quantity', status: 'invalid' },
      { i: 3, code: 'invalid-quantity', status: 'invalid' },
    ]);
  });

  it('handles mixed supported and unsupported metrics while preserving metric indices', () => {
    const result = assess(
      hpa({
        metrics: [
          {
            type: 'Pods',
            pods: {
              metric: { name: 'packets-per-second' },
              target: { type: 'AverageValue', averageValue: '1k' },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: 120 },
            },
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'Utilization', averageUtilization: 0 },
            },
          },
          {
            type: 'ContainerResource',
            containerResource: {
              name: 'cpu',
              container: 'app',
              target: { type: 'Utilization', averageUtilization: 60 },
            },
          },
        ],
      }),
    );

    expect(
      result.observations.map((o) => ({ i: o.metricIndex, code: o.code, status: o.status })),
    ).toEqual([
      { i: 0, code: 'unsupported-metric-type', status: 'unknown' },
      { i: 1, code: 'resource-metric-valid', status: 'valid' },
      { i: 2, code: 'invalid-average-utilization', status: 'invalid' },
      { i: 3, code: 'unsupported-metric-type', status: 'unknown' },
    ]);
  });

  it('ignores non-HPA manifests and other API versions', () => {
    expect(assess({ apiVersion: 'v1', kind: 'Service' }).observations).toEqual([]);
    expect(assess({ ...hpa({ metrics: [] }), apiVersion: 'autoscaling/v1' }).observations).toEqual(
      [],
    );
  });

  it('rejects malformed heads, blank file paths, and oversized batches', () => {
    expect(() => assessHpaResourceMetrics({ headSha: 'bad', changes: [] })).toThrow();
    expect(() =>
      assessHpaResourceMetrics({ headSha, changes: [{ file: '  ', manifest: {} }] }),
    ).toThrow();
    expect(() =>
      assessHpaResourceMetrics({
        headSha,
        changes: Array.from({ length: 101 }, () => ({ file: 'x.yaml', manifest: {} })),
      }),
    ).toThrow();
  });
});
