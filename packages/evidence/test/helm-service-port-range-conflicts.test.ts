import { describe, expect, it } from 'vitest';
import { findHelmServicePortRangeConflicts } from '../src/helm-service-port-range-conflicts.js';
import type { HelmServicePortObservation } from '../src/helm-service-port-range-conflicts.js';
import type { ManifestResource } from '../src/manifest-validation-evidence.js';

const chart = { name: 'shop', version: '2.1.0' };
const service = (documentIndex: number, name: string, namespace?: string): ManifestResource => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Service',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const render = (
  documents: ManifestResource[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({
  chart,
  renderRevision: 'render-1',
  completeness,
  templates: [{ path: 'templates/services.yaml', documents }],
  validation: { chart, renderRevision: 'render-1', report: [] },
});
const observation = (
  documentIndex: number,
  serviceType: 'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName',
  ports: HelmServicePortObservation['ports'],
  options: { allocateLoadBalancerNodePorts?: boolean } = {},
) => ({
  templatePath: 'templates/services.yaml',
  documentIndex,
  serviceType,
  ports,
  ...(options.allocateLoadBalancerNodePorts === undefined
    ? {}
    : { allocateLoadBalancerNodePorts: options.allocateLoadBalancerNodePorts }),
});
const review = (
  documents: ManifestResource[],
  services: ReturnType<typeof observation>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  findHelmServicePortRangeConflicts({
    inventory: render(documents, completeness),
    effectiveNamespace: 'default',
    services,
  });

describe('Helm explicit NodePort conflicts', () => {
  it('reports same protocol claims across namespaces with both chart locations', () => {
    const result = review(
      [service(0, 'web', 'blue'), service(1, 'api', 'green')],
      [
        observation(0, 'NodePort', [{ port: 80, nodePort: 31000 }]),
        observation(1, 'NodePort', [{ port: 80, nodePort: 31000 }]),
      ],
    );
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        code: 'node-port-conflict',
        nodePort: 31000,
        protocol: 'TCP',
        claims: [
          expect.objectContaining({
            namespace: 'blue',
            service: 'web',
            templatePath: 'templates/services.yaml',
            documentIndex: 0,
            portIndex: 0,
          }),
          expect.objectContaining({
            namespace: 'green',
            service: 'api',
            templatePath: 'templates/services.yaml',
            documentIndex: 1,
            portIndex: 0,
          }),
        ],
      }),
    ]);
  });

  it('finds duplicate entries within one Service, defaults omitted protocol to TCP, and separates protocols', () => {
    const result = review(
      [service(0, 'multi', 'blue'), service(1, 'udp', 'green'), service(2, 'tcp', 'red')],
      [
        observation(0, 'NodePort', [
          { port: 80, nodePort: 31001 },
          { port: 81, nodePort: 31001 },
        ]),
        observation(1, 'NodePort', [{ port: 53, nodePort: 31002, protocol: 'UDP' }]),
        observation(2, 'NodePort', [{ port: 53, nodePort: 31002 }]),
      ],
    );
    expect(result.conflicts.map(({ nodePort, protocol }) => [nodePort, protocol])).toEqual([
      [31001, 'TCP'],
    ]);
    expect(result.conflicts[0]?.claims).toHaveLength(2);
  });

  it('ignores automatic allocation, ordinary service ports, and nonallocating types', () => {
    const result = review(
      [service(0, 'auto'), service(1, 'cluster'), service(2, 'external'), service(3, 'lb')],
      [
        observation(0, 'NodePort', [{ port: 80 }]),
        observation(1, 'ClusterIP', [{ port: 80, nodePort: 31003 }]),
        observation(2, 'ExternalName', [{ port: 80, nodePort: 31003 }]),
        observation(3, 'LoadBalancer', [{ port: 80, nodePort: 31003 }], {
          allocateLoadBalancerNodePorts: false,
        }),
      ],
    );
    expect(result.conflicts).toEqual([]);
  });

  it('deduplicates repeated observations, sorts output, and reports only in complete known scope', () => {
    const docs = [service(0, 'a', 'blue'), service(1, 'b', 'green')];
    const observations = [
      observation(1, 'NodePort', [{ port: 81, nodePort: 31004 }]),
      observation(0, 'NodePort', [{ port: 80, nodePort: 31004 }]),
    ];
    const result = review(docs, [...observations, observations[1]!]);
    expect(result.conflicts[0]?.claims).toHaveLength(2);
    expect(review(docs, [...observations].reverse()).conflicts).toEqual(result.conflicts);
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = review(docs, observations, completeness);
      expect(result.status).toBe('inconclusive');
      expect(result.conflicts).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
    }
  });

  it('rejects malformed, duplicate-source, mismatched and oversized normalized input', () => {
    const docs = [service(0, 'a')];
    expect(() =>
      review(docs, [observation(0, 'NodePort', [{ port: 0, nodePort: 31000 }])]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(docs, [observation(0, 'NodePort', [{ port: 80, nodePort: 65536 }])]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(docs, [observation(0, 'NodePort', [{ port: 80, protocol: 'ICMP' as never }])]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(docs, [observation(1, 'NodePort', [{ port: 80, nodePort: 31000 }])]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(docs, [
        observation(0, 'NodePort', [{ port: 80, nodePort: 31000 }]),
        observation(0, 'NodePort', [{ port: 81, nodePort: 31000 }]),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServicePortRangeConflicts({
        inventory: render(docs),
        effectiveNamespace: 'default',
        services: Array(10_001).fill(observation(0, 'NodePort', [])),
      }),
    ).toThrow('invalid normalized input');
  });
});
