import { describe, expect, it } from 'vitest';
import {
  detectHelmServiceSelectorBroadening,
  type HelmSelectorBroadeningService,
  type HelmSelectorBroadeningWorkload,
} from '../src/helm-service-selector-broadening.js';

const service = (
  options: {
    name?: string;
    namespace?: string;
    omitNamespace?: boolean;
    type?: 'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName';
    selector?: Record<string, string>;
    path?: string;
    documentIndex?: number;
  } = {},
): HelmSelectorBroadeningService => ({
  path: options.path ?? 'templates/services.yaml',
  resource: {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'v1',
    kind: 'Service',
    name: options.name ?? 'api',
    ...(options.omitNamespace ? {} : { namespace: options.namespace ?? 'blue' }),
  },
  ...(options.type !== undefined ? { type: options.type } : {}),
  selector: options.selector ?? { app: 'api', tier: 'web' },
});

const workload = (options: {
  name: string;
  kind?: 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'ReplicaSet';
  namespace?: string;
  omitNamespace?: boolean;
  labels?: Record<string, string>;
  path?: string;
  documentIndex?: number;
}): HelmSelectorBroadeningWorkload => ({
  path: options.path ?? 'templates/workloads.yaml',
  resource: {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'apps/v1',
    kind: options.kind ?? 'Deployment',
    name: options.name,
    ...(options.omitNamespace ? {} : { namespace: options.namespace ?? 'blue' }),
  },
  templateLabels: options.labels ?? { app: 'api', tier: 'web' },
});

const snapshot = (
  overrides: {
    completeness?: 'complete' | 'incomplete' | 'failed';
    effectiveNamespace?: string;
    services?: readonly HelmSelectorBroadeningService[];
    workloads?: readonly HelmSelectorBroadeningWorkload[];
  } = {},
) => ({
  completeness: overrides.completeness ?? ('complete' as const),
  effectiveNamespace: overrides.effectiveNamespace ?? 'blue',
  services: overrides.services ?? [service()],
  workloads: overrides.workloads ?? [workload({ name: 'api-web' })],
});

describe('Helm Service selector broadening', () => {
  it('detects broadening when one selector key is removed and an unrelated template starts matching', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [service({ selector: { app: 'api', tier: 'web' } })],
        workloads: [
          workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api', tier: 'web' } }),
          workload({
            name: 'api-worker',
            documentIndex: 1,
            labels: { app: 'api', tier: 'worker' },
          }),
        ],
      }),
      after: snapshot({
        services: [service({ selector: { app: 'api' } })],
        workloads: [
          workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api', tier: 'web' } }),
          workload({
            name: 'api-worker',
            documentIndex: 1,
            labels: { app: 'api', tier: 'worker' },
          }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'service-selector-broadened',
      service: {
        name: 'api',
        namespace: 'blue',
        beforeSource: { path: 'templates/services.yaml', resource: { documentIndex: 0 } },
        afterSource: { path: 'templates/services.yaml', resource: { documentIndex: 0 } },
      },
      selectorChanged: true,
      selectorDelta: {
        removed: { tier: 'web' },
        added: {},
        changed: {},
      },
      evidenceLevel: 'static_tool',
    });
    expect(result.findings[0]?.retainedWorkloads).toEqual([
      expect.objectContaining({
        kind: 'Deployment',
        name: 'api-web',
        namespace: 'blue',
        labelsChanged: false,
      }),
    ]);
    expect(result.findings[0]?.newlyMatchedWorkloads).toEqual([
      expect.objectContaining({
        kind: 'Deployment',
        name: 'api-worker',
        namespace: 'blue',
        isNewWorkload: false,
        labelsChanged: false,
      }),
    ]);
  });

  it('detects broadening caused by a workload label edit with an unchanged Service', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [service({ selector: { app: 'api' } })],
        workloads: [
          workload({ name: 'api', documentIndex: 0, labels: { app: 'api' } }),
          workload({ name: 'worker', documentIndex: 1, labels: { app: 'worker' } }),
        ],
      }),
      after: snapshot({
        services: [service({ selector: { app: 'api' } })],
        workloads: [
          workload({ name: 'api', documentIndex: 0, labels: { app: 'api' } }),
          workload({ name: 'worker', documentIndex: 1, labels: { app: 'api' } }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'service-selector-broadened',
      selectorChanged: false,
      selectorDelta: { removed: {}, added: {}, changed: {} },
    });
    expect(result.findings[0]?.retainedWorkloads.map((w) => w.name)).toEqual(['api']);
    expect(result.findings[0]?.newlyMatchedWorkloads).toEqual([
      expect.objectContaining({
        name: 'worker',
        isNewWorkload: false,
        labelsChanged: true,
        labelDelta: {
          removed: {},
          added: {},
          changed: { app: { before: 'worker', after: 'api' } },
        },
        beforeSource: expect.objectContaining({
          path: 'templates/workloads.yaml',
          resource: expect.objectContaining({ name: 'worker', documentIndex: 1 }),
        }),
        afterSource: expect.objectContaining({
          path: 'templates/workloads.yaml',
          resource: expect.objectContaining({ name: 'worker', documentIndex: 1 }),
        }),
      }),
    ]);
  });

  it('isolates matches by namespace and applies the effective namespace when omitted', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [service({ omitNamespace: true, selector: { app: 'api', tier: 'web' } })],
        workloads: [
          workload({ name: 'api-web', omitNamespace: true, labels: { app: 'api', tier: 'web' } }),
          workload({
            name: 'other-ns-worker',
            namespace: 'green',
            documentIndex: 1,
            labels: { app: 'api', tier: 'worker' },
          }),
        ],
      }),
      after: snapshot({
        services: [service({ omitNamespace: true, selector: { app: 'api' } })],
        workloads: [
          workload({ name: 'api-web', omitNamespace: true, labels: { app: 'api', tier: 'web' } }),
          workload({
            name: 'other-ns-worker',
            namespace: 'green',
            documentIndex: 1,
            labels: { app: 'api', tier: 'worker' },
          }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('produces identical deterministic diagnostics when services and workloads are reordered', () => {
    const servicesBefore = [
      service({ name: 'alpha', namespace: 'blue', documentIndex: 0, selector: { a: '1', b: '2' } }),
      service({ name: 'beta', namespace: 'green', documentIndex: 1, selector: { a: '1', b: '2' } }),
    ];
    const servicesAfter = [
      service({ name: 'alpha', namespace: 'blue', documentIndex: 0, selector: { a: '1' } }),
      service({ name: 'beta', namespace: 'green', documentIndex: 1, selector: { a: '1' } }),
    ];
    const workloads = [
      workload({ name: 'w1', namespace: 'blue', documentIndex: 0, labels: { a: '1', b: '2' } }),
      workload({ name: 'w2', namespace: 'blue', documentIndex: 1, labels: { a: '1', b: '3' } }),
      workload({ name: 'w3', namespace: 'green', documentIndex: 2, labels: { a: '1', b: '2' } }),
      workload({ name: 'w4', namespace: 'green', documentIndex: 3, labels: { a: '1', b: '4' } }),
    ];

    const forward = detectHelmServiceSelectorBroadening({
      before: snapshot({ services: servicesBefore, workloads }),
      after: snapshot({ services: servicesAfter, workloads }),
    });
    const reversed = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [...servicesBefore].reverse(),
        workloads: [...workloads].reverse(),
      }),
      after: snapshot({
        services: [...servicesAfter].reverse(),
        workloads: [...workloads].reverse(),
      }),
    });

    expect(reversed).toEqual(forward);
    expect(forward.findings.map((f) => `${f.service.namespace}/${f.service.name}`)).toEqual([
      'blue/alpha',
      'green/beta',
    ]);
  });

  it('ignores selectorless and ExternalName services even if selector keys are present', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [
          service({ name: 'selectorless', documentIndex: 0, selector: {} }),
          service({
            name: 'external',
            documentIndex: 1,
            type: 'ExternalName',
            selector: { app: 'api', tier: 'web' },
          }),
        ],
        workloads: [
          workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api', tier: 'web' } }),
          workload({ name: 'api-worker', documentIndex: 1, labels: { app: 'api' } }),
        ],
      }),
      after: snapshot({
        services: [
          service({ name: 'selectorless', documentIndex: 0, selector: {} }),
          service({
            name: 'external',
            documentIndex: 1,
            type: 'ExternalName',
            selector: { app: 'api' },
          }),
        ],
        workloads: [
          workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api', tier: 'web' } }),
          workload({ name: 'api-worker', documentIndex: 1, labels: { app: 'api' } }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('does not report broadening when all previous matches are replaced', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [service({ selector: { app: 'old' } })],
        workloads: [
          workload({ name: 'old-app', documentIndex: 0, labels: { app: 'old' } }),
          workload({ name: 'new-app', documentIndex: 1, labels: { app: 'new' } }),
        ],
      }),
      after: snapshot({
        services: [service({ selector: { app: 'new' } })],
        workloads: [
          workload({ name: 'old-app', documentIndex: 0, labels: { app: 'old' } }),
          workload({ name: 'new-app', documentIndex: 1, labels: { app: 'new' } }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('does not report broadening for purely new Services', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [],
        workloads: [
          workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api' } }),
          workload({ name: 'api-worker', documentIndex: 1, labels: { app: 'api' } }),
        ],
      }),
      after: snapshot({
        services: [service({ name: 'brand-new', selector: { app: 'api' } })],
        workloads: [
          workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api' } }),
          workload({ name: 'api-worker', documentIndex: 1, labels: { app: 'api' } }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('returns inconclusive when either render is incomplete or failed', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = detectHelmServiceSelectorBroadening({
        before: snapshot({ completeness }),
        after: snapshot({ completeness: 'complete' }),
      });

      expect(result.status).toBe('inconclusive');
      expect(result.findings).toEqual([]);
      expect(result.evidenceCeiling).toBe('static_tool');
      expect(result.diagnostics).toEqual([
        {
          code: 'render-unavailable',
          beforeCompleteness: completeness,
          afterCompleteness: 'complete',
          evidenceLevel: 'static_tool',
        },
      ]);
    }
  });

  it('returns inconclusive when effective namespaces differ between before and after', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({ effectiveNamespace: 'blue' }),
      after: snapshot({ effectiveNamespace: 'green' }),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'effective-namespace-mismatch',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports newly added workloads that match an existing Service selector', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [service({ selector: { app: 'api' } })],
        workloads: [workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api' } })],
      }),
      after: snapshot({
        services: [service({ selector: { app: 'api' } })],
        workloads: [
          workload({ name: 'api-web', documentIndex: 0, labels: { app: 'api' } }),
          workload({
            name: 'api-sidecar',
            kind: 'StatefulSet',
            documentIndex: 1,
            labels: { app: 'api' },
          }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.newlyMatchedWorkloads).toEqual([
      expect.objectContaining({
        kind: 'StatefulSet',
        name: 'api-sidecar',
        namespace: 'blue',
        isNewWorkload: true,
        labelsChanged: false,
      }),
    ]);
    expect(result.findings[0]?.newlyMatchedWorkloads[0]?.beforeSource).toBeUndefined();
  });

  it('rejects duplicate resource identities and invalid input', () => {
    expect(() =>
      detectHelmServiceSelectorBroadening({
        before: snapshot({
          services: [service({ documentIndex: 0 }), service({ documentIndex: 1 })],
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectHelmServiceSelectorBroadening({
        before: snapshot({ effectiveNamespace: '../bad' }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');
  });

  it('does not treat inherited object properties as matching template labels', () => {
    const result = detectHelmServiceSelectorBroadening({
      before: snapshot({
        services: [service({ selector: { app: 'api' } })],
        workloads: [workload({ name: 'api', labels: { app: 'api' } })],
      }),
      after: snapshot({
        services: [service({ selector: { constructor: 'nope' } })],
        workloads: [workload({ name: 'api', labels: { app: 'api' } })],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });
});
