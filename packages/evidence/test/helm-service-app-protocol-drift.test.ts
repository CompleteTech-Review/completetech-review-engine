import { describe, expect, it } from 'vitest';
import {
  compareHelmServiceAppProtocolDrift,
  HELM_SERVICE_APP_PROTOCOL_LIMIT,
  type HelmServiceAppProtocolDocument,
  type HelmServiceAppProtocolPort,
  type HelmServiceAppProtocolRenderRevision,
} from '../src/helm-service-app-protocol-drift.js';

const serviceDoc = (options?: {
  documentIndex?: number;
  name?: string;
  namespace?: string;
  ports?: readonly HelmServiceAppProtocolPort[];
}): HelmServiceAppProtocolDocument => ({
  documentIndex: options?.documentIndex ?? 0,
  apiVersion: 'v1',
  kind: 'Service',
  name: options?.name ?? 'api',
  ...(options?.namespace !== undefined ? { namespace: options.namespace } : {}),
  ...(options?.ports !== undefined
    ? { ports: options.ports }
    : {
        ports: [
          {
            name: 'http',
            port: 80,
            targetPort: 8080,
            protocol: 'TCP',
            appProtocol: 'http',
          },
        ],
      }),
});

const revision = (options?: {
  chartName?: string;
  chartVersion?: string;
  renderRevision?: string;
  completeness?: 'complete' | 'incomplete' | 'failed';
  path?: string;
  documents?: readonly HelmServiceAppProtocolDocument[];
  templates?: readonly {
    readonly path: string;
    readonly documents: readonly HelmServiceAppProtocolDocument[];
  }[];
}): HelmServiceAppProtocolRenderRevision => ({
  chart: {
    name: options?.chartName ?? 'payments',
    version: options?.chartVersion ?? '1.0.0',
  },
  renderRevision: options?.renderRevision ?? 'rev-1',
  completeness: options?.completeness ?? 'complete',
  templates: options?.templates ?? [
    {
      path: options?.path ?? 'templates/service.yaml',
      documents: options?.documents ?? [serviceDoc()],
    },
  ],
});

describe('Helm Service appProtocol drift', () => {
  it('reports a removed appProtocol hint separately from a replacement with full provenance', () => {
    const result = compareHelmServiceAppProtocolDrift({
      before: revision({
        chartVersion: '1.0.0',
        renderRevision: 'rev-before',
        path: 'templates/before-service.yaml',
        documents: [
          serviceDoc({
            documentIndex: 1,
            namespace: 'prod',
            ports: [
              {
                name: 'http',
                port: 80,
                targetPort: 8080,
                protocol: 'TCP',
                appProtocol: 'http',
              },
              {
                name: 'grpc',
                port: 9090,
                targetPort: 'grpc',
                protocol: 'TCP',
                appProtocol: 'kubernetes.io/h2c',
              },
              {
                name: 'metrics',
                port: 9100,
                targetPort: 9100,
                protocol: 'TCP',
                appProtocol: 'http',
              },
            ],
          }),
        ],
      }),
      after: revision({
        chartVersion: '1.1.0',
        renderRevision: 'rev-after',
        path: 'templates/after-service.yaml',
        documents: [
          serviceDoc({
            documentIndex: 2,
            namespace: 'prod',
            ports: [
              {
                name: 'http',
                port: 80,
                targetPort: 8080,
                protocol: 'TCP',
              },
              {
                name: 'grpc',
                port: 9090,
                targetPort: 'grpc',
                protocol: 'TCP',
                appProtocol: 'grpc',
              },
              {
                name: 'metrics',
                port: 9100,
                targetPort: 9100,
                protocol: 'TCP',
                appProtocol: 'http',
              },
            ],
          }),
        ],
      }),
    });

    expect(result).toEqual({
      schemaVersion: 'helm-service-app-protocol-drift/v1',
      status: 'complete',
      chart: {
        name: 'payments',
        beforeVersion: '1.0.0',
        afterVersion: '1.1.0',
      },
      renderRevision: {
        before: 'rev-before',
        after: 'rev-after',
      },
      removed: [
        {
          code: 'service-port-app-protocol-removed',
          service: {
            apiVersion: 'v1',
            kind: 'Service',
            name: 'api',
            namespace: 'prod',
          },
          port: 80,
          beforePort: 80,
          portName: 'http',
          portMatch: 'name',
          protocol: 'TCP',
          protocolDefaulted: { before: false, after: false },
          targetPort: 8080,
          targetPortDefaulted: { before: false, after: false },
          beforeAppProtocol: 'http',
          templatePath: 'templates/after-service.yaml',
          documentIndex: 2,
          beforeSource: { templatePath: 'templates/before-service.yaml', documentIndex: 1 },
          afterSource: { templatePath: 'templates/after-service.yaml', documentIndex: 2 },
          evidenceLevel: 'static_tool',
        },
      ],
      replaced: [
        {
          code: 'service-port-app-protocol-replaced',
          service: {
            apiVersion: 'v1',
            kind: 'Service',
            name: 'api',
            namespace: 'prod',
          },
          port: 9090,
          beforePort: 9090,
          portName: 'grpc',
          portMatch: 'name',
          protocol: 'TCP',
          protocolDefaulted: { before: false, after: false },
          targetPort: 'grpc',
          targetPortDefaulted: { before: false, after: false },
          beforeAppProtocol: 'kubernetes.io/h2c',
          afterAppProtocol: 'grpc',
          templatePath: 'templates/after-service.yaml',
          documentIndex: 2,
          beforeSource: { templatePath: 'templates/before-service.yaml', documentIndex: 1 },
          afterSource: { templatePath: 'templates/after-service.yaml', documentIndex: 2 },
          evidenceLevel: 'static_tool',
        },
      ],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('detects changes to only one port on a multiport Service without flagging stable sibling ports', () => {
    const result = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            ports: [
              { name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' },
              { name: 'ws', port: 8081, targetPort: 8081, appProtocol: 'kubernetes.io/ws' },
              { name: 'admin', port: 8443, targetPort: 8443 },
            ],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            ports: [
              { name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' },
              { name: 'ws', port: 8081, targetPort: 8081, appProtocol: 'kubernetes.io/wss' },
              { name: 'admin', port: 8443, targetPort: 8443, appProtocol: 'https' },
            ],
          }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.removed).toEqual([]);
    expect(result.replaced).toHaveLength(1);
    expect(result.replaced[0]).toMatchObject({
      code: 'service-port-app-protocol-replaced',
      port: 8081,
      portName: 'ws',
      beforeAppProtocol: 'kubernetes.io/ws',
      afterAppProtocol: 'kubernetes.io/wss',
      evidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('supports single-port unnamed identity and refuses to match when the sole unnamed port number changes', () => {
    const removedResult = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [{ port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [{ port: 80, targetPort: 8080 }],
          }),
        ],
      }),
    });

    expect(removedResult.removed).toEqual([
      expect.objectContaining({
        code: 'service-port-app-protocol-removed',
        port: 80,
        beforePort: 80,
        portMatch: 'single-port',
        beforeAppProtocol: 'http',
        templatePath: 'templates/service.yaml',
        documentIndex: 0,
      }),
    ]);
    expect(removedResult.removed[0]?.portName).toBeUndefined();
    expect(removedResult.replaced).toEqual([]);

    const changedServicePortNumber = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [{ port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [{ port: 443, targetPort: 8080, appProtocol: 'https' }],
          }),
        ],
      }),
    });

    expect(changedServicePortNumber.removed).toEqual([]);
    expect(changedServicePortNumber.replaced).toEqual([]);

    const replacedSinglePort = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [{ port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [{ port: 80, targetPort: 8080, appProtocol: 'kubernetes.io/h2c' }],
          }),
        ],
      }),
    });

    expect(replacedSinglePort.removed).toEqual([]);
    expect(replacedSinglePort.replaced).toEqual([
      expect.objectContaining({
        code: 'service-port-app-protocol-replaced',
        port: 80,
        portMatch: 'single-port',
        beforeAppProtocol: 'http',
        afterAppProtocol: 'kubernetes.io/h2c',
      }),
    ]);

    const singleToMulti = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [{ port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            name: 'legacy',
            ports: [
              { port: 80, targetPort: 8080 },
              { name: 'metrics', port: 9090, targetPort: 9090 },
            ],
          }),
        ],
      }),
    });

    expect(singleToMulti.removed).toEqual([]);
    expect(singleToMulti.replaced).toEqual([]);
    expect(singleToMulti.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unsupported-unnamed-port',
        side: 'after',
        ports: [80],
      }),
    ]);
  });

  it('produces identical deterministic findings when templates, Services, and ports are reordered', () => {
    const beforeOrdered = revision({
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [
            serviceDoc({
              documentIndex: 0,
              name: 'alpha',
              namespace: 'ns-a',
              ports: [
                { name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' },
                { name: 'grpc', port: 9090, targetPort: 9090, appProtocol: 'kubernetes.io/h2c' },
              ],
            }),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            serviceDoc({
              documentIndex: 0,
              name: 'beta',
              namespace: 'ns-b',
              ports: [{ port: 443, targetPort: 8443, appProtocol: 'https' }],
            }),
          ],
        },
      ],
    });

    const afterOrdered = revision({
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [
            serviceDoc({
              documentIndex: 0,
              name: 'alpha',
              namespace: 'ns-a',
              ports: [
                { name: 'http', port: 80, targetPort: 8080 },
                { name: 'grpc', port: 9090, targetPort: 9090, appProtocol: 'grpc' },
              ],
            }),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            serviceDoc({
              documentIndex: 0,
              name: 'beta',
              namespace: 'ns-b',
              ports: [{ port: 443, targetPort: 8443 }],
            }),
          ],
        },
      ],
    });

    const afterReordered = revision({
      templates: [
        {
          path: 'templates/b.yaml',
          documents: [
            serviceDoc({
              documentIndex: 0,
              name: 'beta',
              namespace: 'ns-b',
              ports: [{ port: 443, targetPort: 8443 }],
            }),
          ],
        },
        {
          path: 'templates/a.yaml',
          documents: [
            serviceDoc({
              documentIndex: 0,
              name: 'alpha',
              namespace: 'ns-a',
              ports: [
                { name: 'grpc', port: 9090, targetPort: 9090, appProtocol: 'grpc' },
                { name: 'http', port: 80, targetPort: 8080 },
              ],
            }),
          ],
        },
      ],
    });

    const orderedResult = compareHelmServiceAppProtocolDrift({
      before: beforeOrdered,
      after: afterOrdered,
    });
    const reorderedResult = compareHelmServiceAppProtocolDrift({
      before: beforeOrdered,
      after: afterReordered,
    });

    expect(reorderedResult).toEqual(orderedResult);
    expect(
      reorderedResult.removed.map((f) => `${f.service.namespace}/${f.service.name}:${f.port}`),
    ).toEqual(['ns-a/alpha:80', 'ns-b/beta:443']);
    expect(
      reorderedResult.replaced.map((f) => `${f.service.namespace}/${f.service.name}:${f.port}`),
    ).toEqual(['ns-a/alpha:9090']);
  });

  it('treats omitted protocol as TCP and omitted targetPort as port, while keeping appProtocol distinct from transport protocol', () => {
    const result = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            ports: [
              // omitted protocol (defaults to TCP) and omitted targetPort (defaults to 80)
              { name: 'http', port: 80, appProtocol: 'http' },
              // explicit TCP with appProtocol literally named 'tcp' — removing appProtocol is still a lost hint
              { name: 'raw', port: 7000, targetPort: 7000, protocol: 'TCP', appProtocol: 'tcp' },
              // UDP port changing appProtocol while transport remains UDP
              { name: 'dns', port: 53, targetPort: 5353, protocol: 'UDP', appProtocol: 'domain' },
              // SCTP port changing appProtocol while transport remains SCTP
              {
                name: 'sig',
                port: 3868,
                targetPort: 3868,
                protocol: 'SCTP',
                appProtocol: 'diameter',
              },
            ],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            ports: [
              // explicit TCP and explicit targetPort 80 match defaulted before values
              {
                name: 'http',
                port: 80,
                targetPort: 80,
                protocol: 'TCP',
                appProtocol: 'kubernetes.io/h2c',
              },
              // omitted protocol still defaults to TCP, appProtocol 'tcp' was lost
              { name: 'raw', port: 7000 },
              // UDP transport stays stable, appProtocol replaced
              {
                name: 'dns',
                port: 53,
                targetPort: 5353,
                protocol: 'UDP',
                appProtocol: 'example.com/dns-v2',
              },
              // SCTP transport stays stable, appProtocol replaced
              {
                name: 'sig',
                port: 3868,
                targetPort: 3868,
                protocol: 'SCTP',
                appProtocol: 'example.com/diameter-tls',
              },
            ],
          }),
        ],
      }),
    });

    expect(result.removed).toEqual([
      expect.objectContaining({
        code: 'service-port-app-protocol-removed',
        portName: 'raw',
        port: 7000,
        protocol: 'TCP',
        protocolDefaulted: { before: false, after: true },
        targetPort: 7000,
        targetPortDefaulted: { before: false, after: true },
        beforeAppProtocol: 'tcp',
      }),
    ]);

    expect(result.replaced).toEqual([
      expect.objectContaining({
        code: 'service-port-app-protocol-replaced',
        portName: 'dns',
        port: 53,
        protocol: 'UDP',
        targetPort: 5353,
        beforeAppProtocol: 'domain',
        afterAppProtocol: 'example.com/dns-v2',
      }),
      expect.objectContaining({
        code: 'service-port-app-protocol-replaced',
        portName: 'http',
        port: 80,
        protocol: 'TCP',
        protocolDefaulted: { before: true, after: false },
        targetPort: 80,
        targetPortDefaulted: { before: true, after: false },
        beforeAppProtocol: 'http',
        afterAppProtocol: 'kubernetes.io/h2c',
      }),
      expect.objectContaining({
        code: 'service-port-app-protocol-replaced',
        portName: 'sig',
        port: 3868,
        protocol: 'SCTP',
        targetPort: 3868,
        beforeAppProtocol: 'diameter',
        afterAppProtocol: 'example.com/diameter-tls',
      }),
    ]);
  });

  it('does not match renamed ports or transitions between unnamed and named ports', () => {
    const multiportRename = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            ports: [
              { name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' },
              { name: 'metrics', port: 9090, targetPort: 9090, appProtocol: 'http' },
            ],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            ports: [
              { name: 'web', port: 80, targetPort: 8080, appProtocol: 'https' },
              { name: 'metrics', port: 9090, targetPort: 9090, appProtocol: 'http' },
            ],
          }),
        ],
      }),
    });

    expect(multiportRename.removed).toEqual([]);
    expect(multiportRename.replaced).toEqual([]);

    const singlePortRename = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            ports: [{ name: 'web', port: 80, targetPort: 8080 }],
          }),
        ],
      }),
    });

    expect(singlePortRename.removed).toEqual([]);
    expect(singlePortRename.replaced).toEqual([]);

    const unnamedToNamed = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            ports: [{ port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            ports: [{ name: 'http', port: 80, targetPort: 8080 }],
          }),
        ],
      }),
    });

    expect(unnamedToNamed.removed).toEqual([]);
    expect(unnamedToNamed.replaced).toEqual([]);
  });

  it('suppresses appProtocol drift when transport protocol or targetPort changes', () => {
    const result = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          serviceDoc({
            ports: [
              // explicit TCP -> UDP transport change
              {
                name: 'proto-change',
                port: 80,
                targetPort: 8080,
                protocol: 'TCP',
                appProtocol: 'http',
              },
              // UDP -> omitted (defaults to TCP) transport change
              {
                name: 'udp-to-default',
                port: 53,
                targetPort: 53,
                protocol: 'UDP',
                appProtocol: 'domain',
              },
              // numeric targetPort change
              {
                name: 'target-num',
                port: 8080,
                targetPort: 8080,
                protocol: 'TCP',
                appProtocol: 'http',
              },
              // named-to-numeric targetPort change (cannot prove equivalence without pod inventory)
              {
                name: 'target-kind',
                port: 8443,
                targetPort: 'https',
                protocol: 'TCP',
                appProtocol: 'https',
              },
            ],
          }),
        ],
      }),
      after: revision({
        documents: [
          serviceDoc({
            ports: [
              { name: 'proto-change', port: 80, targetPort: 8080, protocol: 'UDP' },
              { name: 'udp-to-default', port: 53, targetPort: 53, appProtocol: 'http' },
              { name: 'target-num', port: 8080, targetPort: 9090, appProtocol: 'grpc' },
              { name: 'target-kind', port: 8443, targetPort: 8443 },
            ],
          }),
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.removed).toEqual([]);
    expect(result.replaced).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('matches retained Services strictly by namespace and name and ignores non-Service documents', () => {
    const result = compareHelmServiceAppProtocolDrift({
      before: revision({
        documents: [
          {
            documentIndex: 0,
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name: 'api',
            namespace: 'blue',
          },
          serviceDoc({
            documentIndex: 1,
            name: 'api',
            namespace: 'blue',
            ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
          serviceDoc({
            documentIndex: 2,
            name: 'api',
            namespace: 'green',
            ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
          serviceDoc({
            documentIndex: 3,
            name: 'api',
            ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        documents: [
          {
            documentIndex: 0,
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name: 'api',
            namespace: 'blue',
          },
          serviceDoc({
            documentIndex: 1,
            name: 'api',
            namespace: 'blue',
            ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
          serviceDoc({
            documentIndex: 2,
            name: 'api',
            namespace: 'green',
            ports: [{ name: 'http', port: 8080, targetPort: 8080, appProtocol: 'https' }],
          }),
          // explicit 'default' namespace remains distinct from omitted namespace
          serviceDoc({
            documentIndex: 3,
            name: 'api',
            namespace: 'default',
            ports: [{ name: 'http', port: 80, targetPort: 8080 }],
          }),
        ],
      }),
    });

    expect(result.removed).toEqual([]);
    expect(result.replaced).toEqual([
      expect.objectContaining({
        service: { apiVersion: 'v1', kind: 'Service', name: 'api', namespace: 'green' },
        port: 8080,
        beforePort: 80,
        portName: 'http',
        targetPort: 8080,
        beforeAppProtocol: 'http',
        afterAppProtocol: 'https',
      }),
    ]);
  });

  it('diagnoses and suppresses duplicate Service identities, duplicate port names, and unnamed ports on multiport Services', () => {
    const result = compareHelmServiceAppProtocolDrift({
      before: revision({
        templates: [
          {
            path: 'templates/dup-svc-1.yaml',
            documents: [
              serviceDoc({
                documentIndex: 0,
                name: 'dup-svc',
                namespace: 'prod',
                ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
              }),
            ],
          },
          {
            path: 'templates/dup-svc-2.yaml',
            documents: [
              serviceDoc({
                documentIndex: 0,
                name: 'dup-svc',
                namespace: 'prod',
                ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
              }),
            ],
          },
          {
            path: 'templates/multi.yaml',
            documents: [
              serviceDoc({
                documentIndex: 0,
                name: 'mixed-svc',
                namespace: 'prod',
                ports: [
                  {
                    name: 'dup-port',
                    port: 80,
                    targetPort: 8080,
                    protocol: 'TCP',
                    appProtocol: 'http',
                  },
                  {
                    name: 'dup-port',
                    port: 81,
                    targetPort: 8081,
                    protocol: 'UDP',
                    appProtocol: 'http',
                  },
                  { port: 9000, targetPort: 9000, appProtocol: 'http' },
                  { name: 'clean', port: 9090, targetPort: 9090, appProtocol: 'kubernetes.io/h2c' },
                ],
              }),
            ],
          },
        ],
      }),
      after: revision({
        templates: [
          {
            path: 'templates/dup-svc-1.yaml',
            documents: [
              serviceDoc({
                documentIndex: 0,
                name: 'dup-svc',
                namespace: 'prod',
                ports: [{ name: 'http', port: 80, targetPort: 8080 }],
              }),
            ],
          },
          {
            path: 'templates/multi.yaml',
            documents: [
              serviceDoc({
                documentIndex: 0,
                name: 'mixed-svc',
                namespace: 'prod',
                ports: [
                  { name: 'dup-port', port: 80, targetPort: 8080 },
                  { port: 9000, targetPort: 9000 },
                  { name: 'clean', port: 9090, targetPort: 9090 },
                ],
              }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    // Only the unambiguous 'clean' port on 'mixed-svc' is reported
    expect(result.removed).toEqual([
      expect.objectContaining({
        service: { apiVersion: 'v1', kind: 'Service', name: 'mixed-svc', namespace: 'prod' },
        portName: 'clean',
        port: 9090,
        beforeAppProtocol: 'kubernetes.io/h2c',
      }),
    ]);
    expect(result.replaced).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-port-identity',
        side: 'before',
        service: { apiVersion: 'v1', kind: 'Service', name: 'mixed-svc', namespace: 'prod' },
        portName: 'dup-port',
        ports: [80, 81],
        source: { templatePath: 'templates/multi.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'duplicate-service-identity',
        side: 'before',
        service: { apiVersion: 'v1', kind: 'Service', name: 'dup-svc', namespace: 'prod' },
        sources: [
          { templatePath: 'templates/dup-svc-1.yaml', documentIndex: 0 },
          { templatePath: 'templates/dup-svc-2.yaml', documentIndex: 0 },
        ],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-unnamed-port',
        side: 'after',
        service: { apiVersion: 'v1', kind: 'Service', name: 'mixed-svc', namespace: 'prod' },
        ports: [9000],
        source: { templatePath: 'templates/multi.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-unnamed-port',
        side: 'before',
        service: { apiVersion: 'v1', kind: 'Service', name: 'mixed-svc', namespace: 'prod' },
        ports: [9000],
        source: { templatePath: 'templates/multi.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive without findings when either render is incomplete or failed', () => {
    const result = compareHelmServiceAppProtocolDrift({
      before: revision({
        completeness: 'incomplete',
        documents: [
          serviceDoc({
            ports: [{ name: 'http', port: 80, targetPort: 8080, appProtocol: 'http' }],
          }),
        ],
      }),
      after: revision({
        completeness: 'failed',
        documents: [
          serviceDoc({
            ports: [{ name: 'http', port: 80, targetPort: 8080 }],
          }),
        ],
      }),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.removed).toEqual([]);
    expect(result.replaced).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        side: 'after',
        completeness: 'failed',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'render-unavailable',
        side: 'before',
        completeness: 'incomplete',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed, out-of-range, duplicate-source, mismatched-chart, and over-limit inputs', () => {
    // Mismatched chart names
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({ chartName: 'chart-a' }),
        after: revision({ chartName: 'chart-b' }),
      }),
    ).toThrow('invalid normalized input');

    // Path traversal (even when render is incomplete)
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({ completeness: 'incomplete', path: '../escape.yaml' }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');

    // Duplicate (templatePath, documentIndex) in same revision
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({
          documents: [
            serviceDoc({ documentIndex: 0, name: 'a' }),
            serviceDoc({ documentIndex: 0, name: 'b' }),
          ],
        }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');

    // Empty or whitespace appProtocol
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({
          documents: [serviceDoc({ ports: [{ name: 'http', port: 80, appProtocol: '' }] })],
        }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({
          documents: [serviceDoc({ ports: [{ name: 'http', port: 80, appProtocol: ' http ' }] })],
        }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');

    // Invalid port number
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({
          documents: [serviceDoc({ ports: [{ name: 'http', port: 70000, appProtocol: 'http' }] })],
        }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');

    // Invalid transport protocol
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({
          documents: [
            serviceDoc({
              ports: [
                {
                  name: 'http',
                  port: 80,
                  protocol: 'HTTP' as unknown as 'TCP',
                  appProtocol: 'http',
                },
              ],
            }),
          ],
        }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');

    // Explicit null ports on a Service
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({
          documents: [
            {
              documentIndex: 0,
              apiVersion: 'v1',
              kind: 'Service',
              name: 'api',
              ports: null as unknown as readonly HelmServiceAppProtocolPort[],
            },
          ],
        }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');

    // Over-limit template count
    const tooManyTemplates = Array.from(
      { length: HELM_SERVICE_APP_PROTOCOL_LIMIT + 1 },
      (_, i) => ({
        path: `templates/svc-${i}.yaml`,
        documents: [],
      }),
    );
    expect(() =>
      compareHelmServiceAppProtocolDrift({
        before: revision({ templates: tooManyTemplates }),
        after: revision(),
      }),
    ).toThrow('invalid normalized input');
  });
});
