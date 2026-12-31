import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import {
  compareHelmStatefulGoverningType,
  type HelmGoverningServiceSpec,
  type HelmStatefulGoverningRender,
  type HelmStatefulSetSpec,
} from '../src/helm-stateful-governing-type.js';

const chart = { name: 'db-chart', version: '1.2.0' };
const templatePath = 'templates/stateful.yaml';

const stsDoc = (documentIndex: number, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});

const svcDoc = (documentIndex: number, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Service',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});

const makeInventory = (
  renderRevision: string,
  documents: ReturnType<typeof stsDoc>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  path = templatePath,
  overrideChart = chart,
) =>
  projectHelmRenderInventory({
    chart: overrideChart,
    renderRevision,
    completeness,
    templates: [{ path, documents }],
    validation: { chart: overrideChart, renderRevision, report: [] },
  });

const makeRender = (
  renderRevision: string,
  documents: ReturnType<typeof stsDoc>[],
  statefulSets: HelmStatefulSetSpec[],
  services: HelmGoverningServiceSpec[],
  options: {
    completeness?: 'complete' | 'incomplete' | 'failed';
    effectiveNamespace?: string;
    externalServices?: { namespace: string; name: string }[];
    path?: string;
    chart?: { name: string; version: string };
  } = {},
): HelmStatefulGoverningRender => ({
  inventory: makeInventory(
    renderRevision,
    documents,
    options.completeness ?? 'complete',
    options.path ?? templatePath,
    options.chart ?? chart,
  ),
  effectiveNamespace: options.effectiveNamespace ?? 'default',
  statefulSets,
  services,
  ...(options.externalServices === undefined ? {} : { externalServices: options.externalServices }),
});

describe('Helm StatefulSet governing Service type transitions', () => {
  it('reports an explicit clusterIP transition from None to a concrete IPv4 or IPv6 address with both coordinates', () => {
    for (const concreteIP of ['10.96.0.10', 'fd00::1']) {
      const before = makeRender(
        'rev-1',
        [stsDoc(0, 'postgres', 'data'), svcDoc(1, 'postgres-headless', 'data')],
        [{ templatePath, documentIndex: 0, serviceName: 'postgres-headless' }],
        [
          {
            templatePath,
            documentIndex: 1,
            serviceType: 'ClusterIP',
            clusterIP: 'None',
            clusterIPState: 'resolved',
          },
        ],
      );
      const after = makeRender(
        'rev-2',
        [svcDoc(0, 'postgres-headless', 'data'), stsDoc(1, 'postgres', 'data')],
        [{ templatePath, documentIndex: 1, serviceName: 'postgres-headless' }],
        [
          {
            templatePath,
            documentIndex: 0,
            serviceType: 'ClusterIP',
            clusterIP: concreteIP,
            clusterIPState: 'resolved',
          },
        ],
      );

      const result = compareHelmStatefulGoverningType({
        before,
        after,
        renderContext: { before: 'prod', after: 'prod' },
      });

      expect(result.evidenceCeiling).toBe('static_tool');
      expect(result.truncated).toBe(false);
      expect(result.diagnostics).toEqual([]);
      expect(result.transitions).toEqual([
        {
          code: 'headless-governing-service-type-changed',
          serviceName: 'postgres-headless',
          beforeClusterIP: 'None',
          afterClusterIP: concreteIP,
          beforeServiceType: 'ClusterIP',
          afterServiceType: 'ClusterIP',
          statefulSet: {
            apiVersion: 'apps/v1',
            kind: 'StatefulSet',
            namespace: 'data',
            name: 'postgres',
            source: {
              before: { templatePath, documentIndex: 0 },
              after: { templatePath, documentIndex: 1 },
            },
          },
          service: {
            apiVersion: 'v1',
            kind: 'Service',
            namespace: 'data',
            name: 'postgres-headless',
            source: {
              before: { templatePath, documentIndex: 1 },
              after: { templatePath, documentIndex: 0 },
            },
          },
          evidenceLevel: 'static_tool',
        },
      ]);
    }
  });

  it('reports transitions for multiple StatefulSets governed by one Service', () => {
    const docs = [
      stsDoc(0, 'shard-a', 'db'),
      stsDoc(1, 'shard-b', 'db'),
      svcDoc(2, 'shared-headless', 'db'),
    ];
    const before = makeRender(
      'rev-1',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'shared-headless' },
        { templatePath, documentIndex: 1, serviceName: 'shared-headless' },
      ],
      [{ templatePath, documentIndex: 2, serviceType: 'ClusterIP', clusterIP: 'None' }],
    );
    const after = makeRender(
      'rev-2',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'shared-headless' },
        { templatePath, documentIndex: 1, serviceName: 'shared-headless' },
      ],
      [{ templatePath, documentIndex: 2, serviceType: 'LoadBalancer', clusterIP: '10.96.1.20' }],
    );

    const result = compareHelmStatefulGoverningType({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.transitions).toHaveLength(2);
    expect(result.transitions.map((t) => t.statefulSet.name)).toEqual(['shard-a', 'shard-b']);
    expect(result.transitions.every((t) => t.service.name === 'shared-headless')).toBe(true);
    expect(result.transitions.every((t) => t.afterServiceType === 'LoadBalancer')).toBe(true);
  });

  it('isolates equal StatefulSet and Service names in different namespaces', () => {
    const docs = [
      stsDoc(0, 'redis', 'ns-a'),
      svcDoc(1, 'redis-svc', 'ns-a'),
      stsDoc(2, 'redis', 'ns-b'),
      svcDoc(3, 'redis-svc', 'ns-b'),
    ];
    const before = makeRender(
      'rev-1',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'redis-svc' },
        { templatePath, documentIndex: 2, serviceName: 'redis-svc' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIP: 'None' },
        { templatePath, documentIndex: 3, clusterIP: 'None' },
      ],
    );
    const after = makeRender(
      'rev-2',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'redis-svc' },
        { templatePath, documentIndex: 2, serviceName: 'redis-svc' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIP: '10.96.2.1' },
        { templatePath, documentIndex: 3, clusterIP: 'None' },
      ],
    );

    const result = compareHelmStatefulGoverningType({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.transitions).toHaveLength(1);
    expect(result.transitions[0]?.statefulSet.namespace).toBe('ns-a');
    expect(result.transitions[0]?.service.namespace).toBe('ns-a');
  });

  it('distinguishes omitted and unresolved clusterIP or serviceName values from confirmed transitions', () => {
    const docs = [
      stsDoc(0, 'sts-omitted-ip', 'default'),
      svcDoc(1, 'svc-omitted-ip', 'default'),
      stsDoc(2, 'sts-unresolved-ip', 'default'),
      svcDoc(3, 'svc-unresolved-ip', 'default'),
      stsDoc(4, 'sts-omitted-name', 'default'),
      stsDoc(5, 'sts-unresolved-name', 'default'),
      stsDoc(6, 'sts-missing-svc-obs', 'default'),
      svcDoc(7, 'svc-missing-obs', 'default'),
    ];
    const before = makeRender(
      'rev-1',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'svc-omitted-ip' },
        { templatePath, documentIndex: 2, serviceName: 'svc-unresolved-ip' },
        { templatePath, documentIndex: 4 },
        { templatePath, documentIndex: 5, serviceNameState: 'unresolved' },
        { templatePath, documentIndex: 6, serviceName: 'svc-missing-obs' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIP: 'None' },
        { templatePath, documentIndex: 3, clusterIP: 'None' },
      ],
    );
    const after = makeRender(
      'rev-2',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'svc-omitted-ip' },
        { templatePath, documentIndex: 2, serviceName: 'svc-unresolved-ip' },
        { templatePath, documentIndex: 4, serviceName: 'svc-omitted-ip' },
        { templatePath, documentIndex: 5, serviceName: 'svc-unresolved-ip' },
        { templatePath, documentIndex: 6, serviceName: 'svc-missing-obs' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIPState: 'omitted' },
        {
          templatePath,
          documentIndex: 3,
          clusterIP: '{{ .Values.ip }}',
          clusterIPState: 'unresolved',
        },
      ],
    );

    const result = compareHelmStatefulGoverningType({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
    });

    expect(result.transitions).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, 'name' in d ? d.name : ''])).toEqual([
      ['clusterip-omitted', 'sts-omitted-ip'],
      ['clusterip-unresolved', 'sts-missing-svc-obs'],
      ['clusterip-unresolved', 'sts-unresolved-ip'],
      ['governing-service-omitted', 'sts-omitted-name'],
      ['governing-service-unresolved', 'sts-unresolved-name'],
    ]);
  });

  it('distinguishes ExternalName and declared external services from confirmed transitions', () => {
    const docs = [
      stsDoc(0, 'sts-ext-name', 'default'),
      svcDoc(1, 'svc-ext-name', 'default'),
      stsDoc(2, 'sts-ext-ref', 'default'),
    ];
    const before = makeRender(
      'rev-1',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'svc-ext-name' },
        { templatePath, documentIndex: 2, serviceName: 'svc-ext-ref' },
      ],
      [{ templatePath, documentIndex: 1, serviceType: 'ExternalName' }],
      { externalServices: [{ namespace: 'default', name: 'svc-ext-ref' }] },
    );
    const after = makeRender(
      'rev-2',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'svc-ext-name' },
        { templatePath, documentIndex: 2, serviceName: 'svc-ext-ref' },
      ],
      [{ templatePath, documentIndex: 1, serviceType: 'ClusterIP', clusterIP: '10.96.5.5' }],
      { externalServices: [{ namespace: 'default', name: 'svc-ext-ref' }] },
    );

    const result = compareHelmStatefulGoverningType({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
    });

    expect(result.transitions).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, 'name' in d ? d.name : ''])).toEqual([
      ['governing-service-external', 'sts-ext-name'],
      ['governing-service-external', 'sts-ext-ref'],
    ]);
  });

  it('distinguishes renamed services and missing governing services from confirmed transitions', () => {
    const docs = [
      stsDoc(0, 'sts-renamed', 'default'),
      svcDoc(1, 'old-svc', 'default'),
      svcDoc(2, 'new-svc', 'default'),
      stsDoc(3, 'sts-missing', 'default'),
    ];
    const before = makeRender(
      'rev-1',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'old-svc' },
        { templatePath, documentIndex: 3, serviceName: 'absent-svc' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIP: 'None' },
        { templatePath, documentIndex: 2, clusterIP: '10.96.6.6' },
      ],
    );
    const after = makeRender(
      'rev-2',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'new-svc' },
        { templatePath, documentIndex: 3, serviceName: 'absent-svc' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIP: '10.96.6.1' },
        { templatePath, documentIndex: 2, clusterIP: '10.96.6.6' },
      ],
    );

    const result = compareHelmStatefulGoverningType({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
    });

    expect(result.transitions).toEqual([]);
    expect(result.diagnostics).toMatchObject([
      {
        code: 'governing-service-missing',
        name: 'sts-missing',
        serviceName: 'absent-svc',
        missingIn: 'both',
      },
      {
        code: 'governing-service-renamed',
        name: 'sts-renamed',
        beforeServiceName: 'old-svc',
        afterServiceName: 'new-svc',
      },
    ]);
  });

  it('reports duplicate identities and excludes them from confirmed transitions', () => {
    const before = makeRender(
      'rev-1',
      [
        stsDoc(0, 'pg', 'db'),
        svcDoc(1, 'pg-svc', 'db'),
        svcDoc(2, 'pg-svc'), // resolves to effectiveNamespace 'db'
      ],
      [{ templatePath, documentIndex: 0, serviceName: 'pg-svc' }],
      [
        { templatePath, documentIndex: 1, clusterIP: 'None' },
        { templatePath, documentIndex: 2, clusterIP: 'None' },
      ],
      { effectiveNamespace: 'db' },
    );
    const after = makeRender(
      'rev-2',
      [stsDoc(0, 'pg', 'db'), svcDoc(1, 'pg-svc', 'db')],
      [{ templatePath, documentIndex: 0, serviceName: 'pg-svc' }],
      [{ templatePath, documentIndex: 1, clusterIP: '10.96.7.7' }],
      { effectiveNamespace: 'db' },
    );

    const result = compareHelmStatefulGoverningType({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
    });

    expect(result.transitions).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-identity',
        render: 'before',
        kind: 'Service',
        namespace: 'db',
        name: 'pg-svc',
        sources: [
          { templatePath, documentIndex: 1 },
          { templatePath, documentIndex: 2 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns render-unavailable for incomplete or failed renders and incomparable-render-context on mismatch', () => {
    const complete = makeRender(
      'rev-1',
      [stsDoc(0, 'pg'), svcDoc(1, 'pg-svc')],
      [{ templatePath, documentIndex: 0, serviceName: 'pg-svc' }],
      [{ templatePath, documentIndex: 1, clusterIP: 'None' }],
    );
    const incomplete = makeRender(
      'rev-2',
      [stsDoc(0, 'pg'), svcDoc(1, 'pg-svc')],
      [{ templatePath, documentIndex: 0, serviceName: 'pg-svc' }],
      [{ templatePath, documentIndex: 1, clusterIP: '10.96.8.8' }],
      { completeness: 'incomplete' },
    );

    expect(
      compareHelmStatefulGoverningType({
        before: complete,
        after: incomplete,
        renderContext: { before: 'prod', after: 'prod' },
      }),
    ).toEqual({
      transitions: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
      truncated: false,
      evidenceCeiling: 'static_tool',
    });

    expect(
      compareHelmStatefulGoverningType({
        before: complete,
        after: complete,
        renderContext: { before: 'prod', after: 'staging' },
      }),
    ).toEqual({
      transitions: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      truncated: false,
      evidenceCeiling: 'static_tool',
    });
  });

  it('produces identical output regardless of input ordering', () => {
    const docsA = [
      stsDoc(0, 'alpha', 'ns-2'),
      svcDoc(1, 'alpha-svc', 'ns-2'),
      stsDoc(2, 'beta', 'ns-1'),
      svcDoc(3, 'beta-svc', 'ns-1'),
    ];
    const docsB = [docsA[3]!, docsA[2]!, docsA[1]!, docsA[0]!];

    const run = (docs: ReturnType<typeof stsDoc>[]) =>
      compareHelmStatefulGoverningType({
        before: makeRender(
          'rev-1',
          docs,
          [
            { templatePath, documentIndex: 0, serviceName: 'alpha-svc' },
            { templatePath, documentIndex: 2, serviceName: 'beta-svc' },
          ],
          [
            { templatePath, documentIndex: 1, clusterIP: 'None' },
            { templatePath, documentIndex: 3, clusterIP: 'None' },
          ],
        ),
        after: makeRender(
          'rev-2',
          docs,
          [
            { templatePath, documentIndex: 2, serviceName: 'beta-svc' },
            { templatePath, documentIndex: 0, serviceName: 'alpha-svc' },
          ],
          [
            { templatePath, documentIndex: 3, clusterIP: '10.96.9.2' },
            { templatePath, documentIndex: 1, clusterIP: '10.96.9.1' },
          ],
        ),
        renderContext: { before: 'prod', after: 'prod' },
      });

    const first = run(docsA);
    const second = run(docsB);
    expect(first).toEqual(second);
    expect(
      first.transitions.map((t) => `${t.statefulSet.namespace}/${t.statefulSet.name}`),
    ).toEqual(['ns-1/beta', 'ns-2/alpha']);
  });

  it('does not report unchanged headless, concrete-to-concrete, or concrete-to-None services', () => {
    const docs = [
      stsDoc(0, 'stay-headless'),
      svcDoc(1, 'svc-headless'),
      stsDoc(2, 'stay-concrete'),
      svcDoc(3, 'svc-concrete'),
      stsDoc(4, 'become-headless'),
      svcDoc(5, 'svc-to-headless'),
    ];
    const before = makeRender(
      'rev-1',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'svc-headless' },
        { templatePath, documentIndex: 2, serviceName: 'svc-concrete' },
        { templatePath, documentIndex: 4, serviceName: 'svc-to-headless' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIP: 'None' },
        { templatePath, documentIndex: 3, clusterIP: '10.96.10.1' },
        { templatePath, documentIndex: 5, clusterIP: '10.96.10.2' },
      ],
    );
    const after = makeRender(
      'rev-2',
      docs,
      [
        { templatePath, documentIndex: 0, serviceName: 'svc-headless' },
        { templatePath, documentIndex: 2, serviceName: 'svc-concrete' },
        { templatePath, documentIndex: 4, serviceName: 'svc-to-headless' },
      ],
      [
        { templatePath, documentIndex: 1, clusterIP: 'None' },
        { templatePath, documentIndex: 3, clusterIP: '10.96.10.9' },
        { templatePath, documentIndex: 5, clusterIP: 'None' },
      ],
    );

    const result = compareHelmStatefulGoverningType({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
    });

    expect(result.transitions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects malformed input, mismatched charts, duplicate observations, and invalid states', () => {
    const valid = makeRender(
      'rev-1',
      [stsDoc(0, 'pg'), svcDoc(1, 'pg-svc')],
      [{ templatePath, documentIndex: 0, serviceName: 'pg-svc' }],
      [{ templatePath, documentIndex: 1, clusterIP: 'None' }],
    );

    // Mismatched chart name
    const otherChart = makeRender(
      'rev-2',
      [stsDoc(0, 'pg'), svcDoc(1, 'pg-svc')],
      [{ templatePath, documentIndex: 0, serviceName: 'pg-svc' }],
      [{ templatePath, documentIndex: 1, clusterIP: '10.96.0.1' }],
      { chart: { name: 'other-chart', version: '1.0.0' } },
    );
    expect(() =>
      compareHelmStatefulGoverningType({
        before: valid,
        after: otherChart,
        renderContext: { before: 'prod', after: 'prod' },
      }),
    ).toThrow('invalid normalized input');

    // Duplicate StatefulSet observation for the same source
    const dupObs = makeRender(
      'rev-1',
      [stsDoc(0, 'pg'), svcDoc(1, 'pg-svc')],
      [
        { templatePath, documentIndex: 0, serviceName: 'pg-svc' },
        { templatePath, documentIndex: 0, serviceName: 'pg-svc' },
      ],
      [{ templatePath, documentIndex: 1, clusterIP: 'None' }],
    );
    expect(() =>
      compareHelmStatefulGoverningType({
        before: dupObs,
        after: valid,
        renderContext: { before: 'prod', after: 'prod' },
      }),
    ).toThrow('invalid normalized input');

    // Observation pointing to wrong resource kind
    const wrongKind = makeRender(
      'rev-1',
      [stsDoc(0, 'pg'), svcDoc(1, 'pg-svc')],
      [{ templatePath, documentIndex: 1, serviceName: 'pg-svc' }],
      [{ templatePath, documentIndex: 1, clusterIP: 'None' }],
    );
    expect(() =>
      compareHelmStatefulGoverningType({
        before: wrongKind,
        after: valid,
        renderContext: { before: 'prod', after: 'prod' },
      }),
    ).toThrow('invalid normalized input');

    // Invalid resolved clusterIP
    const badResolvedIp = makeRender(
      'rev-1',
      [stsDoc(0, 'pg'), svcDoc(1, 'pg-svc')],
      [{ templatePath, documentIndex: 0, serviceName: 'pg-svc' }],
      [{ templatePath, documentIndex: 1, clusterIP: 'not-an-ip', clusterIPState: 'resolved' }],
    );
    expect(() =>
      compareHelmStatefulGoverningType({
        before: badResolvedIp,
        after: valid,
        renderContext: { before: 'prod', after: 'prod' },
      }),
    ).toThrow('invalid normalized input');

    // Duplicate external service entries
    const dupExternal = makeRender(
      'rev-1',
      [stsDoc(0, 'pg')],
      [{ templatePath, documentIndex: 0, serviceName: 'ext' }],
      [],
      {
        externalServices: [
          { namespace: 'default', name: 'ext' },
          { namespace: 'default', name: 'ext' },
        ],
      },
    );
    expect(() =>
      compareHelmStatefulGoverningType({
        before: dupExternal,
        after: valid,
        renderContext: { before: 'prod', after: 'prod' },
      }),
    ).toThrow('invalid normalized input');

    // Invalid path traversal / empty renderContext
    expect(() =>
      compareHelmStatefulGoverningType({
        before: valid,
        after: valid,
        renderContext: { before: '', after: 'prod' },
      }),
    ).toThrow('invalid normalized input');
  });
});
