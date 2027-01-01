import { describe, expect, it } from 'vitest';
import { findHelmServiceNodePortCollisions } from '../src/helm-service-nodeport-collisions.js';

function fixture(
  services: readonly {
    path: string;
    index: number;
    name: string;
    namespace: string;
    cluster?: string;
    ports: readonly { port: number; nodePort?: number; protocol?: string; name?: string }[];
  }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) {
  const documents = services.map((service) => ({
    templatePath: service.path,
    documentIndex: service.index,
    apiVersion: 'v1',
    kind: 'Service',
    name: service.name,
    namespace: service.namespace,
  }));
  const byPath = new Map<string, typeof documents>();
  for (const doc of documents)
    byPath.set(doc.templatePath, [...(byPath.get(doc.templatePath) ?? []), doc]);
  const chart = { name: 'demo', version: '1.0.0' };
  const renderRevision = 'render-1';
  return {
    inventory: {
      chart,
      renderRevision,
      completeness,
      templates: [...byPath].map(([path, docs]) => ({
        path,
        documents: docs.map(({ templatePath: _templatePath, ...doc }) => doc),
      })),
      validation: {
        chart,
        renderRevision,
        report: documents.map(({ templatePath, ...doc }) => ({
          path: templatePath,
          ...doc,
          status: 'valid' as const,
        })),
      },
    },
    services: services.map((service) => ({
      templatePath: service.path,
      documentIndex: service.index,
      cluster: service.cluster ?? 'cluster-a',
      ports: service.ports,
    })),
  };
}
const svc = (
  index: number,
  name: string,
  namespace: string,
  ports: { port: number; nodePort?: number; protocol?: string; name?: string }[],
  cluster?: string,
) => ({
  path: `templates/${name}.yaml`,
  index,
  name,
  namespace,
  ports,
  ...(cluster ? { cluster } : {}),
});

describe('findHelmServiceNodePortCollisions', () => {
  it('reports two and three cross-namespace claimants in deterministic pairs with identities', () => {
    const input = fixture([
      svc(0, 'zeta', 'west', [{ port: 8080, nodePort: 31000, name: 'http' }]),
      svc(0, 'alpha', 'east', [{ port: 80, nodePort: 31000 }]),
      svc(0, 'middle', 'north', [{ port: 443, nodePort: 31000, protocol: 'TCP', name: 'secure' }]),
    ]);
    const result = findHelmServiceNodePortCollisions(input);
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.collisions).toHaveLength(3);
    expect(result.collisions[0]).toMatchObject({
      cluster: 'cluster-a',
      protocol: 'TCP',
      nodePort: 31000,
      first: { service: { name: 'alpha', namespace: 'east' }, portIndex: 0, servicePort: 80 },
      second: { service: { name: 'middle', namespace: 'north' }, servicePortName: 'secure' },
    });
    expect(findHelmServiceNodePortCollisions(input)).toEqual(result);
  });

  it('retains original port indexes when input order is reversed', () => {
    const result = findHelmServiceNodePortCollisions(
      fixture([
        svc(0, 'one', 'a', [
          { port: 1, nodePort: 30000 },
          { port: 2, nodePort: 30001 },
        ]),
        svc(0, 'two', 'b', [
          { port: 3, nodePort: 30001 },
          { port: 4, nodePort: 30000 },
        ]),
      ]),
    );
    expect(
      result.collisions.map((c) => [c.nodePort, c.first.portIndex, c.second.portIndex]),
    ).toEqual([
      [30000, 0, 1],
      [30001, 1, 0],
    ]);
  });

  it('compares only declared matching clusters and supported matching protocols', () => {
    const result = findHelmServiceNodePortCollisions(
      fixture([
        svc(0, 'tcp', 'a', [{ port: 80, nodePort: 30000 }], 'cluster-a'),
        svc(0, 'udp', 'b', [{ port: 80, nodePort: 30000, protocol: 'UDP' }], 'cluster-a'),
        svc(0, 'other-cluster', 'c', [{ port: 80, nodePort: 30000 }], 'cluster-b'),
        svc(0, 'unsupported', 'd', [{ port: 80, nodePort: 30000, protocol: 'DCCP' }], 'cluster-a'),
      ]),
    );
    expect(result.collisions).toEqual([]);
  });

  it('ignores dynamic nodePorts and targetPort-only numeric matches', () => {
    const result = findHelmServiceNodePortCollisions(
      fixture([
        svc(0, 'one', 'a', [{ port: 30000 }, { port: 30000, nodePort: 0 }]),
        svc(0, 'two', 'b', [{ port: 80, nodePort: 31000 }]),
      ]),
    );
    expect(result.collisions).toEqual([]);
  });

  it('emits no evidence for incomplete inventory', () => {
    const result = findHelmServiceNodePortCollisions(
      fixture(
        [
          svc(0, 'one', 'a', [{ port: 80, nodePort: 30000 }]),
          svc(0, 'two', 'b', [{ port: 81, nodePort: 30000 }]),
        ],
        'incomplete',
      ),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.collisions).toEqual([]);
    expect(result.evidenceLevel).toBeNull();
  });
});
