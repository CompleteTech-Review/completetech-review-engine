import { describe, expect, it } from 'vitest';
import {
  compareHpaMetricSourceLoss,
  HPA_METRIC_SOURCE_LOSS_VERSION,
  type HpaMetricManifestChange,
} from '../src/hpa-metric-source-loss.js';

const BASE_SHA = '1111111111111111111111111111111111111111';
const HEAD_SHA = '2222222222222222222222222222222222222222';

const cpuMetric = (averageUtilization = 70) => ({
  type: 'Resource',
  resource: {
    name: 'cpu',
    target: { type: 'Utilization', averageUtilization },
  },
});

const memoryMetric = (averageValue = '512Mi') => ({
  type: 'Resource',
  resource: {
    name: 'memory',
    target: { type: 'AverageValue', averageValue },
  },
});

const hpa = (
  patch: {
    apiVersion?: unknown;
    kind?: unknown;
    namespace?: unknown;
    name?: unknown;
    target?: Record<string, unknown> | null;
    metrics?: unknown;
    omitMetrics?: boolean;
  } = {},
) => {
  const metadata: Record<string, unknown> = {};
  if ('namespace' in patch) metadata.namespace = patch.namespace;
  else metadata.namespace = 'prod';
  if ('name' in patch) metadata.name = patch.name;
  else metadata.name = 'api';

  const spec: Record<string, unknown> = {};
  if (patch.target !== null) {
    spec.scaleTargetRef = patch.target ?? {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      name: 'api',
    };
  }
  if (!patch.omitMetrics) {
    spec.metrics = 'metrics' in patch ? patch.metrics : [cpuMetric()];
  }

  return {
    apiVersion: 'apiVersion' in patch ? patch.apiVersion : 'autoscaling/v2',
    kind: 'kind' in patch ? patch.kind : 'HorizontalPodAutoscaler',
    metadata,
    spec,
  };
};

const change = (
  manifest: unknown,
  file = 'deploy/hpa.yaml',
  line = 4,
): HpaMetricManifestChange => ({
  file,
  line,
  manifest,
});

const compare = (base: HpaMetricManifestChange[], head: HpaMetricManifestChange[]) =>
  compareHpaMetricSourceLoss({
    base: { sha: BASE_SHA, changes: base },
    head: { sha: HEAD_SHA, changes: head },
  });

describe('compareHpaMetricSourceLoss', () => {
  it('reports removed memory metric when CPU plus memory drops to CPU alone', () => {
    const result = compare(
      [change(hpa({ metrics: [cpuMetric(70), memoryMetric('512Mi')] }))],
      [change(hpa({ metrics: [cpuMetric(70)] }), 'deploy/api-hpa.yaml', 12)],
    );

    expect(result.validatorVersion).toBe(HPA_METRIC_SOURCE_LOSS_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'metric-source-removed',
        namespace: 'prod',
        name: 'api',
        file: 'deploy/api-hpa.yaml',
        line: 12,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        metricIndex: 1,
        source: { type: 'Resource', name: 'memory' },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('keeps target value adjustments separate from metric removal', () => {
    const result = compare(
      [change(hpa({ metrics: [cpuMetric(70), memoryMetric('512Mi')] }))],
      [
        change(
          hpa({
            metrics: [
              cpuMetric(85),
              {
                type: 'Resource',
                resource: {
                  name: 'memory',
                  target: { type: 'Utilization', averageUtilization: 75 },
                },
              },
            ],
          }),
        ),
      ],
    );

    expect(result.observations).toEqual([]);
  });

  it('distinguishes same-name ContainerResource signals on distinct containers', () => {
    const appCpu = {
      type: 'ContainerResource',
      containerResource: {
        name: 'cpu',
        container: 'app',
        target: { type: 'Utilization', averageUtilization: 60 },
      },
    };
    const sidecarCpu = {
      type: 'ContainerResource',
      containerResource: {
        name: 'cpu',
        container: 'sidecar',
        target: { type: 'Utilization', averageUtilization: 60 },
      },
    };

    const result = compare(
      [change(hpa({ metrics: [appCpu, sidecarCpu] }))],
      [change(hpa({ metrics: [appCpu] }))],
    );

    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'metric-source-removed',
        metricIndex: 1,
        source: { type: 'ContainerResource', name: 'cpu', container: 'sidecar' },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('treats matchLabels selector order as identical for Pods, Object and External metrics', () => {
    const podsBase = {
      type: 'Pods',
      pods: {
        metric: { name: 'http_requests', selector: { matchLabels: { b: '2', a: '1' } } },
        target: { type: 'AverageValue', averageValue: '100' },
      },
    };
    const podsHead = {
      type: 'Pods',
      pods: {
        metric: { name: 'http_requests', selector: { matchLabels: { a: '1', b: '2' } } },
        target: { type: 'AverageValue', averageValue: '200' },
      },
    };
    const objectBase = {
      type: 'Object',
      object: {
        describedObject: { apiVersion: 'v1', kind: 'Service', name: 'ingress' },
        metric: { name: 'requests_per_second', selector: { matchLabels: { z: '9', a: '0' } } },
        target: { type: 'Value', value: '1k' },
      },
    };
    const objectHead = {
      type: 'Object',
      object: {
        describedObject: { apiVersion: 'v1', kind: 'Service', name: 'ingress' },
        metric: { name: 'requests_per_second', selector: { matchLabels: { a: '0', z: '9' } } },
        target: { type: 'Value', value: '2k' },
      },
    };
    const externalBase = {
      type: 'External',
      external: {
        metric: { name: 'queue_depth', selector: { matchLabels: { queue: 'jobs', env: 'prod' } } },
        target: { type: 'AverageValue', averageValue: '30' },
      },
    };
    const externalHead = {
      type: 'External',
      external: {
        metric: { name: 'queue_depth', selector: { matchLabels: { env: 'prod', queue: 'jobs' } } },
        target: { type: 'AverageValue', averageValue: '50' },
      },
    };

    expect(
      compare(
        [change(hpa({ metrics: [podsBase, objectBase, externalBase] }))],
        [change(hpa({ metrics: [externalHead, podsHead, objectHead] }))],
      ).observations,
    ).toEqual([]);
  });

  it('reports removed Object metrics when describedObject or selector labels differ', () => {
    const objectA = {
      type: 'Object',
      object: {
        describedObject: { apiVersion: 'v1', kind: 'Service', name: 'svc-a' },
        metric: { name: 'rps', selector: { matchLabels: { tier: 'edge' } } },
        target: { type: 'Value', value: '100' },
      },
    };
    const objectB = {
      type: 'Object',
      object: {
        describedObject: { apiVersion: 'v1', kind: 'Service', name: 'svc-b' },
        metric: { name: 'rps', selector: { matchLabels: { tier: 'edge' } } },
        target: { type: 'Value', value: '100' },
      },
    };

    const result = compare(
      [change(hpa({ metrics: [objectA] }))],
      [change(hpa({ metrics: [objectB] }))],
    );

    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'metric-source-removed',
        source: {
          type: 'Object',
          name: 'rps',
          describedObject: { apiVersion: 'v1', kind: 'Service', name: 'svc-a' },
          matchLabels: [['tier', 'edge']],
        },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('does not compare controllers in different namespaces', () => {
    const result = compare(
      [
        change(
          hpa({ namespace: 'team-a', name: 'worker', metrics: [cpuMetric(), memoryMetric()] }),
        ),
      ],
      [change(hpa({ namespace: 'team-b', name: 'worker', metrics: [cpuMetric()] }))],
    );

    expect(result.observations).toEqual([]);
  });

  it('suppresses metric comparison when scaleTargetRef is renamed or invalid', () => {
    const renamed = compare(
      [
        change(
          hpa({
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v1' },
            metrics: [cpuMetric(), memoryMetric()],
          }),
        ),
      ],
      [
        change(
          hpa({
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v2' },
            metrics: [cpuMetric()],
          }),
        ),
      ],
    );
    expect(renamed.observations).toEqual([
      expect.objectContaining({
        code: 'target-changed',
        namespace: 'prod',
        name: 'api',
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const invalidTarget = compare(
      [change(hpa({ target: null, metrics: [cpuMetric(), memoryMetric()] }))],
      [change(hpa({ metrics: [cpuMetric()] }))],
    );
    expect(invalidTarget.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'invalid-target',
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('flags duplicate controllers in either revision and suppresses metric comparison', () => {
    const duplicateHead = compare(
      [change(hpa({ metrics: [cpuMetric(), memoryMetric()] }))],
      [
        change(hpa({ metrics: [cpuMetric()] }), 'a.yaml', 1),
        change(hpa({ metrics: [cpuMetric()] }), 'b.yaml', 1),
      ],
    );
    expect(duplicateHead.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'duplicate-object',
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const duplicateBase = compare(
      [
        change(hpa({ metrics: [cpuMetric(), memoryMetric()] }), 'a.yaml', 1),
        change(hpa({ metrics: [cpuMetric()] }), 'b.yaml', 1),
      ],
      [change(hpa({ metrics: [cpuMetric()] }))],
    );
    expect(duplicateBase.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'duplicate-object',
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('marks omitted, null and empty metrics lists uncertain without assuming defaults', () => {
    for (const metricsPatch of [
      { omitMetrics: true },
      { metrics: null },
      { metrics: [] },
    ] as const) {
      const result = compare(
        [change(hpa({ metrics: [cpuMetric(), memoryMetric()] }))],
        [change(hpa(metricsPatch))],
      );
      expect(result.observations).toEqual([
        expect.objectContaining({
          code: 'inconclusive',
          reason: 'metrics-omitted',
          evidenceLevel: 'model_inferred',
        }),
      ]);
    }
  });

  it('marks unsupported selector expressions inconclusive and suppresses false removal on head', () => {
    const baseMetric = {
      type: 'Pods',
      pods: {
        metric: { name: 'http_requests', selector: { matchLabels: { app: 'api' } } },
        target: { type: 'AverageValue', averageValue: '100' },
      },
    };
    const headExpr = {
      type: 'Pods',
      pods: {
        metric: {
          name: 'http_requests',
          selector: {
            matchExpressions: [{ key: 'app', operator: 'In', values: ['api'] }],
          },
        },
        target: { type: 'AverageValue', averageValue: '100' },
      },
    };

    const result = compare(
      [change(hpa({ metrics: [baseMetric] }))],
      [change(hpa({ metrics: [headExpr] }))],
    );

    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'unsupported-selector',
        metricIndex: 0,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('reports invalid metrics, unsupported types, invalid identities and limit exceeded', () => {
    expect(
      compare([change(hpa({ metrics: 'not-an-array' }))], [change(hpa({ metrics: [cpuMetric()] }))])
        .observations,
    ).toEqual([expect.objectContaining({ code: 'inconclusive', reason: 'invalid-metrics' })]);

    const overLimit = Array.from({ length: 101 }, (_, i) => ({
      type: 'External',
      external: {
        metric: { name: `metric_${i}` },
        target: { type: 'AverageValue', averageValue: '1' },
      },
    }));
    expect(
      compare([change(hpa({ metrics: [cpuMetric()] }))], [change(hpa({ metrics: overLimit }))])
        .observations,
    ).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'metrics-limit-exceeded' }),
    ]);

    expect(
      compare(
        [change(hpa({ metrics: [cpuMetric()] }))],
        [change(hpa({ metrics: [{ type: 'CustomFuture' }] }))],
      ).observations,
    ).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'unsupported-metric-type',
        metricIndex: 0,
      }),
    ]);

    expect(
      compare(
        [change(hpa({ metrics: [cpuMetric()] }))],
        [
          change(
            hpa({ metrics: [{ type: 'ContainerResource', containerResource: { name: 'cpu' } }] }),
          ),
        ],
      ).observations,
    ).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'invalid-metric-identity',
        metricIndex: 0,
      }),
    ]);
  });

  it('ignores non-autoscaling/v2 objects and flags missing identity on head', () => {
    expect(
      compare(
        [change(hpa({ apiVersion: 'autoscaling/v1', metrics: [cpuMetric(), memoryMetric()] }))],
        [change(hpa({ apiVersion: 'autoscaling/v1', metrics: [cpuMetric()] }))],
      ).observations,
    ).toEqual([]);

    expect(compare([], [change(hpa({ namespace: '  ' }))]).observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'missing-identity',
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('rejects malformed or oversized inputs without side effects', () => {
    expect(() =>
      compareHpaMetricSourceLoss({
        base: { sha: 'bad', changes: [] },
        head: { sha: HEAD_SHA, changes: [] },
      }),
    ).toThrow('invalid HPA metric source loss input');

    expect(() =>
      compare(
        Array.from({ length: 101 }, (_, i) => change(hpa(), `f${i}.yaml`)),
        [],
      ),
    ).toThrow('invalid HPA metric source loss input');

    expect(() => compare([change(hpa(), '   ')], [])).toThrow(
      'invalid HPA metric source loss input',
    );
    expect(() => compare([change(hpa(), 'x'.repeat(1025))], [])).toThrow(
      'invalid HPA metric source loss input',
    );
    expect(() => compare([change(hpa(), 'hpa.yaml', 0)], [])).toThrow(
      'invalid HPA metric source loss input',
    );
  });

  it('returns deterministic ordering, avoids live cluster claims, and does not mutate inputs', () => {
    const base = [
      change(hpa({ namespace: 'z-ns', name: 'svc', metrics: [cpuMetric(), memoryMetric()] })),
      change(hpa({ namespace: 'a-ns', name: 'svc', metrics: [cpuMetric(), memoryMetric()] })),
    ];
    const head = [
      change(hpa({ namespace: 'z-ns', name: 'svc', metrics: [cpuMetric()] })),
      change(hpa({ namespace: 'a-ns', name: 'svc', metrics: [cpuMetric()] })),
    ];
    const snapshot = structuredClone({ base, head });
    const first = compare(base, head);
    const second = compare(base, head);

    expect(second).toEqual(first);
    expect({ base, head }).toEqual(snapshot);
    expect(first.observations.map((o) => `${o.namespace}/${o.name}:${o.code}`)).toEqual([
      'a-ns/svc:metric-source-removed',
      'z-ns/svc:metric-source-removed',
    ]);

    const text = first.observations.map((o) => o.explanation).join(' ');
    expect(text).not.toMatch(/default(?:s)? to|live cluster|deployed|load test|billing/i);
  });
});
