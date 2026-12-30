import { describe, expect, it } from 'vitest';
import { assessHpaObjectMetricTargets } from '../src/hpa-object-metric-targets.js';

const headSha = 'a'.repeat(40);
const objectMetric = (
  describedObject: unknown = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'queue' },
  target: Record<string, unknown> = { type: 'Value', value: '10' },
) => ({
  type: 'Object',
  object: { describedObject, metric: { name: 'queue_depth' }, target },
});
const hpa = (metrics: unknown[]) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  spec: { metrics },
});
const assess = (metrics: unknown[], manifest: unknown = hpa(metrics)) =>
  assessHpaObjectMetricTargets({
    headSha,
    changes: [{ file: 'deploy/hpa.yaml', line: 9, manifest }],
  });

describe('offline HPA Object metric target assessment', () => {
  it('assesses multiple Object entries and binds valid observations to reviewed head and location', () => {
    const result = assess([
      objectMetric(),
      objectMetric(undefined, { type: 'AverageValue', averageValue: '250m' }),
    ]);
    expect(result.observations).toMatchObject([
      {
        code: 'object-metric-valid',
        status: 'valid',
        metricIndex: 0,
        metricName: 'queue_depth',
        targetType: 'Value',
        evidenceLevel: 'model_inferred',
        headSha,
        file: 'deploy/hpa.yaml',
        line: 9,
      },
      { code: 'object-metric-valid', status: 'valid', metricIndex: 1, targetType: 'AverageValue' },
    ]);
  });

  it('rejects invalid describedObject identities and missing metric names', () => {
    const result = assess([
      objectMetric(null),
      objectMetric({ apiVersion: 'apps/v1', kind: 'Deployment', name: ' ' }),
      {
        type: 'Object',
        object: {
          describedObject: { apiVersion: 'v1', kind: 'Pod', name: 'p' },
          metric: {},
          target: { type: 'Value', value: '1' },
        },
      },
    ]);
    expect(
      result.observations.map(({ code, status, metricIndex }) => ({ code, status, metricIndex })),
    ).toEqual([
      { code: 'invalid-described-object', status: 'invalid', metricIndex: 0 },
      { code: 'missing-described-object-field', status: 'invalid', metricIndex: 1 },
      { code: 'missing-metric-name', status: 'invalid', metricIndex: 2 },
    ]);
  });

  it('requires the quantity field selected by target type and diagnoses mismatched fields', () => {
    const result = assess([
      objectMetric(undefined, { type: 'Value', averageValue: '1' }),
      objectMetric(undefined, { type: 'AverageValue', value: '1' }),
      objectMetric(undefined, { type: 'Value', value: '1', averageValue: '2' }),
      objectMetric(undefined, { type: 'AverageValue', averageValue: '1', value: '2' }),
    ]);
    expect(result.observations.map(({ code, metricIndex }) => ({ code, metricIndex }))).toEqual([
      { code: 'inconsistent-target-fields', metricIndex: 0 },
      { code: 'missing-target-value', metricIndex: 0 },
      { code: 'inconsistent-target-fields', metricIndex: 1 },
      { code: 'missing-target-value', metricIndex: 1 },
      { code: 'inconsistent-target-fields', metricIndex: 2 },
      { code: 'inconsistent-target-fields', metricIndex: 3 },
    ]);
  });

  it('distinguishes invalid positive quantities from uncertain syntax', () => {
    const result = assess([
      objectMetric(undefined, { type: 'Value', value: '0' }),
      objectMetric(undefined, { type: 'AverageValue', averageValue: '-2' }),
      objectMetric(undefined, { type: 'Value', value: '${LIMIT}' }),
      objectMetric(undefined, { type: 'AverageValue', averageValue: '1e3Mi' }),
      objectMetric(undefined, { type: 'Value', value: '2Gi' }),
    ]);
    expect(result.observations.map(({ code, status }) => ({ code, status }))).toEqual([
      { code: 'invalid-quantity', status: 'invalid' },
      { code: 'invalid-quantity', status: 'invalid' },
      { code: 'quantity-syntax-unknown', status: 'unknown' },
      { code: 'quantity-syntax-unknown', status: 'unknown' },
      { code: 'object-metric-valid', status: 'valid' },
    ]);
  });

  it('inspects Object entries while leaving other metric types to their own checks', () => {
    const result = assess([
      { type: 'External', external: {} },
      { type: 'Object', object: {} },
      null,
      {},
    ]);
    expect(result.observations.map(({ code, metricIndex }) => ({ code, metricIndex }))).toEqual([
      { code: 'invalid-described-object', metricIndex: 1 },
      { code: 'invalid-metric', metricIndex: 2 },
      { code: 'missing-metric-type', metricIndex: 3 },
    ]);
  });

  it('ignores non-HPA manifests and reports bounded traversal truncation', () => {
    expect(assess([], { apiVersion: 'v1', kind: 'Service' }).observations).toEqual([]);
    const result = assess(Array.from({ length: 101 }, () => objectMetric()));
    expect(result.observations).toHaveLength(101);
    expect(result.observations.at(-1)).toMatchObject({
      code: 'metrics-limit-exceeded',
      status: 'unknown',
      evidenceLevel: 'model_inferred',
    });
    expect(result.observations.some((observation) => observation.metricIndex === 100)).toBe(false);
  });
});
