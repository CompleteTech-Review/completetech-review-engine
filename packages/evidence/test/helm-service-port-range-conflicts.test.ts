import { describe, expect, it } from 'vitest';
import {
  findHelmServicePortRangeConflicts,
  type HelmNodePortAllocationScope,
  type HelmServicePortRangeCompleteness,
  type HelmServicePortRangeDocument,
  type HelmServicePortRangeTemplate,
} from '../src/helm-service-port-range-conflicts.js';

const serviceDoc = (
  documentIndex: number,
  name: string,
  spec: HelmServicePortRangeDocument['spec'],
  namespace?: string,
): HelmServicePortRangeDocument => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Service',
  name,
  ...(namespace === undefined ? {} : { namespace }),
  spec,
});

const render = (
  templates: readonly HelmServicePortRangeTemplate[],
  options: {
    completeness?: HelmServicePortRangeCompleteness;
    allocationScope?: HelmNodePortAllocationScope;
  } = {},
) => ({
  completeness: options.completeness ?? 'complete',
  allocationScope: options.allocationScope ?? 'cluster',
  templates,
});

describe('Helm Service NodePort conflict detection', () => {
  it('detects same-port claims by two Services in different namespaces', () => {
    const result = findHelmServicePortRangeConflicts(
      render([
        {
          path: 'templates/frontend.yaml',
          documents: [
            serviceDoc(
              1,
              'web',
              {
                type: 'NodePort',
                ports: [{ name: 'http', port: 80, nodePort: 30080, protocol: 'TCP' }],
              },
              'ns-b',
            ),
          ],
        },
        {
          path: 'templates/api.yaml',
          documents: [
            serviceDoc(
              0,
              'api',
              {
                type: 'LoadBalancer',
                ports: [{ name: 'api', port: 8080, nodePort: 30080, protocol: 'TCP' }],
              },
              'ns-a',
            ),
          ],
        },
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.conflicts).toEqual([
      {
        code: 'node-port-conflict',
        nodePort: 30080,
        protocol: 'TCP',
        scope: 'cross-service',
        claims: [
          {
            templatePath: 'templates/api.yaml',
            documentIndex: 0,
            name: 'api',
            namespace: 'ns-a',
            serviceType: 'LoadBalancer',
            portIndex: 0,
            port: 8080,
            portName: 'api',
            protocol: 'TCP',
            protocolDefaulted: false,
          },
          {
            templatePath: 'templates/frontend.yaml',
            documentIndex: 1,
            name: 'web',
            namespace: 'ns-b',
            serviceType: 'NodePort',
            portIndex: 0,
            port: 80,
            portName: 'http',
            protocol: 'TCP',
            protocolDefaulted: false,
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('detects collisions between two port entries within one Service', () => {
    const result = findHelmServicePortRangeConflicts(
      render([
        {
          path: 'templates/gateway.yaml',
          documents: [
            serviceDoc(
              0,
              'gateway',
              {
                type: 'NodePort',
                ports: [
                  { name: 'http', port: 80, nodePort: 30443, protocol: 'TCP' },
                  { name: 'alt', port: 8080, nodePort: 30443, protocol: 'TCP' },
                ],
              },
              'prod',
            ),
          ],
        },
      ]),
    );

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toEqual({
      code: 'node-port-conflict',
      nodePort: 30443,
      protocol: 'TCP',
      scope: 'same-service',
      claims: [
        {
          templatePath: 'templates/gateway.yaml',
          documentIndex: 0,
          name: 'gateway',
          namespace: 'prod',
          serviceType: 'NodePort',
          portIndex: 0,
          port: 80,
          portName: 'http',
          protocol: 'TCP',
          protocolDefaulted: false,
        },
        {
          templatePath: 'templates/gateway.yaml',
          documentIndex: 0,
          name: 'gateway',
          namespace: 'prod',
          serviceType: 'NodePort',
          portIndex: 1,
          port: 8080,
          portName: 'alt',
          protocol: 'TCP',
          protocolDefaulted: false,
        },
      ],
      evidenceLevel: 'static_tool',
    });
  });

  it('distinguishes protocols and defaults omitted protocol to TCP', () => {
    const result = findHelmServicePortRangeConflicts(
      render([
        {
          path: 'templates/services.yaml',
          documents: [
            serviceDoc(
              0,
              'dns',
              {
                type: 'NodePort',
                ports: [
                  { name: 'dns-tcp', port: 53, nodePort: 30053 },
                  { name: 'dns-udp', port: 53, nodePort: 30053, protocol: 'UDP' },
                  { name: 'dns-sctp', port: 53, nodePort: 30053, protocol: 'SCTP' },
                ],
              },
              'kube-system',
            ),
            serviceDoc(
              1,
              'dns-mirror',
              {
                type: 'NodePort',
                ports: [{ name: 'mirror', port: 53, nodePort: 30053, protocol: 'TCP' }],
              },
              'ops',
            ),
          ],
        },
      ]),
    );

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]!.nodePort).toBe(30053);
    expect(result.conflicts[0]!.protocol).toBe('TCP');
    expect(result.conflicts[0]!.claims).toMatchObject([
      {
        name: 'dns',
        namespace: 'kube-system',
        portName: 'dns-tcp',
        protocol: 'TCP',
        protocolDefaulted: true,
      },
      {
        name: 'dns-mirror',
        namespace: 'ops',
        portName: 'mirror',
        protocol: 'TCP',
        protocolDefaulted: false,
      },
    ]);
  });

  it('distinguishes automatic allocation and ordinary service ports from explicit node ports', () => {
    const result = findHelmServicePortRangeConflicts(
      render([
        {
          path: 'templates/auto.yaml',
          documents: [
            serviceDoc(
              0,
              'auto-a',
              {
                type: 'NodePort',
                ports: [
                  { name: 'omitted', port: 80 },
                  { name: 'zero', port: 443, nodePort: 0 },
                ],
              },
              'ns-a',
            ),
            serviceDoc(
              1,
              'auto-b',
              {
                type: 'LoadBalancer',
                ports: [{ name: 'lb-auto', port: 80 }],
              },
              'ns-b',
            ),
            serviceDoc(
              2,
              'cluster-svc',
              {
                type: 'ClusterIP',
                ports: [{ name: 'http', port: 80 }],
              },
              'ns-c',
            ),
            serviceDoc(
              3,
              'default-type-svc',
              {
                ports: [{ name: 'http', port: 80 }],
              },
              'ns-d',
            ),
          ],
        },
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.conflicts).toEqual([]);
    expect(result.automaticAllocationCount).toBe(3);
    expect(result.ordinaryPortCount).toBe(2);
    expect(result.nonAllocatingNodePortCount).toBe(0);
  });

  it('ignores nonallocating Service types and disabled LoadBalancer node ports', () => {
    const result = findHelmServicePortRangeConflicts(
      render([
        {
          path: 'templates/nonalloc.yaml',
          documents: [
            serviceDoc(
              0,
              'cluster-stray',
              {
                type: 'ClusterIP',
                ports: [{ port: 80, nodePort: 30080 }],
              },
              'ns-a',
            ),
            serviceDoc(
              1,
              'external-stray',
              {
                type: 'ExternalName',
                ports: [{ port: 80, nodePort: 30080 }],
              },
              'ns-b',
            ),
            serviceDoc(
              2,
              'lb-disabled',
              {
                type: 'LoadBalancer',
                allocateLoadBalancerNodePorts: false,
                ports: [{ port: 80, nodePort: 30080 }],
              },
              'ns-c',
            ),
            serviceDoc(
              3,
              'real-nodeport',
              {
                type: 'NodePort',
                ports: [{ port: 80, nodePort: 30080 }],
              },
              'ns-d',
            ),
          ],
        },
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.conflicts).toEqual([]);
    expect(result.nonAllocatingNodePortCount).toBe(3);
  });

  it('deduplicates identical duplicate document observations without false conflicts', () => {
    const shared = serviceDoc(
      0,
      'web',
      {
        type: 'NodePort',
        ports: [{ name: 'http', port: 80, nodePort: 30080, protocol: 'TCP' }],
      },
      'prod',
    );
    const result = findHelmServicePortRangeConflicts(
      render([
        { path: 'templates/web.yaml', documents: [shared] },
        { path: 'templates/web.yaml', documents: [shared] },
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.conflicts).toEqual([]);
    expect(result.duplicateObservationCount).toBe(1);
  });

  it('does not infer a default namespace when omitted', () => {
    const result = findHelmServicePortRangeConflicts(
      render([
        {
          path: 'templates/a.yaml',
          documents: [
            serviceDoc(0, 'svc-a', {
              type: 'NodePort',
              ports: [{ port: 80, nodePort: 30090 }],
            }),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            serviceDoc(
              0,
              'svc-b',
              {
                type: 'NodePort',
                ports: [{ port: 80, nodePort: 30090 }],
              },
              'default',
            ),
          ],
        },
      ]),
    );

    expect(result.conflicts).toHaveLength(1);
    expect('namespace' in result.conflicts[0]!.claims[0]!).toBe(false);
    expect(result.conflicts[0]!.claims[1]!.namespace).toBe('default');
  });

  it('treats cluster-specific allowed port ranges as out of scope and checks any valid port', () => {
    const result = findHelmServicePortRangeConflicts(
      render([
        {
          path: 'templates/custom-range.yaml',
          documents: [
            serviceDoc(0, 'svc-a', {
              type: 'NodePort',
              ports: [{ port: 80, nodePort: 20001 }],
            }),
            serviceDoc(1, 'svc-b', {
              type: 'NodePort',
              ports: [{ port: 80, nodePort: 20001 }],
            }),
          ],
        },
      ]),
    );

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]!.nodePort).toBe(20001);
  });

  it('returns inconclusive when render completeness is incomplete or failed', () => {
    const templates = [
      {
        path: 'templates/a.yaml',
        documents: [
          serviceDoc(0, 'svc-a', { type: 'NodePort', ports: [{ port: 80, nodePort: 30080 }] }),
          serviceDoc(1, 'svc-b', { type: 'NodePort', ports: [{ port: 80, nodePort: 30080 }] }),
        ],
      },
    ];

    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = findHelmServicePortRangeConflicts(render(templates, { completeness }));
      expect(result.status).toBe('inconclusive');
      expect(result.conflicts).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
      expect(result.evidenceCeiling).toBe('static_tool');
    }
  });

  it('returns inconclusive when allocation scope is unknown', () => {
    const templates = [
      {
        path: 'templates/a.yaml',
        documents: [
          serviceDoc(0, 'svc-a', { type: 'NodePort', ports: [{ port: 80, nodePort: 30080 }] }),
          serviceDoc(1, 'svc-b', { type: 'NodePort', ports: [{ port: 80, nodePort: 30080 }] }),
        ],
      },
    ];

    const result = findHelmServicePortRangeConflicts(
      render(templates, { allocationScope: 'unknown' }),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.conflicts).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'allocation-scope-unknown', evidenceLevel: 'static_tool' },
    ]);

    const both = findHelmServicePortRangeConflicts(
      render(templates, { completeness: 'incomplete', allocationScope: 'unknown' }),
    );
    expect(both.status).toBe('inconclusive');
    expect(both.diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      { code: 'allocation-scope-unknown', evidenceLevel: 'static_tool' },
    ]);
  });

  it('produces deterministic output independent of input ordering', () => {
    const docA = serviceDoc(
      0,
      'svc-a',
      {
        type: 'NodePort',
        ports: [
          { port: 80, nodePort: 30100, protocol: 'UDP' },
          { port: 443, nodePort: 30050, protocol: 'TCP' },
        ],
      },
      'ns-a',
    );
    const docB = serviceDoc(
      2,
      'svc-b',
      {
        type: 'NodePort',
        ports: [
          { port: 80, nodePort: 30100, protocol: 'UDP' },
          { port: 443, nodePort: 30050, protocol: 'TCP' },
        ],
      },
      'ns-b',
    );

    const first = findHelmServicePortRangeConflicts(
      render([
        { path: 'templates/z.yaml', documents: [docB] },
        { path: 'templates/a.yaml', documents: [docA] },
      ]),
    );
    const second = findHelmServicePortRangeConflicts(
      render([
        { path: 'templates/a.yaml', documents: [docA] },
        { path: 'templates/z.yaml', documents: [docB] },
      ]),
    );

    expect(first).toEqual(second);
    expect(first.conflicts.map((conflict) => [conflict.nodePort, conflict.protocol])).toEqual([
      [30050, 'TCP'],
      [30100, 'UDP'],
    ]);
  });

  it('rejects malformed, contradictory, and out-of-bounds inputs', () => {
    // Non-object root
    expect(() =>
      findHelmServicePortRangeConflicts(
        null as unknown as Parameters<typeof findHelmServicePortRangeConflicts>[0],
      ),
    ).toThrow('invalid normalized input');

    // Bad completeness / scope
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([], { completeness: 'partial' as HelmServicePortRangeCompleteness }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([], { allocationScope: 'namespace' as HelmNodePortAllocationScope }),
      ),
    ).toThrow('invalid normalized input');

    // Path traversal
    expect(() =>
      findHelmServicePortRangeConflicts(render([{ path: '../secret.yaml', documents: [] }])),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts(render([{ path: '/abs.yaml', documents: [] }])),
    ).toThrow('invalid normalized input');

    // Invalid document metadata
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [
              {
                ...serviceDoc(0, 'svc', { type: 'NodePort' }),
                kind: 'ConfigMap' as 'Service',
              },
            ],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');

    // Null spec.type or spec.ports
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [serviceDoc(0, 'svc', { type: null as unknown as 'NodePort' })],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [serviceDoc(0, 'svc', { ports: null as unknown as [] })],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');

    // Invalid port / nodePort / protocol / serviceType / allocateLoadBalancerNodePorts
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [serviceDoc(0, 'svc', { type: 'NodePort', ports: [{ port: 0 }] })],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [
              serviceDoc(0, 'svc', { type: 'NodePort', ports: [{ port: 80, nodePort: 65536 }] }),
            ],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [
              serviceDoc(0, 'svc', {
                type: 'NodePort',
                ports: [{ port: 80, nodePort: 30080, protocol: 'ICMP' as 'TCP' }],
              }),
            ],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [
              serviceDoc(0, 'svc', {
                type: 'ExternalIP' as 'NodePort',
                ports: [{ port: 80 }],
              }),
            ],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [
              serviceDoc(0, 'svc', {
                type: 'LoadBalancer',
                allocateLoadBalancerNodePorts: 'false' as unknown as boolean,
              }),
            ],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');

    // Contradictory duplicate observation for the same (templatePath, documentIndex)
    expect(() =>
      findHelmServicePortRangeConflicts(
        render([
          {
            path: 'templates/a.yaml',
            documents: [
              serviceDoc(0, 'svc', { type: 'NodePort', ports: [{ port: 80, nodePort: 30080 }] }),
            ],
          },
          {
            path: 'templates/a.yaml',
            documents: [
              serviceDoc(0, 'svc', { type: 'NodePort', ports: [{ port: 80, nodePort: 30081 }] }),
            ],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');

    // Template count bound exceeded
    const tooManyTemplates = Array.from({ length: 10_001 }, (_, i) => ({
      path: `templates/t-${i}.yaml`,
      documents: [],
    }));
    expect(() => findHelmServicePortRangeConflicts(render(tooManyTemplates))).toThrow(
      'invalid normalized input',
    );
  });
});
