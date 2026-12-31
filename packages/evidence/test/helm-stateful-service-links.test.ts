import { describe, expect, it } from 'vitest';
import {
  checkHelmStatefulServiceLinks,
  type HelmStatefulServiceLinksInput,
} from '../src/helm-stateful-service-links.js';

const chart = { name: 'payments', version: '1.4.0' };

const statefulSet = (documentIndex: number, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});

const service = (documentIndex: number, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Service',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});

const baseInput = (): HelmStatefulServiceLinksInput => ({
  chart,
  renderRevision: 'render-10',
  completeness: 'complete',
  templates: [
    {
      path: 'templates/statefulset.yaml',
      documents: [statefulSet(0, 'db', 'blue')],
    },
    {
      path: 'templates/service.yaml',
      documents: [service(0, 'db-headless', 'blue')],
    },
  ],
  validation: {
    chart,
    renderRevision: 'render-10',
    report: [
      {
        path: 'templates/statefulset.yaml',
        ...statefulSet(0, 'db', 'blue'),
        status: 'valid',
      },
      {
        path: 'templates/service.yaml',
        ...service(0, 'db-headless', 'blue'),
        status: 'valid',
      },
    ],
  },
  observations: {
    chart,
    renderRevision: 'render-10',
    statefulSets: [
      {
        templatePath: 'templates/statefulset.yaml',
        documentIndex: 0,
        serviceName: 'db-headless',
        serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
      },
    ],
    services: [
      {
        templatePath: 'templates/service.yaml',
        documentIndex: 0,
        clusterIP: 'None',
      },
    ],
  },
});

describe('Helm StatefulSet governing Service link check', () => {
  it('resolves a matching headless Service in the same namespace with static_tool evidence', () => {
    const result = checkHelmStatefulServiceLinks(baseInput());
    expect(result.status).toBe('complete');
    expect(result.chart).toEqual(chart);
    expect(result.renderRevision).toBe('render-10');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.links).toEqual([
      {
        status: 'resolved',
        statefulSet: {
          name: 'db',
          namespace: 'blue',
          source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
        },
        serviceName: 'db-headless',
        serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
        matchedServices: [
          {
            source: { templatePath: 'templates/service.yaml', documentIndex: 0 },
            clusterIP: 'None',
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps identical service names isolated across namespaces', () => {
    const result = checkHelmStatefulServiceLinks({
      chart,
      renderRevision: 'render-10',
      completeness: 'complete',
      templates: [
        {
          path: 'templates/workloads.yaml',
          documents: [statefulSet(0, 'db', 'blue'), statefulSet(1, 'db', 'green')],
        },
        {
          path: 'templates/services.yaml',
          documents: [service(0, 'db-headless', 'blue'), service(1, 'db-headless', 'green')],
        },
      ],
      validation: {
        chart,
        renderRevision: 'render-10',
        report: [],
      },
      observations: {
        chart,
        renderRevision: 'render-10',
        statefulSets: [
          {
            templatePath: 'templates/workloads.yaml',
            documentIndex: 0,
            serviceName: 'db-headless',
          },
          {
            templatePath: 'templates/workloads.yaml',
            documentIndex: 1,
            serviceName: 'db-headless',
          },
        ],
        services: [
          { templatePath: 'templates/services.yaml', documentIndex: 0, clusterIP: 'None' },
          { templatePath: 'templates/services.yaml', documentIndex: 1, clusterIP: '10.0.0.5' },
        ],
      },
    });

    expect(result.links.map((link) => [link.statefulSet.namespace, link.status])).toEqual([
      ['blue', 'resolved'],
      ['green', 'non-headless-service'],
    ]);
    expect(result.diagnostics.map((d) => [d.code, d.namespace])).toEqual([
      ['non-headless-governing-service', 'green'],
    ]);
  });

  it('distinguishes chart-owned missing service from external and unconfirmed ownership', () => {
    const result = checkHelmStatefulServiceLinks({
      chart,
      renderRevision: 'render-10',
      completeness: 'complete',
      templates: [
        {
          path: 'templates/sts.yaml',
          documents: [
            statefulSet(0, 'owned-db', 'blue'),
            statefulSet(1, 'external-db', 'blue'),
            statefulSet(2, 'unknown-db', 'blue'),
          ],
        },
      ],
      validation: { chart, renderRevision: 'render-10', report: [] },
      observations: {
        chart,
        renderRevision: 'render-10',
        statefulSets: [
          {
            templatePath: 'templates/sts.yaml',
            documentIndex: 0,
            serviceName: 'missing-owned',
            serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
          },
          {
            templatePath: 'templates/sts.yaml',
            documentIndex: 1,
            serviceName: 'shared-platform-svc',
            serviceOwnership: { scope: 'external', source: 'platform-dependency' },
          },
          {
            templatePath: 'templates/sts.yaml',
            documentIndex: 2,
            serviceName: 'mystery-svc',
          },
        ],
        services: [],
      },
    });

    expect(
      result.links.map((link) => [link.statefulSet.name, link.serviceName, link.status]),
    ).toEqual([
      ['external-db', 'shared-platform-svc', 'outside-inventory'],
      ['owned-db', 'missing-owned', 'missing-chart-owned-service'],
      ['unknown-db', 'mystery-svc', 'unconfirmed-ownership'],
    ]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'external-service-reference',
      'missing-chart-owned-service',
      'ownership-evidence-missing',
    ]);
    expect(result.diagnostics.every((d) => d.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('flags an explicitly non-headless governing Service separately from absence', () => {
    const base = baseInput();
    const data: HelmStatefulServiceLinksInput = {
      ...base,
      observations: {
        ...base.observations,
        services: [
          {
            templatePath: 'templates/service.yaml',
            documentIndex: 0,
            clusterIP: '10.96.0.42',
          },
        ],
      },
    };
    const result = checkHelmStatefulServiceLinks(data);
    expect(result.links[0]?.status).toBe('non-headless-service');
    expect(result.diagnostics).toEqual([
      {
        code: 'non-headless-governing-service',
        templatePath: 'templates/statefulset.yaml',
        documentIndex: 0,
        statefulSetName: 'db',
        namespace: 'blue',
        serviceName: 'db-headless',
        matchedServices: [
          {
            source: { templatePath: 'templates/service.yaml', documentIndex: 0 },
            clusterIP: '10.96.0.42',
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports duplicate Service identities deterministically without picking one', () => {
    const result = checkHelmStatefulServiceLinks({
      chart,
      renderRevision: 'render-10',
      completeness: 'complete',
      templates: [
        {
          path: 'templates/sts.yaml',
          documents: [statefulSet(0, 'db', 'blue')],
        },
        {
          path: 'templates/svc-b.yaml',
          documents: [service(1, 'db-headless', 'blue')],
        },
        {
          path: 'templates/svc-a.yaml',
          documents: [service(0, 'db-headless', 'blue')],
        },
      ],
      validation: { chart, renderRevision: 'render-10', report: [] },
      observations: {
        chart,
        renderRevision: 'render-10',
        statefulSets: [
          {
            templatePath: 'templates/sts.yaml',
            documentIndex: 0,
            serviceName: 'db-headless',
            serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
          },
        ],
        services: [
          { templatePath: 'templates/svc-b.yaml', documentIndex: 1, clusterIP: 'None' },
          { templatePath: 'templates/svc-a.yaml', documentIndex: 0, clusterIP: 'None' },
        ],
      },
    });

    expect(result.links[0]?.status).toBe('ambiguous-service');
    expect(result.links[0]?.matchedServices.map((m) => m.source)).toEqual([
      { templatePath: 'templates/svc-a.yaml', documentIndex: 0 },
      { templatePath: 'templates/svc-b.yaml', documentIndex: 1 },
    ]);
    expect(result.diagnostics[0]?.code).toBe('duplicate-service-identity');
  });

  it('does not infer default namespace when namespace is absent', () => {
    const result = checkHelmStatefulServiceLinks({
      chart,
      renderRevision: 'render-10',
      completeness: 'complete',
      templates: [
        {
          path: 'templates/sts.yaml',
          documents: [statefulSet(0, 'db')],
        },
        {
          path: 'templates/svc.yaml',
          documents: [service(0, 'db-headless', 'default'), service(1, 'db-headless')],
        },
      ],
      validation: { chart, renderRevision: 'render-10', report: [] },
      observations: {
        chart,
        renderRevision: 'render-10',
        statefulSets: [
          {
            templatePath: 'templates/sts.yaml',
            documentIndex: 0,
            serviceName: 'db-headless',
            serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
          },
        ],
        services: [
          { templatePath: 'templates/svc.yaml', documentIndex: 0, clusterIP: 'None' },
          { templatePath: 'templates/svc.yaml', documentIndex: 1, clusterIP: 'None' },
        ],
      },
    });

    expect(result.links[0]?.status).toBe('unresolved-namespace');
    expect(result.links[0]?.matchedServices).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toEqual(['absent-namespace']);
  });

  it('keeps same-name Services without a namespace inconclusive when no exact match exists', () => {
    const base = baseInput();
    for (const scope of ['chart-owned', 'external', 'unknown'] as const) {
      const result = checkHelmStatefulServiceLinks({
        ...base,
        templates: [
          base.templates[0]!,
          { path: 'templates/service.yaml', documents: [service(0, 'db-headless')] },
        ],
        validation: { chart, renderRevision: 'render-10', report: [] },
        observations: {
          ...base.observations,
          statefulSets: [
            {
              ...base.observations.statefulSets[0]!,
              serviceOwnership: { scope, source: 'evidence' },
            },
          ],
          services: [],
        },
      });
      expect(result.links[0]?.status).toBe('unresolved-namespace');
      expect(result.links[0]?.matchedServices).toEqual([]);
      expect(result.diagnostics.map((d) => d.code)).toEqual(['absent-namespace']);
    }
  });

  it('ignores unrelated namespace-less Services and prefers an exact Service match', () => {
    const base = baseInput();
    const withServices = (names: string[]) => ({
      ...base,
      templates: [
        base.templates[0]!,
        { path: 'templates/service.yaml', documents: names.map((name, i) => service(i, name)) },
      ],
      validation: { chart, renderRevision: 'render-10', report: [] },
      observations: { ...base.observations, services: [] },
    });
    expect(checkHelmStatefulServiceLinks(withServices(['other'])).links[0]?.status).toBe(
      'missing-chart-owned-service',
    );
    const exact = withServices(['db-headless']);
    const result = checkHelmStatefulServiceLinks({
      ...exact,
      templates: [
        ...exact.templates,
        { path: 'templates/exact.yaml', documents: [service(0, 'db-headless', 'blue')] },
      ],
      observations: {
        ...exact.observations,
        services: [{ templatePath: 'templates/exact.yaml', documentIndex: 0, clusterIP: 'None' }],
      },
    });
    expect(result.links[0]?.status).toBe('resolved');
    expect(result.diagnostics).toEqual([]);
  });

  it('treats incomplete and failed renders as inconclusive without claiming absence', () => {
    const data: HelmStatefulServiceLinksInput = {
      chart,
      renderRevision: 'render-10',
      completeness: 'complete',
      templates: [{ path: 'templates/sts.yaml', documents: [statefulSet(0, 'db', 'blue')] }],
      validation: { chart, renderRevision: 'render-10', report: [] },
      observations: {
        chart,
        renderRevision: 'render-10',
        statefulSets: [
          {
            templatePath: 'templates/sts.yaml',
            documentIndex: 0,
            serviceName: 'missing-svc',
            serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
          },
        ],
        services: [],
      },
    };

    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = checkHelmStatefulServiceLinks({ ...data, completeness });
      expect(result.status).toBe('inconclusive');
      expect(result.completeness).toBe(completeness);
      expect(result.links).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
      expect(result.evidenceCeiling).toBe('static_tool');
    }
  });

  it('produces identical output when templates and observations are reordered', () => {
    const first: HelmStatefulServiceLinksInput = {
      chart,
      renderRevision: 'render-10',
      completeness: 'complete',
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [statefulSet(0, 'alpha', 'ns-a'), service(1, 'alpha-svc', 'ns-a')],
        },
        {
          path: 'templates/b.yaml',
          documents: [statefulSet(0, 'beta', 'ns-b')],
        },
      ],
      validation: { chart, renderRevision: 'render-10', report: [] },
      observations: {
        chart,
        renderRevision: 'render-10',
        statefulSets: [
          {
            templatePath: 'templates/a.yaml',
            documentIndex: 0,
            serviceName: 'alpha-svc',
            serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
          },
          {
            templatePath: 'templates/b.yaml',
            documentIndex: 0,
            serviceName: 'beta-svc',
            serviceOwnership: { scope: 'chart-owned', source: 'chart-labels' },
          },
        ],
        services: [{ templatePath: 'templates/a.yaml', documentIndex: 1, clusterIP: 'None' }],
      },
    };

    const reordered: HelmStatefulServiceLinksInput = {
      ...first,
      templates: [
        {
          path: 'templates/b.yaml',
          documents: [statefulSet(0, 'beta', 'ns-b')],
        },
        {
          path: 'templates/a.yaml',
          documents: [service(1, 'alpha-svc', 'ns-a'), statefulSet(0, 'alpha', 'ns-a')],
        },
      ],
      observations: {
        ...first.observations,
        statefulSets: [...first.observations.statefulSets].reverse(),
        services: [...first.observations.services].reverse(),
      },
    };

    expect(checkHelmStatefulServiceLinks(reordered)).toEqual(checkHelmStatefulServiceLinks(first));
  });

  it('keeps clusterIP omission distinct from headless and non-headless', () => {
    const base = baseInput();
    const data: HelmStatefulServiceLinksInput = {
      ...base,
      observations: {
        ...base.observations,
        services: [
          {
            templatePath: 'templates/service.yaml',
            documentIndex: 0,
          },
        ],
      },
    };
    const result = checkHelmStatefulServiceLinks(data);
    expect(result.links[0]?.status).toBe('unverified-service-type');
    expect(result.diagnostics[0]?.code).toBe('cluster-ip-unknown');
  });

  it('rejects mismatched chart/revision, invalid ownership, unknown targets, and excessive input', () => {
    const data = baseInput();
    expect(() =>
      checkHelmStatefulServiceLinks({
        ...data,
        observations: { ...data.observations, renderRevision: 'render-9' },
      }),
    ).toThrow();
    expect(() =>
      checkHelmStatefulServiceLinks({
        ...data,
        observations: { ...data.observations, chart: { ...chart, version: '0.9.0' } },
      }),
    ).toThrow();
    expect(() =>
      checkHelmStatefulServiceLinks({
        ...data,
        observations: {
          ...data.observations,
          statefulSets: [
            {
              templatePath: 'templates/service.yaml',
              documentIndex: 0,
              serviceName: 'db-headless',
            },
          ],
        },
      }),
    ).toThrow();
    expect(() =>
      checkHelmStatefulServiceLinks({
        ...data,
        observations: {
          ...data.observations,
          statefulSets: [
            {
              templatePath: 'templates/statefulset.yaml',
              documentIndex: 0,
              serviceName: 'db-headless',
              serviceOwnership: { scope: 'chart-owned', source: '' },
            },
          ],
        },
      }),
    ).toThrow();
    expect(() =>
      checkHelmStatefulServiceLinks({
        ...data,
        observations: {
          ...data.observations,
          statefulSets: Array(10001).fill(data.observations.statefulSets[0]),
        },
      }),
    ).toThrow();
  });

  it('does not copy arbitrary caller metadata into the result', () => {
    const data = baseInput();
    const result = checkHelmStatefulServiceLinks({
      ...data,
      observations: {
        ...data.observations,
        statefulSets: data.observations.statefulSets.map((entry) =>
          Object.assign({ ...entry }, { body: 'raw statefulset yaml' }),
        ),
        services: data.observations.services.map((entry) =>
          Object.assign({ ...entry }, { secretNote: 'internal cluster ip note' }),
        ),
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/raw statefulset yaml|internal cluster ip note/);
  });
});
