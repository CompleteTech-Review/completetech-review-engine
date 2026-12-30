import { describe, expect, it } from 'vitest';
import { assessHpaContainerTargets } from '../src/hpa-container-targets.js';

const headSha = 'a'.repeat(40);
const workload = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'web' };
const manifest = (
  metrics: unknown[],
  metadata: Record<string, unknown> = { namespace: 'payments' },
) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata,
  spec: { scaleTargetRef: workload, metrics },
});
const resourceMetric = (container: string, name: string, averageUtilization: unknown = 70) => ({
  type: 'ContainerResource',
  containerResource: {
    container,
    name,
    target: { type: 'Utilization', averageUtilization },
  },
});
const inventory = (
  options: {
    head?: string;
    complete?: boolean;
    containers?: Array<{ name: string; requests?: Record<string, unknown> }>;
    workload?: Record<string, string>;
  } = {},
) => ({
  headSha: options.head ?? headSha,
  complete: options.complete ?? true,
  workload: {
    ...workload,
    ...options.workload,
    namespace: options.workload?.namespace ?? 'payments',
  },
  containers: options.containers ?? [
    { name: 'web', requests: { cpu: '100m', memory: '128Mi' } },
    { name: 'sidecar', requests: { cpu: '50m', memory: '64Mi' } },
  ],
});
const assess = (metrics: unknown[], inv = inventory(), metadata?: Record<string, unknown>) =>
  assessHpaContainerTargets({
    headSha,
    changes: [{ file: 'deploy/hpa.yaml', line: 8, manifest: manifest(metrics, metadata) }],
    inventory: inv,
  });

describe('offline HPA ContainerResource target assessment', () => {
  it('accepts supported CPU and memory utilization targets for named sidecars', () => {
    const result = assess([
      resourceMetric('web', 'cpu', 70),
      resourceMetric('sidecar', 'memory', 80),
    ]);
    expect(result.observations).toEqual([]);
  });

  it('reports a named target container missing from complete workload inventory', () => {
    expect(assess([resourceMetric('worker', 'cpu')]).observations).toMatchObject([
      {
        code: 'container-absent',
        container: 'worker',
        resource: 'cpu',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes incomplete, stale, wrong-workload and ambiguous inventory', () => {
    expect(
      assess([resourceMetric('worker', 'cpu')], inventory({ complete: false })).observations[0],
    ).toMatchObject({ code: 'inventory-unavailable' });
    expect(() =>
      assess([resourceMetric('web', 'cpu')], inventory({ head: 'b'.repeat(40) })),
    ).toThrow(/headSha/i);
    expect(
      assess([resourceMetric('web', 'cpu')], inventory({ workload: { name: 'other' } }))
        .observations[0],
    ).toMatchObject({ code: 'inventory-mismatch' });
    expect(
      assess(
        [resourceMetric('web', 'cpu')],
        inventory({
          containers: [
            { name: 'web', requests: { cpu: '100m' } },
            { name: 'web', requests: { cpu: '200m' } },
          ],
        }),
      ).observations[0],
    ).toMatchObject({ code: 'inventory-ambiguous' });
  });

  it('reports missing resource requests only with complete evidence for that container', () => {
    const result = assess(
      [resourceMetric('sidecar', 'memory')],
      inventory({ containers: [{ name: 'sidecar', requests: { cpu: '50m' } }] }),
    );
    expect(result.observations).toMatchObject([
      { code: 'request-missing', container: 'sidecar', resource: 'memory' },
    ]);
    expect(
      assess([resourceMetric('sidecar', 'memory')], inventory({ complete: false })).observations[0],
    ).toMatchObject({ code: 'inventory-unavailable' });
  });

  it('accepts finite numeric quantities as declared resource requests', () => {
    const result = assess(
      [resourceMetric('web', 'cpu'), resourceMetric('web', 'memory')],
      inventory({ containers: [{ name: 'web', requests: { cpu: 1, memory: 0.5 } }] }),
    );
    expect(result.observations).toEqual([]);
  });

  it('scopes same workload names by namespace and requires explicit HPA namespace', () => {
    const otherNamespace = inventory({ workload: { namespace: 'billing' } });
    expect(assess([resourceMetric('web', 'cpu')], otherNamespace).observations[0]).toMatchObject({
      code: 'inventory-mismatch',
    });
    expect(assess([resourceMetric('web', 'cpu')], inventory(), {}).observations[0]).toMatchObject({
      code: 'workload-unresolved',
    });
  });

  it('validates target type, resource, utilization bounds and container name', () => {
    const invalid = [
      resourceMetric('', 'cpu'),
      resourceMetric('web', 'storage'),
      resourceMetric('web', 'cpu', 0),
      resourceMetric('web', 'cpu', 2147483648),
      {
        ...resourceMetric('web', 'cpu'),
        containerResource: {
          ...resourceMetric('web', 'cpu').containerResource,
          target: { type: 'AverageValue', averageValue: '1' },
        },
      },
    ];
    expect(assess(invalid).observations.map((o) => o.code)).toEqual([
      'invalid-container-target',
      'invalid-container-target',
      'invalid-container-target',
      'invalid-container-target',
      'invalid-container-target',
    ]);
  });

  it('ignores irrelevant Resource metrics and unrelated manifests', () => {
    const result = assess([
      {
        type: 'Resource',
        resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 } },
      },
    ]);
    expect(result.observations).toEqual([]);
    expect(
      assessHpaContainerTargets({
        headSha,
        changes: [{ file: 'svc.yaml', manifest: { apiVersion: 'v1', kind: 'Service' } }],
        inventory: inventory(),
      }).observations,
    ).toEqual([]);
  });

  it('retains baseline input bounds and rejects malformed or oversized input', () => {
    expect(() =>
      assessHpaContainerTargets({ headSha: 'bad', changes: [], inventory: inventory() }),
    ).toThrow();
    expect(() =>
      assessHpaContainerTargets({
        headSha,
        changes: Array.from({ length: 101 }, () => ({ file: 'x', manifest: {} })),
        inventory: inventory(),
      }),
    ).toThrow();
  });
});
