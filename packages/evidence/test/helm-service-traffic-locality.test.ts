import { describe, expect, it } from 'vitest';
import { inspectHelmServiceTrafficLocality } from '../src/helm-service-traffic-locality.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const doc = (documentIndex: number, kind: string, name: string, namespace = 'demo') => ({
  documentIndex,
  apiVersion: kind === 'Service' ? 'v1' : 'apps/v1',
  kind,
  name,
  namespace,
});
const inventory = (documents: ReturnType<typeof doc>[]) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness: 'complete',
    templates: [{ path: 'templates/app.yaml', documents }],
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const source = (documentIndex: number) => ({
  templatePath: 'templates/app.yaml',
  documentIndex,
});
const workload = (
  documentIndex: number,
  labels: Record<string, string>,
  allowedNodes?: string[],
) => ({ ...source(documentIndex), labels, ...(allowedNodes ? { allowedNodes } : {}) });
const service = (
  documentIndex: number,
  selector: Record<string, string>,
  policy: 'Local' | 'Cluster' = 'Local',
) => ({ ...source(documentIndex), selector, internalTrafficPolicy: policy });
const client = (documentIndex: number, allowedNodes: string[], namespace = 'demo') => ({
  ...source(documentIndex),
  namespace,
  allowedNodes,
});
const inspect = (
  inv: ReturnType<typeof inventory>,
  services: ReturnType<typeof service>[],
  workloads: ReturnType<typeof workload>[],
  clients: ReturnType<typeof client>[],
) =>
  inspectHelmServiceTrafficLocality({
    inventory: inv,
    effectiveNamespace: 'demo',
    services,
    workloads,
    clients,
  });

describe('Helm Service traffic locality', () => {
  it('reports every selected workload with disjoint finite placement and stable source identities', () => {
    const result = inspect(
      inventory([
        doc(0, 'Service', 'api'),
        doc(1, 'Deployment', 'api-a'),
        doc(2, 'Deployment', 'api-b'),
        doc(3, 'Deployment', 'caller'),
      ]),
      [service(0, { app: 'api' })],
      [
        workload(1, { app: 'api' }, ['node-b']),
        workload(2, { app: 'api', tier: 'backend' }, ['node-c']),
      ],
      [client(3, ['node-a'])],
    );
    expect(result).toMatchObject({
      schemaVersion: 'helm-service-traffic-locality/v1',
      evidenceLevel: 'static_tool',
      renderRevision: 'render-one',
      findings: [
        {
          code: 'service-local-endpoint-placement-conflict',
          service: { name: 'api', namespace: 'demo' },
          workload: { name: 'api-a', namespace: 'demo' },
          client: { name: 'caller', namespace: 'demo' },
          intersection: [],
        },
        {
          code: 'service-local-endpoint-placement-conflict',
          workload: { name: 'api-b', namespace: 'demo' },
        },
      ],
    });
    expect(result.findings[0]?.serviceSource).toEqual({
      templatePath: 'templates/app.yaml',
      documentIndex: 0,
    });
    expect(result.findings[0]?.workloadSource.documentIndex).toBe(1);
  });

  it('omits findings for an overlapping node and cluster-wide policy', () => {
    const inv = inventory([
      doc(0, 'Service', 'local'),
      doc(1, 'Service', 'cluster'),
      doc(2, 'Deployment', 'api'),
      doc(3, 'Deployment', 'caller'),
    ]);
    const result = inspect(
      inv,
      [service(0, { app: 'api' }), service(1, { app: 'api' }, 'Cluster')],
      [workload(2, { app: 'api' }, ['node-a', 'node-b'])],
      [client(3, ['node-a'])],
    );
    expect(result.findings).toEqual([]);
  });

  it('does not treat empty selectors or unknown placements as proof of conflict', () => {
    const inv = inventory([
      doc(0, 'Service', 'api'),
      doc(1, 'Deployment', 'api'),
      doc(2, 'Deployment', 'caller'),
    ]);
    expect(
      inspect(inv, [service(0, {})], [workload(1, {}, ['node-b'])], [client(2, ['node-a'])])
        .findings,
    ).toEqual([]);
    expect(
      inspect(
        inv,
        [service(0, { app: 'api' })],
        [workload(1, { app: 'api' })],
        [client(2, ['node-a'])],
      ).findings,
    ).toEqual([]);
  });

  it('keeps identical labels in two namespaces separate', () => {
    const inv = inventory([
      doc(0, 'Service', 'api', 'blue'),
      doc(1, 'Service', 'api', 'green'),
      doc(2, 'Deployment', 'backend', 'blue'),
      doc(3, 'Deployment', 'backend', 'green'),
      doc(4, 'Deployment', 'caller', 'blue'),
      doc(5, 'Deployment', 'caller', 'green'),
    ]);
    const result = inspect(
      inv,
      [service(0, { app: 'api' }), service(1, { app: 'api' })],
      [workload(2, { app: 'api' }, ['blue-node']), workload(3, { app: 'api' }, ['green-node'])],
      [client(4, ['client-node'], 'blue'), client(5, ['client-node'], 'green')],
    );
    expect(
      result.findings.map((finding) => [
        finding.service.namespace,
        finding.workload.namespace,
        finding.client.namespace,
      ]),
    ).toEqual([
      ['blue', 'blue', 'blue'],
      ['green', 'green', 'green'],
    ]);
  });

  it('rejects duplicate and unbound source identities', () => {
    const inv = inventory([
      doc(0, 'Service', 'api'),
      doc(1, 'Deployment', 'api'),
      doc(2, 'Deployment', 'caller'),
    ]);
    expect(() =>
      inspect(inv, [service(0, { app: 'api' }), service(0, { app: 'api' })], [], []),
    ).toThrow('invalid normalized input');
    expect(() => inspect(inv, [service(4, { app: 'api' })], [], [])).toThrow(
      'invalid normalized input',
    );
  });
});
