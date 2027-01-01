import { describe, expect, it } from 'vitest';
import {
  checkHelmStatefulOrdinalServices,
  type HelmStatefulOrdinalRender,
  type HelmStatefulOrdinalServiceInput,
} from '../src/helm-stateful-ordinal-service.js';

const chart = (version: string) => ({ name: 'ledger', version });

const render = (overrides: Partial<HelmStatefulOrdinalRender> = {}): HelmStatefulOrdinalRender => ({
  chart: chart('1.0.0'),
  renderRevision: 'render-1',
  completeness: 'complete',
  clusterDomain: 'cluster.local',
  statefulSets: [
    {
      name: 'db',
      namespace: 'prod',
      serviceName: 'db-headless',
      replicas: 3,
      ordinalsStart: 0,
      source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
    },
  ],
  services: [
    {
      name: 'db-headless',
      namespace: 'prod',
      clusterIP: 'None',
      source: { templatePath: 'templates/headless-service.yaml', documentIndex: 0 },
    },
  ],
  endpoints: [
    {
      field: 'endpoints[0].hostname',
      dnsName: 'db-2.db-headless.prod.svc.cluster.local',
      source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
    },
  ],
  ...overrides,
});

const baseInput = (
  beforeOverrides: Partial<HelmStatefulOrdinalRender> = {},
  afterOverrides: Partial<HelmStatefulOrdinalRender> = {},
): HelmStatefulOrdinalServiceInput => ({
  renderContext: { before: 'prod', after: 'prod' },
  before: render(beforeOverrides),
  after: render({
    chart: chart('1.1.0'),
    renderRevision: 'render-2',
    ...afterOverrides,
  }),
});

describe('Helm StatefulSet ordinal service endpoint check', () => {
  it('reports retained pod DNS endpoints that fall outside the range after scale-down and attributes both ends', () => {
    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        {},
        {
          statefulSets: [
            {
              name: 'db',
              namespace: 'prod',
              serviceName: 'db-headless',
              replicas: 2,
              ordinalsStart: 0,
              source: { templatePath: 'templates/statefulset-v2.yaml', documentIndex: 1 },
            },
          ],
          services: [
            {
              name: 'db-headless',
              namespace: 'prod',
              clusterIP: 'None',
              source: { templatePath: 'templates/headless-service-v2.yaml', documentIndex: 2 },
            },
          ],
          endpoints: [
            {
              field: 'endpoints[0].hostname',
              dnsName: 'db-2.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service-v2.yaml', documentIndex: 3 },
            },
          ],
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'ordinal-out-of-range',
        reason: 'scale-down',
        position: 'above-end',
        ordinal: 2,
        endpoint: {
          field: 'endpoints[0].hostname',
          dnsName: 'db-2.db-headless.prod.svc.cluster.local',
          source: {
            before: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            after: { templatePath: 'templates/client-service-v2.yaml', documentIndex: 3 },
          },
        },
        statefulSet: {
          name: 'db',
          namespace: 'prod',
          serviceName: 'db-headless',
          source: {
            before: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
            after: { templatePath: 'templates/statefulset-v2.yaml', documentIndex: 1 },
          },
        },
        governingService: {
          name: 'db-headless',
          namespace: 'prod',
          source: {
            before: { templatePath: 'templates/headless-service.yaml', documentIndex: 0 },
            after: { templatePath: 'templates/headless-service-v2.yaml', documentIndex: 2 },
          },
        },
        before: {
          replicas: 3,
          ordinalsStart: 0,
          validRange: { start: 0, endInclusive: 2 },
          inRange: true,
        },
        after: {
          replicas: 2,
          ordinalsStart: 0,
          validRange: { start: 0, endInclusive: 1 },
          inRange: false,
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports retained lower ordinals when ordinalsStart shifts upward', () => {
    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        {
          endpoints: [
            {
              field: 'endpoints[0].hostname',
              dnsName: 'db-0.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
            {
              field: 'endpoints[1].hostname',
              dnsName: 'db-2.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
          ],
        },
        {
          statefulSets: [
            {
              name: 'db',
              namespace: 'prod',
              serviceName: 'db-headless',
              replicas: 3,
              ordinalsStart: 2,
              source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
            },
          ],
          endpoints: [
            {
              field: 'endpoints[0].hostname',
              dnsName: 'db-0.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
            {
              field: 'endpoints[1].hostname',
              dnsName: 'db-2.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
          ],
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      reason: 'start-shifted',
      position: 'below-start',
      ordinal: 0,
      before: { validRange: { start: 0, endInclusive: 2 }, inRange: true },
      after: { validRange: { start: 2, endInclusive: 4 }, inRange: false },
      evidenceLevel: 'static_tool',
    });
  });

  it('reports every retained reference when replicas drop to zero', () => {
    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        {
          endpoints: [
            {
              field: 'endpoints[0].hostname',
              dnsName: 'db-0.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
            {
              field: 'endpoints[1].hostname',
              dnsName: 'db-2.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
          ],
        },
        {
          statefulSets: [
            {
              name: 'db',
              namespace: 'prod',
              serviceName: 'db-headless',
              replicas: 0,
              ordinalsStart: 0,
              source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
            },
          ],
          endpoints: [
            {
              field: 'endpoints[0].hostname',
              dnsName: 'db-0.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
            {
              field: 'endpoints[1].hostname',
              dnsName: 'db-2.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client-service.yaml', documentIndex: 0 },
            },
          ],
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(
      result.findings.map((f) => [f.ordinal, f.reason, f.position, f.after.validRange]),
    ).toEqual([
      [0, 'zero-replicas', 'zero-replicas', null],
      [2, 'zero-replicas', 'zero-replicas', null],
    ]);
  });

  it('distinguishes similar StatefulSet names with numeric suffixes', () => {
    const statefulSets = [
      {
        name: 'app',
        namespace: 'prod',
        serviceName: 'app-hl',
        replicas: 1,
        ordinalsStart: 0,
        source: { templatePath: 'templates/app.yaml', documentIndex: 0 },
      },
      {
        name: 'app-1',
        namespace: 'prod',
        serviceName: 'app-hl',
        replicas: 2,
        ordinalsStart: 0,
        source: { templatePath: 'templates/app-1.yaml', documentIndex: 0 },
      },
      {
        name: 'app-10',
        namespace: 'prod',
        serviceName: 'app-hl',
        replicas: 2,
        ordinalsStart: 0,
        source: { templatePath: 'templates/app-10.yaml', documentIndex: 0 },
      },
    ];
    const services = [
      {
        name: 'app-hl',
        namespace: 'prod',
        clusterIP: 'None',
        source: { templatePath: 'templates/svc.yaml', documentIndex: 0 },
      },
    ];
    const endpoints = [
      {
        field: 'ep[0]',
        dnsName: 'app-1-1.app-hl.prod.svc.cluster.local',
        source: { templatePath: 'templates/clients.yaml', documentIndex: 0 },
      },
      {
        field: 'ep[1]',
        dnsName: 'app-10-1.app-hl.prod.svc.cluster.local',
        source: { templatePath: 'templates/clients.yaml', documentIndex: 0 },
      },
    ];

    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        { statefulSets, services, endpoints },
        {
          statefulSets: [
            { ...statefulSets[0]!, replicas: 1 },
            { ...statefulSets[1]!, replicas: 1 }, // app-1-1 now out of range
            { ...statefulSets[2]!, replicas: 2 }, // app-10-1 stays valid
          ],
          services,
          endpoints,
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      statefulSet: { name: 'app-1', namespace: 'prod', serviceName: 'app-hl' },
      ordinal: 1,
      endpoint: { dnsName: 'app-1-1.app-hl.prod.svc.cluster.local' },
    });
  });

  it('isolates identical StatefulSet and Service names across namespaces', () => {
    const statefulSets = [
      {
        name: 'db',
        namespace: 'blue',
        serviceName: 'db-hl',
        replicas: 3,
        ordinalsStart: 0,
        source: { templatePath: 'templates/blue-sts.yaml', documentIndex: 0 },
      },
      {
        name: 'db',
        namespace: 'green',
        serviceName: 'db-hl',
        replicas: 3,
        ordinalsStart: 0,
        source: { templatePath: 'templates/green-sts.yaml', documentIndex: 0 },
      },
    ];
    const services = [
      {
        name: 'db-hl',
        namespace: 'blue',
        clusterIP: 'None',
        source: { templatePath: 'templates/blue-svc.yaml', documentIndex: 0 },
      },
      {
        name: 'db-hl',
        namespace: 'green',
        clusterIP: 'None',
        source: { templatePath: 'templates/green-svc.yaml', documentIndex: 0 },
      },
    ];
    const endpoints = [
      {
        field: 'ep[0]',
        dnsName: 'db-2.db-hl.blue.svc.cluster.local',
        source: { templatePath: 'templates/blue-ep.yaml', documentIndex: 0 },
      },
      {
        field: 'ep[1]',
        dnsName: 'db-2.db-hl.green.svc.cluster.local',
        source: { templatePath: 'templates/green-ep.yaml', documentIndex: 0 },
      },
    ];

    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        { statefulSets, services, endpoints },
        {
          statefulSets: [{ ...statefulSets[0]!, replicas: 2 }, statefulSets[1]!],
          services,
          endpoints,
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      statefulSet: { name: 'db', namespace: 'blue' },
      governingService: { name: 'db-hl', namespace: 'blue' },
      endpoint: { dnsName: 'db-2.db-hl.blue.svc.cluster.local' },
    });
  });

  it('produces no findings or diagnostics for unchanged valid endpoints', () => {
    const result = checkHelmStatefulOrdinalServices(baseInput());
    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('verifies governing service association before reporting out-of-range ordinals', () => {
    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        {
          endpoints: [
            {
              field: 'ep.mismatch',
              dnsName: 'db-2.other-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 0 },
            },
            {
              field: 'ep.nonheadless',
              dnsName: 'api-2.api-svc.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 1 },
            },
            {
              field: 'ep.missing-svc',
              dnsName: 'cache-2.cache-hl.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 2 },
            },
          ],
          statefulSets: [
            {
              name: 'db',
              namespace: 'prod',
              serviceName: 'db-headless',
              replicas: 3,
              source: { templatePath: 'templates/db.yaml', documentIndex: 0 },
            },
            {
              name: 'api',
              namespace: 'prod',
              serviceName: 'api-svc',
              replicas: 3,
              source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
            },
            {
              name: 'cache',
              namespace: 'prod',
              serviceName: 'cache-hl',
              replicas: 3,
              source: { templatePath: 'templates/cache.yaml', documentIndex: 0 },
            },
          ],
          services: [
            {
              name: 'other-headless',
              namespace: 'prod',
              clusterIP: 'None',
              source: { templatePath: 'templates/other-svc.yaml', documentIndex: 0 },
            },
            {
              name: 'api-svc',
              namespace: 'prod',
              clusterIP: '10.96.0.42',
              source: { templatePath: 'templates/api-svc.yaml', documentIndex: 0 },
            },
          ],
        },
        {
          endpoints: [
            {
              field: 'ep.mismatch',
              dnsName: 'db-2.other-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 0 },
            },
            {
              field: 'ep.nonheadless',
              dnsName: 'api-2.api-svc.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 1 },
            },
            {
              field: 'ep.missing-svc',
              dnsName: 'cache-2.cache-hl.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 2 },
            },
          ],
          statefulSets: [
            {
              name: 'db',
              namespace: 'prod',
              serviceName: 'db-headless',
              replicas: 1,
              source: { templatePath: 'templates/db.yaml', documentIndex: 0 },
            },
            {
              name: 'api',
              namespace: 'prod',
              serviceName: 'api-svc',
              replicas: 1,
              source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
            },
            {
              name: 'cache',
              namespace: 'prod',
              serviceName: 'cache-hl',
              replicas: 1,
              source: { templatePath: 'templates/cache.yaml', documentIndex: 0 },
            },
          ],
          services: [
            {
              name: 'other-headless',
              namespace: 'prod',
              clusterIP: 'None',
              source: { templatePath: 'templates/other-svc.yaml', documentIndex: 0 },
            },
            {
              name: 'api-svc',
              namespace: 'prod',
              clusterIP: '10.96.0.42',
              source: { templatePath: 'templates/api-svc.yaml', documentIndex: 0 },
            },
          ],
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, d.endpoint?.field])).toEqual([
      ['governing-service-mismatch', 'ep.mismatch'],
      ['missing-governing-service', 'ep.missing-svc'],
      ['non-headless-governing-service', 'ep.nonheadless'],
    ]);
  });

  it('reports unresolved DNS names and missing StatefulSets without crashing', () => {
    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        {
          endpoints: [
            {
              field: 'ep.bad-domain',
              dnsName: 'db-2.db-headless.prod.svc.other.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 0 },
            },
            {
              field: 'ep.missing-sts',
              dnsName: 'ghost-1.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 1 },
            },
            {
              field: 'ep.leading-zero',
              dnsName: 'db-01.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 2 },
            },
          ],
        },
        {
          endpoints: [
            {
              field: 'ep.bad-domain',
              dnsName: 'db-2.db-headless.prod.svc.other.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 0 },
            },
            {
              field: 'ep.missing-sts',
              dnsName: 'ghost-1.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 1 },
            },
            {
              field: 'ep.leading-zero',
              dnsName: 'db-01.db-headless.prod.svc.cluster.local',
              source: { templatePath: 'templates/client.yaml', documentIndex: 2 },
            },
          ],
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, d.endpoint?.field])).toEqual([
      ['unresolved-dns-reference', 'ep.bad-domain'],
      ['unresolved-dns-reference', 'ep.leading-zero'],
      ['unresolved-statefulset', 'ep.missing-sts'],
    ]);
  });

  it('normalizes uppercase DNS names and trailing dots against caller-provided clusterDomain', () => {
    const result = checkHelmStatefulOrdinalServices(
      baseInput(
        {
          clusterDomain: 'Corp.Internal.',
          endpoints: [
            {
              field: 'ep[0]',
              dnsName: 'DB-2.DB-HEADLESS.PROD.SVC.CORP.INTERNAL.',
              source: { templatePath: 'templates/client.yaml', documentIndex: 0 },
            },
          ],
        },
        {
          clusterDomain: 'corp.internal',
          statefulSets: [
            {
              name: 'db',
              namespace: 'prod',
              serviceName: 'db-headless',
              replicas: 2,
              ordinalsStart: 0,
              source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
            },
          ],
          endpoints: [
            {
              field: 'ep[0]',
              dnsName: 'db-2.db-headless.prod.svc.corp.internal',
              source: { templatePath: 'templates/client.yaml', documentIndex: 0 },
            },
          ],
        },
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      endpoint: { dnsName: 'db-2.db-headless.prod.svc.corp.internal' },
      ordinal: 2,
      reason: 'scale-down',
    });
  });

  it('returns inconclusive with render-unavailable when either render is incomplete or failed', () => {
    const incomplete = checkHelmStatefulOrdinalServices(
      baseInput({ completeness: 'incomplete' }, { completeness: 'complete' }),
    );
    expect(incomplete).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          completeness: { before: 'incomplete', after: 'complete' },
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });

    const failed = checkHelmStatefulOrdinalServices(
      baseInput({ completeness: 'complete' }, { completeness: 'failed' }),
    );
    expect(failed.status).toBe('inconclusive');
    expect(failed.findings).toEqual([]);
    expect(failed.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        completeness: { before: 'complete', after: 'failed' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive when renderContext or clusterDomain differs between renders', () => {
    const input = baseInput();
    expect(
      checkHelmStatefulOrdinalServices({
        ...input,
        renderContext: { before: 'staging', after: 'prod' },
      }),
    ).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });

    expect(
      checkHelmStatefulOrdinalServices(
        baseInput({ clusterDomain: 'a.local' }, { clusterDomain: 'b.local' }),
      ),
    ).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'incomparable-cluster-domain', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });
  });

  it('rejects invalid inputs and mismatched chart names', () => {
    expect(() =>
      checkHelmStatefulOrdinalServices(
        baseInput(
          { chart: { name: 'a', version: '1.0.0' } },
          { chart: { name: 'b', version: '1.0.0' } },
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmStatefulOrdinalServices(
        baseInput({
          statefulSets: [
            {
              name: 'db',
              namespace: 'prod',
              serviceName: 'db-headless',
              replicas: -1,
              source: { templatePath: 'templates/sts.yaml', documentIndex: 0 },
            },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmStatefulOrdinalServices(baseInput({ clusterDomain: 'bad domain!' })),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmStatefulOrdinalServices(
        baseInput({
          endpoints: [
            {
              field: 'ep[0]',
              dnsName: 'db-2.db-headless.prod.svc.cluster.local',
              source: { templatePath: '../escape.yaml', documentIndex: 0 },
            },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('produces identical output regardless of input ordering', () => {
    const epA = {
      field: 'ep[0]',
      dnsName: 'db-0.db-headless.prod.svc.cluster.local',
      source: { templatePath: 'templates/client-a.yaml', documentIndex: 0 },
    };
    const epB = {
      field: 'ep[1]',
      dnsName: 'db-1.db-headless.prod.svc.cluster.local',
      source: { templatePath: 'templates/client-b.yaml', documentIndex: 0 },
    };
    const afterSts = [
      {
        name: 'db',
        namespace: 'prod',
        serviceName: 'db-headless',
        replicas: 2,
        ordinalsStart: 2,
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
      },
    ];

    const forward = checkHelmStatefulOrdinalServices(
      baseInput({ endpoints: [epA, epB] }, { statefulSets: afterSts, endpoints: [epA, epB] }),
    );
    const reversed = checkHelmStatefulOrdinalServices(
      baseInput({ endpoints: [epB, epA] }, { statefulSets: afterSts, endpoints: [epB, epA] }),
    );

    expect(reversed).toEqual(forward);
    expect(forward.findings.map((f) => f.ordinal)).toEqual([0, 1]);
  });
});
