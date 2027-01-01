import { describe, expect, it } from 'vitest';
import { assessHpaExternalMetricTargets } from '../src/hpa-external-metric-targets.js';

const headSha = 'a'.repeat(40);
const metric = (name: string, target: Record<string, unknown>, selector?: unknown) => ({
  type: 'External',
  external: { metric: { name, ...(selector === undefined ? {} : { selector }) }, target },
});
const hpa = (
  metrics: unknown[],
  metadata: Record<string, unknown> = { name: 'web', namespace: 'shop' },
) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata,
  spec: { metrics },
});
const assess = (manifest: unknown) =>
  assessHpaExternalMetricTargets({
    headSha,
    changes: [{ file: 'deploy/hpa.yaml', line: 12, manifest }],
  });

describe('offline HPA External metric targets', () => {
  it('accepts mixed External and Resource metrics with matching fractional target quantities', () => {
    expect(
      assess(
        hpa([
          metric('requests_per_second', { type: 'Value', value: '1.5k' }),
          {
            type: 'Resource',
            resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 } },
          },
          metric('backlog', { type: 'AverageValue', averageValue: '250m' }),
        ]),
      ).observations,
    ).toEqual([]);
  });

  it('retains each repeated metric name at its own index, including distinct selectors', () => {
    const result = assess(
      hpa([
        metric('jobs', { type: 'Value', value: 'many' }, { matchLabels: { queue: 'fast' } }),
        metric('jobs', { type: 'AverageValue' }, { matchLabels: { queue: 'slow' } }),
      ]),
    );
    expect(
      result.observations.map(({ code, metricIndex, metricName }) => [
        code,
        metricIndex,
        metricName,
      ]),
    ).toEqual([
      ['unsupported-target-quantity', 0, 'jobs'],
      ['missing-target-quantity', 1, 'jobs'],
    ]);
  });

  it('reports missing metric names, unsupported target types and fields from the wrong target form', () => {
    const result = assess(
      hpa([
        metric(' ', { type: 'Value', value: '1' }),
        metric('latency', { type: 'Utilization', averageUtilization: 80 }),
        metric('queue', { type: 'AverageValue', value: '2' }),
      ]),
    );
    expect(result.observations.map(({ code, metricIndex }) => [code, metricIndex])).toEqual([
      ['invalid-metric-name', 0],
      ['unsupported-target-type', 1],
      ['incorrect-target-field', 2],
    ]);
  });

  it('reports conflicting and missing quantities without accepting either target shape', () => {
    const result = assess(
      hpa([
        metric('both', { type: 'Value', value: '1', averageValue: '2' }),
        metric('none', { type: 'Value' }),
      ]),
    );
    expect(result.observations.map(({ code, metricIndex }) => [code, metricIndex])).toEqual([
      ['conflicting-target-quantities', 0],
      ['missing-target-quantity', 1],
    ]);
  });

  it('accepts fractional decimal and SI quantities but rejects malformed or unsupported forms', () => {
    const result = assess(
      hpa([
        metric('fraction', { type: 'Value', value: '0.125' }),
        metric('milli', { type: 'Value', value: '250m' }),
        metric('binary', { type: 'Value', value: '1Ki' }),
        metric('exponent', { type: 'Value', value: '1e3' }),
        metric('bad', { type: 'Value', value: 'many' }),
      ]),
    );
    expect(result.observations.map(({ code, metricIndex }) => [code, metricIndex])).toEqual([
      ['unsupported-target-quantity', 2],
      ['unsupported-target-quantity', 3],
      ['unsupported-target-quantity', 4],
    ]);
  });

  it('binds observations to the review head, namespace, HPA resource and metric index', () => {
    const result = assess(
      hpa([metric('queue', { type: 'Value', value: 'bad' }), metric('queue', { type: 'Value' })]),
    );
    expect(result.observations).toMatchObject([
      {
        code: 'unsupported-target-quantity',
        headSha,
        namespace: 'shop',
        resource: 'web',
        metricIndex: 0,
        metricName: 'queue',
        file: 'deploy/hpa.yaml',
        line: 12,
        evidenceLevel: 'model_inferred',
      },
      { code: 'missing-target-quantity', namespace: 'shop', resource: 'web', metricIndex: 1 },
    ]);
  });

  it('ignores unavailable, unrelated and non-External metric data', () => {
    expect(assess(undefined).observations).toEqual([]);
    expect(assess({ apiVersion: 'v1', kind: 'Service' }).observations).toEqual([]);
    expect(assess({ ...hpa([]), spec: {} }).observations).toEqual([]);
    expect(assess(hpa([{ type: 'Resource', resource: {} }])).observations).toEqual([]);
  });

  it('rejects malformed scope and oversized metric batches', () => {
    expect(() => assessHpaExternalMetricTargets({ headSha: 'bad', changes: [] })).toThrow();
    expect(() =>
      assess(hpa(Array.from({ length: 101 }, () => metric('m', { type: 'Value', value: '1' })))),
    ).toThrow();
  });
});
