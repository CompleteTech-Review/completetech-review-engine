import { describe, expect, it } from 'vitest';
import { assessHpaWorkloadResourceRequests } from '../src/hpa-workload-resource-requests.js';

const headSha = 'a'.repeat(40);
const workload = { namespace: 'payments', apiVersion: 'apps/v1', kind: 'Deployment', name: 'web' };
const metric = (
  name: string,
  type = 'Utilization',
  target: Record<string, unknown> = { averageUtilization: 70 },
) => ({
  type: 'Resource',
  resource: { name, target: { type, ...target } },
});
const hpa = (metrics: unknown[], namespace = 'payments') => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata: { namespace },
  spec: { scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'web' }, metrics },
});
const inventory = (
  options: {
    complete?: boolean;
    namespace?: string;
    containers?: Array<{ name: string; requests?: Record<string, unknown> }>;
  } = {},
) => ({
  headSha,
  complete: options.complete ?? true,
  workload: { ...workload, namespace: options.namespace ?? workload.namespace },
  containers: options.containers ?? [
    { name: 'web', requests: { cpu: '100m', memory: '128Mi' } },
    { name: 'sidecar', requests: {} },
  ],
});
const assess = (metrics: unknown[], inv = inventory(), namespace = 'payments') =>
  assessHpaWorkloadResourceRequests({
    headSha,
    changes: [{ file: 'deploy/hpa.yaml', manifest: hpa(metrics, namespace) }],
    inventory: inv,
  });

describe('offline HPA Resource utilization workload requests', () => {
  it('reports a new sidecar missing the matching CPU request', () => {
    expect(
      assess([metric('cpu')]).observations.filter((entry) => entry.code === 'request-missing'),
    ).toMatchObject([
      {
        code: 'request-missing',
        container: 'sidecar',
        resource: 'cpu',
        metricIndex: 0,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('checks memory requests independently from CPU requests', () => {
    const result = assess([metric('memory')]);
    expect(result.observations.map((entry) => entry.code)).toEqual([
      'resource-metric-valid',
      'request-missing',
    ]);
    expect(result.observations[1]).toMatchObject({ container: 'sidecar', resource: 'memory' });
  });

  it('does not inspect AverageValue against container requests', () => {
    expect(
      assess([metric('cpu', 'AverageValue', { averageValue: '500m' })]).observations,
    ).toMatchObject([{ code: 'resource-metric-valid' }]);
  });

  it('requires the exact workload namespace', () => {
    expect(
      assess([metric('cpu')], inventory({ namespace: 'billing' })).observations.filter(
        (entry) => entry.code === 'inventory-mismatch',
      ),
    ).toMatchObject([{ code: 'inventory-mismatch', status: 'unknown' }]);
  });

  it('marks duplicate container names ambiguous', () => {
    const result = assess(
      [metric('cpu')],
      inventory({
        containers: [
          { name: 'web', requests: { cpu: '100m' } },
          { name: 'sidecar', requests: { memory: '64Mi' } },
          { name: 'sidecar', requests: { cpu: '50m' } },
        ],
      }),
    );
    expect(
      result.observations.filter((entry) => entry.code === 'inventory-ambiguous'),
    ).toMatchObject([{ code: 'inventory-ambiguous', container: 'sidecar', resource: 'cpu' }]);
  });

  it('distinguishes partial inventory from confirmed missing requests', () => {
    expect(
      assess([metric('cpu')], inventory({ complete: false })).observations.filter(
        (entry) => entry.code === 'inventory-unavailable',
      ),
    ).toMatchObject([{ code: 'inventory-unavailable', status: 'unknown' }]);
  });

  it('checks multiple utilization metrics independently', () => {
    const result = assess([metric('cpu'), metric('memory')]);
    expect(
      result.observations
        .filter((entry) => entry.code === 'request-missing')
        .map((entry) => [entry.metricIndex, 'resource' in entry ? entry.resource : undefined]),
    ).toEqual([
      [0, 'cpu'],
      [1, 'memory'],
    ]);
  });

  it('does not let another manifest validate an invalid metric at the same file and line', () => {
    const valid = hpa([metric('cpu')]);
    const invalid = hpa([metric('cpu', 'Utilization', { averageUtilization: 0 })]);
    const result = assessHpaWorkloadResourceRequests({
      headSha,
      changes: [
        { file: 'deploy/hpa.yaml', manifest: valid },
        { file: 'deploy/hpa.yaml', manifest: invalid },
      ],
      inventory: inventory(),
    });

    expect(result.observations.filter((entry) => entry.code === 'request-missing')).toMatchObject([
      { file: 'deploy/hpa.yaml', metricIndex: 0, container: 'sidecar' },
    ]);
    expect(
      result.observations.filter(
        (entry) => entry.code === 'invalid-average-utilization' || entry.code === 'request-missing',
      ),
    ).toHaveLength(2);
  });

  it('rejects an inventory from a different review head', () => {
    expect(() => assess([metric('cpu')], { ...inventory(), headSha: 'b'.repeat(40) })).toThrow(
      /headSha/i,
    );
  });
});
