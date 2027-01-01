import { describe, expect, it } from 'vitest';
import {
  HELM_INIT_RESOURCE_PEAK_LIMITS,
  compareHelmInitResourcePeaks,
  type HelmInitResourcePeakInput,
  type HelmWorkloadResourceObservation,
} from '../src/helm-init-resource-peak.js';

const chart = { name: 'payments-api', version: '1.2.3' };

const workload = (
  name: string,
  overrides: Partial<HelmWorkloadResourceObservation> = {},
): HelmWorkloadResourceObservation => ({
  workload: {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    name,
    namespace: 'default',
  },
  source: {
    templatePath: `templates/${name}.yaml`,
    documentIndex: 0,
  },
  containers: [],
  ...overrides,
});

const inputOf = (
  beforeWorkloads: readonly HelmWorkloadResourceObservation[],
  afterWorkloads: readonly HelmWorkloadResourceObservation[],
  overrides: {
    readonly beforeCompleteness?: 'complete' | 'incomplete' | 'failed';
    readonly afterCompleteness?: 'complete' | 'incomplete' | 'failed';
  } = {},
): HelmInitResourcePeakInput => ({
  before: {
    chart,
    renderRevision: 'rev-1',
    completeness: overrides.beforeCompleteness ?? 'complete',
    workloads: beforeWorkloads,
  },
  after: {
    chart,
    renderRevision: 'rev-2',
    completeness: overrides.afterCompleteness ?? 'complete',
    workloads: afterWorkloads,
  },
});

describe('compareHelmInitResourcePeaks', () => {
  it('identifies contributing init containers when an init edit raises the peak despite unchanged regular containers', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('api', {
            containers: [
              { name: 'app', requests: { cpu: '400m', memory: '512Mi' } },
              { name: 'proxy', requests: { cpu: '100m', memory: '128Mi' } },
            ],
            initContainers: [
              { name: 'migrate', requests: { cpu: '300m', memory: '256Mi' } },
              { name: 'warm', requests: { cpu: '200m', memory: '128Mi' } },
            ],
          }),
        ],
        [
          workload('api', {
            containers: [
              { name: 'app', requests: { cpu: '400m', memory: '512Mi' } },
              { name: 'proxy', requests: { cpu: '100m', memory: '128Mi' } },
            ],
            initContainers: [
              { name: 'migrate', requests: { cpu: '900m', memory: '256Mi' } },
              { name: 'warm', requests: { cpu: '900m', memory: '128Mi' } },
            ],
          }),
        ],
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toHaveLength(1);

    const finding = result.findings[0];
    expect(finding).toMatchObject({
      code: 'init-peak-raised',
      evidenceLevel: 'static_tool',
      resource: 'cpu',
      beforePeak: '500m',
      afterPeak: '900m',
      delta: '400m',
      beforeRegularSum: '500m',
      afterRegularSum: '500m',
      beforeInitMax: '300m',
      afterInitMax: '900m',
      beforeLeader: 'regular',
      afterLeader: 'init',
      regularContainersUnchanged: true,
    });
    expect(finding?.afterContributors).toEqual([
      { kind: 'initContainer', name: 'migrate', request: '900m' },
      { kind: 'initContainer', name: 'warm', request: '900m' },
    ]);
  });

  it('computes CPU and memory peaks independently with distinct leaders', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('worker', {
            containers: [
              { name: 'main', requests: { cpu: '500m', memory: '1Gi' } },
              { name: 'metrics', requests: { cpu: '100m', memory: '256Mi' } },
            ],
            initContainers: [
              { name: 'cpu-heavy-init', requests: { cpu: '1200m', memory: '128Mi' } },
              { name: 'mem-light-init', requests: { cpu: '200m', memory: '512Mi' } },
            ],
          }),
        ],
        [
          workload('worker', {
            containers: [
              { name: 'main', requests: { cpu: '500m', memory: '1Gi' } },
              { name: 'metrics', requests: { cpu: '100m', memory: '256Mi' } },
            ],
            initContainers: [
              { name: 'cpu-heavy-init', requests: { cpu: '1200m', memory: '128Mi' } },
              { name: 'mem-light-init', requests: { cpu: '200m', memory: '512Mi' } },
            ],
          }),
        ],
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);

    const assessment = result.workloads[0]?.after;
    expect(assessment?.cpu).toMatchObject({
      status: 'complete',
      regularSum: '600m',
      initMax: '1200m',
      effectivePeak: '1200m',
      leader: 'init',
      contributors: [{ kind: 'initContainer', name: 'cpu-heavy-init', request: '1200m' }],
    });
    expect(assessment?.memory).toMatchObject({
      status: 'complete',
      regularSum: '1342177280',
      initMax: '536870912',
      effectivePeak: '1342177280',
      leader: 'regular',
      contributors: [
        { kind: 'container', name: 'main', request: '1073741824' },
        { kind: 'container', name: 'metrics', request: '268435456' },
      ],
    });
  });

  it('handles equal regular and init totals as a tie', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('tied', {
            containers: [
              { name: 'app', requests: { cpu: '300m', memory: '256Mi' } },
              { name: 'sidecar', requests: { cpu: '200m', memory: '256Mi' } },
            ],
            initContainers: [{ name: 'setup', requests: { cpu: '500m', memory: '512Mi' } }],
          }),
        ],
        [
          workload('tied', {
            containers: [
              { name: 'app', requests: { cpu: '300m', memory: '256Mi' } },
              { name: 'sidecar', requests: { cpu: '200m', memory: '256Mi' } },
            ],
            initContainers: [{ name: 'setup', requests: { cpu: '0.5', memory: '0.5Gi' } }],
          }),
        ],
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.workloads[0]?.before?.cpu).toMatchObject({ status: 'complete', leader: 'tie' });
    expect(result.workloads[0]?.before?.memory).toMatchObject({
      status: 'complete',
      leader: 'tie',
    });
    expect(result.workloads[0]?.after?.cpu).toMatchObject({
      status: 'complete',
      effectivePeak: '500m',
      contributors: [
        { kind: 'container', name: 'app', request: '300m' },
        { kind: 'container', name: 'sidecar', request: '200m' },
        { kind: 'initContainer', name: 'setup', request: '500m' },
      ],
    });
    expect(result.workloads[0]?.after?.memory).toMatchObject({
      status: 'complete',
      effectivePeak: '536870912',
    });
  });

  it('normalizes equivalent CPU and memory units without false diffs and distinguishes SI vs binary memory', () => {
    const equivalent = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('units', {
            containers: [{ name: 'app', requests: { cpu: '1', memory: '1Gi' } }],
            initContainers: [{ name: 'init', requests: { cpu: '500m', memory: '512Mi' } }],
          }),
        ],
        [
          workload('units', {
            containers: [{ name: 'app', requests: { cpu: '1000m', memory: '1024Mi' } }],
            initContainers: [{ name: 'init', requests: { cpu: '0.5', memory: '536870912' } }],
          }),
        ],
      ),
    );

    expect(equivalent.status).toBe('complete');
    expect(equivalent.findings).toEqual([]);
    expect(equivalent.workloads[0]?.before?.cpu).toMatchObject({
      status: 'complete',
      effectivePeak: '1000m',
    });
    expect(equivalent.workloads[0]?.after?.cpu).toMatchObject({
      status: 'complete',
      effectivePeak: '1000m',
    });
    expect(equivalent.workloads[0]?.before?.memory).toMatchObject({
      status: 'complete',
      effectivePeak: '1073741824',
    });
    expect(equivalent.workloads[0]?.after?.memory).toMatchObject({
      status: 'complete',
      effectivePeak: '1073741824',
    });

    const siVsBinary = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('mem-diff', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '1000M' } }],
            initContainers: [{ name: 'init', requests: { cpu: '100m', memory: '1G' } }],
          }),
        ],
        [
          workload('mem-diff', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '1000M' } }],
            initContainers: [{ name: 'init', requests: { cpu: '100m', memory: '1Gi' } }],
          }),
        ],
      ),
    );

    expect(siVsBinary.status).toBe('complete');
    expect(siVsBinary.findings).toHaveLength(1);
    expect(siVsBinary.findings[0]).toMatchObject({
      code: 'init-peak-raised',
      resource: 'memory',
      beforePeak: '1000000000',
      afterPeak: '1073741824',
      delta: '73741824',
      beforeLeader: 'tie',
      afterLeader: 'init',
    });
  });

  it('compares multiple workloads independently in deterministic order', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('beta', {
            containers: [{ name: 'app', requests: { cpu: '250m', memory: '256Mi' } }],
          }),
          workload('alpha', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '512Mi' } }],
          }),
        ],
        [
          workload('alpha', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '512Mi' } }],
            initContainers: [{ name: 'seed', requests: { cpu: '750m', memory: '256Mi' } }],
          }),
          workload('beta', {
            containers: [{ name: 'app', requests: { cpu: '250m', memory: '256Mi' } }],
          }),
        ],
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.workloads.map((entry) => entry.workload.name)).toEqual(['alpha', 'beta']);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.workload.name).toBe('alpha');
    expect(result.findings[0]?.code).toBe('init-peak-raised');
  });

  it('keeps workloads with incomplete explicit requests inconclusive without defaulting to zero', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('partial', {
            containers: [{ name: 'app', requests: { cpu: '500m' } }],
            initContainers: [{ name: 'init', requests: { cpu: '200m', memory: '1Gi' } }],
          }),
        ],
        [
          workload('partial', {
            containers: [{ name: 'app', requests: { cpu: '500m' } }],
            initContainers: [{ name: 'init', requests: { cpu: '800m', memory: '1Gi' } }],
          }),
        ],
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.workloads[0]?.after?.cpu.status).toBe('complete');
    expect(result.workloads[0]?.after?.memory.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'incomplete-requests',
        evidenceLevel: 'static_tool',
        resource: 'memory',
        container: { kind: 'container', name: 'app' },
      }),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.resource).toBe('cpu');
  });

  it('marks restartable init containers outside the supported subset as inconclusive', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('sidecar', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '512Mi' } }],
            initContainers: [
              {
                name: 'envoy',
                restartPolicy: 'Always',
                requests: { cpu: '100m', memory: '128Mi' },
              },
            ],
          }),
        ],
        [
          workload('sidecar', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '512Mi' } }],
            initContainers: [
              {
                name: 'envoy',
                restartPolicy: 'Always',
                requests: { cpu: '900m', memory: '1Gi' },
              },
            ],
          }),
        ],
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.workloads[0]?.after?.cpu.status).toBe('inconclusive');
    expect(result.workloads[0]?.after?.memory.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'restartable-init-unsupported',
        evidenceLevel: 'static_tool',
        container: { kind: 'initContainer', name: 'envoy' },
      }),
    );
  });

  it('returns inconclusive with render-unavailable when either render is incomplete or failed', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('api', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '512Mi' } }],
          }),
        ],
        [
          workload('api', {
            containers: [{ name: 'app', requests: { cpu: '500m', memory: '512Mi' } }],
            initContainers: [{ name: 'migrate', requests: { cpu: '1', memory: '1Gi' } }],
          }),
        ],
        { afterCompleteness: 'incomplete' },
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        revision: 'after',
        completeness: 'incomplete',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects forbidden overhead/limit/content keys, invalid quantities, and oversized inputs', () => {
    const withOverhead = {
      ...workload('bad', {
        containers: [{ name: 'app', requests: { cpu: '500m', memory: '512Mi' } }],
      }),
      overhead: { cpu: '100m' },
    } as unknown as HelmWorkloadResourceObservation;

    expect(() => compareHelmInitResourcePeaks(inputOf([withOverhead], []))).toThrow(
      'invalid normalized input',
    );

    const withLimits = workload('bad-limits', {
      containers: [
        {
          name: 'app',
          requests: { cpu: '500m', memory: '512Mi' },
          limits: { cpu: '1' },
        } as unknown as HelmWorkloadResourceObservation['containers'][number],
      ],
    });

    expect(() => compareHelmInitResourcePeaks(inputOf([withLimits], []))).toThrow(
      'invalid normalized input',
    );

    const badQuantity = workload('bad-qty', {
      containers: [{ name: 'app', requests: { cpu: '-500m', memory: '512Mi' } }],
    });

    expect(() => compareHelmInitResourcePeaks(inputOf([badQuantity], []))).toThrow(
      'invalid normalized input',
    );

    const tooMany = Array.from(
      { length: HELM_INIT_RESOURCE_PEAK_LIMITS.maxWorkloads + 1 },
      (_, i) =>
        workload(`w-${i}`, {
          containers: [{ name: 'app', requests: { cpu: '100m', memory: '128Mi' } }],
        }),
    );

    expect(() => compareHelmInitResourcePeaks(inputOf(tooMany, []))).toThrow(
      'invalid normalized input',
    );
  });

  it('emits no scheduling prediction fields and caps output at static_tool', () => {
    const result = compareHelmInitResourcePeaks(
      inputOf(
        [
          workload('api', {
            containers: [{ name: 'app', requests: { cpu: '250m', memory: '256Mi' } }],
          }),
        ],
        [
          workload('api', {
            containers: [{ name: 'app', requests: { cpu: '250m', memory: '256Mi' } }],
            initContainers: [{ name: 'migrate', requests: { cpu: '500m', memory: '512Mi' } }],
          }),
        ],
      ),
    );

    const serialized = JSON.stringify(result);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(serialized).not.toMatch(/willSchedule|fitsNode|nodeCapacity|schedulable/i);
  });
});
