import { describe, expect, it } from 'vitest';
import {
  findHelmPodPortHostCollisions,
  type HelmPodPortHostDocument,
} from '../src/helm-pod-port-host-collisions.js';

function makeInventory(
  documents: readonly {
    templatePath: string;
    documentIndex: number;
    apiVersion?: string;
    kind?: string;
    name: string;
    namespace?: string;
  }[],
  options: {
    chartName?: string;
    chartVersion?: string;
    renderRevision?: string;
    validationChartName?: string;
    validationChartVersion?: string;
    validationRevision?: string;
    completeness?: 'complete' | 'incomplete' | 'failed';
  } = {},
) {
  const byPath = new Map<
    string,
    {
      documentIndex: number;
      apiVersion: string;
      kind: string;
      name: string;
      namespace?: string;
    }[]
  >();
  for (const doc of documents) {
    const list = byPath.get(doc.templatePath) ?? [];
    list.push({
      documentIndex: doc.documentIndex,
      apiVersion: doc.apiVersion ?? 'v1',
      kind: doc.kind ?? 'Pod',
      name: doc.name,
      ...(doc.namespace === undefined ? {} : { namespace: doc.namespace }),
    });
    byPath.set(doc.templatePath, list);
  }
  const templates = [...byPath.entries()].map(([path, docs]) => ({ path, documents: docs }));
  const report = documents.map((doc) => ({
    path: doc.templatePath,
    documentIndex: doc.documentIndex,
    apiVersion: doc.apiVersion ?? 'v1',
    kind: doc.kind ?? 'Pod',
    name: doc.name,
    ...(doc.namespace === undefined ? {} : { namespace: doc.namespace }),
    status: 'valid' as const,
  }));
  const chart = {
    name: options.chartName ?? 'demo-chart',
    version: options.chartVersion ?? '1.0.0',
  };
  const renderRevision = options.renderRevision ?? 'rev-1';
  return {
    chart,
    renderRevision,
    completeness: options.completeness ?? ('complete' as const),
    templates,
    validation: {
      chart: {
        name: options.validationChartName ?? chart.name,
        version: options.validationChartVersion ?? chart.version,
      },
      renderRevision: options.validationRevision ?? renderRevision,
      report,
    },
  };
}

function makePodDoc(
  overrides: Partial<HelmPodPortHostDocument> & Pick<HelmPodPortHostDocument, 'containers'>,
): HelmPodPortHostDocument {
  return {
    templatePath: 'templates/pod.yaml',
    documentIndex: 0,
    ...overrides,
  };
}

describe('findHelmPodPortHostCollisions', () => {
  it('detects duplicate hostPort pairs across regular containers and defaults omitted protocol to TCP', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api', namespace: 'prod' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            { name: 'web', ports: [{ containerPort: 8080, hostPort: 8080 }] },
            { name: 'proxy', ports: [{ containerPort: 8081, hostPort: 8080, protocol: 'TCP' }] },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.collisions).toEqual([
      {
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        workload: { apiVersion: 'v1', kind: 'Pod', name: 'api', namespace: 'prod' },
        protocol: 'TCP',
        hostPort: 8080,
        overlapKind: 'exact-address',
        first: {
          container: 'proxy',
          portIndex: 0,
          hostPort: 8080,
          protocol: 'TCP',
          hostIP: '0.0.0.0',
          hostIPSource: 'omitted-wildcard',
        },
        second: {
          container: 'web',
          portIndex: 0,
          hostPort: 8080,
          protocol: 'TCP',
          hostIP: '0.0.0.0',
          hostIPSource: 'omitted-wildcard',
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('detects duplicate hostPort pairs within the same regular container', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'solo' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            {
              name: 'app',
              ports: [
                { hostPort: 9090, hostIP: '127.0.0.1' },
                { hostPort: 9090, hostIP: '127.0.0.1', protocol: 'TCP' },
              ],
            },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]).toMatchObject({
      overlapKind: 'exact-address',
      first: { container: 'app', portIndex: 0, hostIP: '127.0.0.1', hostIPSource: 'explicit' },
      second: { container: 'app', portIndex: 1, hostIP: '127.0.0.1', hostIPSource: 'explicit' },
    });
  });

  it('ignores omitted and zero hostPort declarations', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'no-hostport' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            { name: 'a', ports: [{ containerPort: 8080 }, { containerPort: 8081, hostPort: 0 }] },
            { name: 'b', ports: [{ containerPort: 8080, hostPort: 0 }] },
            { name: 'c' },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not collide same hostPort number on UDP and TCP', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'dual-proto' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            { name: 'tcp-srv', ports: [{ hostPort: 53, protocol: 'TCP' }] },
            { name: 'udp-srv', ports: [{ hostPort: 53, protocol: 'UDP' }] },
            { name: 'sctp-srv', ports: [{ hostPort: 53, protocol: 'SCTP' }] },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not collide distinct specific IPv4 host addresses on the same port and protocol', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'distinct-ip' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            { name: 'a', ports: [{ hostPort: 8443, hostIP: '127.0.0.1' }] },
            { name: 'b', ports: [{ hostPort: 8443, hostIP: '127.0.0.2' }] },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('detects overlap between explicit IPv4 wildcard and specific IPv4 binding', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'wildcard' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            { name: 'all', ports: [{ hostPort: 8080, hostIP: '0.0.0.0' }] },
            { name: 'local', ports: [{ hostPort: 8080, hostIP: '127.0.0.1' }] },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]).toMatchObject({
      protocol: 'TCP',
      hostPort: 8080,
      overlapKind: 'wildcard-overlap',
      first: { container: 'all', hostIP: '0.0.0.0', hostIPSource: 'explicit' },
      second: { container: 'local', hostIP: '127.0.0.1', hostIPSource: 'explicit' },
      evidenceLevel: 'static_tool',
    });
  });

  it('detects overlap between omitted hostIP wildcard and specific IPv4 binding', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'omitted-wildcard' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            { name: 'all', ports: [{ hostPort: 8080 }] },
            { name: 'local', ports: [{ hostPort: 8080, hostIP: '10.0.0.5' }] },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]).toMatchObject({
      overlapKind: 'wildcard-overlap',
      first: { container: 'all', hostIP: '0.0.0.0', hostIPSource: 'omitted-wildcard' },
      second: { container: 'local', hostIP: '10.0.0.5', hostIPSource: 'explicit' },
    });
  });

  it('ignores unrelated workload templates and does not compare across separate Pods', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        {
          templatePath: 'templates/deploy.yaml',
          documentIndex: 0,
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'web',
        },
        {
          templatePath: 'templates/svc.yaml',
          documentIndex: 0,
          apiVersion: 'v1',
          kind: 'Service',
          name: 'web',
        },
        { templatePath: 'templates/pod-a.yaml', documentIndex: 0, name: 'pod-a' },
        { templatePath: 'templates/pod-b.yaml', documentIndex: 0, name: 'pod-b' },
      ]),
      documents: [
        {
          templatePath: 'templates/deploy.yaml',
          documentIndex: 0,
          containers: [
            { name: 'c1', ports: [{ hostPort: 8080 }] },
            { name: 'c2', ports: [{ hostPort: 8080 }] },
          ],
        },
        {
          templatePath: 'templates/pod-a.yaml',
          documentIndex: 0,
          containers: [{ name: 'c1', ports: [{ hostPort: 8080 }] }],
        },
        {
          templatePath: 'templates/pod-b.yaml',
          documentIndex: 0,
          containers: [{ name: 'c1', ports: [{ hostPort: 8080 }] }],
        },
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('marks unsupported IPv6 and ambiguous hostIP forms inconclusive', () => {
    const result = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'ambiguous' },
      ]),
      documents: [
        makePodDoc({
          containers: [
            { name: 'v6', ports: [{ hostPort: 8080, hostIP: '::1' }] },
            { name: 'mapped', ports: [{ hostPort: 8080, hostIP: '::ffff:127.0.0.1' }] },
            { name: 'leading-zero', ports: [{ hostPort: 8080, hostIP: '010.0.0.1' }] },
            { name: 'hostname', ports: [{ hostPort: 8080, hostIP: 'localhost' }] },
            { name: 'padded', ports: [{ hostPort: 8080, hostIP: ' 127.0.0.1 ' }] },
            { name: 'bad-proto', ports: [{ hostPort: 8081, protocol: 'tcp' }] },
          ],
        }),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, d.container, d.value])).toEqual([
      ['ambiguous-host-ip', 'hostname', 'localhost'],
      ['ambiguous-host-ip', 'leading-zero', '010.0.0.1'],
      ['ambiguous-host-ip', 'padded', ' 127.0.0.1 '],
      ['unsupported-host-ip', 'mapped', '::ffff:127.0.0.1'],
      ['unsupported-host-ip', 'v6', '::1'],
      ['unsupported-protocol', 'bad-proto', 'tcp'],
    ]);
    expect(result.diagnostics.every((d) => d.evidenceLevel === null)).toBe(true);
  });

  it('returns inconclusive without static_tool when render completeness is not complete', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = findHelmPodPortHostCollisions({
        inventory: makeInventory(
          [{ templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api' }],
          { completeness },
        ),
        documents: [
          makePodDoc({
            containers: [
              { name: 'a', ports: [{ hostPort: 8080 }] },
              { name: 'b', ports: [{ hostPort: 8080 }] },
            ],
          }),
        ],
      });

      expect(result.status).toBe('inconclusive');
      expect(result.completeness).toBe(completeness);
      expect(result.evidenceLevel).toBeNull();
      expect(result.evidenceCeiling).toBe('static_tool');
      expect(result.collisions).toEqual([]);
      expect(result.diagnostics).toEqual([{ code: 'render-unavailable', evidenceLevel: null }]);
    }
  });

  it('marks missing Pod documents or missing containers inconclusive', () => {
    const missingDoc = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api' },
      ]),
      documents: [],
    });
    expect(missingDoc.status).toBe('inconclusive');
    expect(missingDoc.evidenceLevel).toBeNull();
    expect(missingDoc.diagnostics).toEqual([
      {
        code: 'missing-pod-document',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        evidenceLevel: null,
      },
    ]);

    const missingContainers = findHelmPodPortHostCollisions({
      inventory: makeInventory([
        { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api' },
      ]),
      documents: [{ templatePath: 'templates/pod.yaml', documentIndex: 0 }],
    });
    expect(missingContainers.status).toBe('inconclusive');
    expect(missingContainers.evidenceLevel).toBeNull();
    expect(missingContainers.diagnostics).toEqual([
      {
        code: 'missing-containers',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        evidenceLevel: null,
      },
    ]);
  });

  it('produces deterministic output regardless of template, document, and container ordering', () => {
    const docsA = [
      {
        templatePath: 'templates/b.yaml',
        documentIndex: 1,
        containers: [
          { name: 'z', ports: [{ hostPort: 9000 }] },
          { name: 'a', ports: [{ hostPort: 9000 }] },
        ],
      },
      {
        templatePath: 'templates/a.yaml',
        documentIndex: 0,
        containers: [
          { name: 'c2', ports: [{ hostPort: 8000 }] },
          { name: 'c1', ports: [{ hostPort: 8000 }] },
        ],
      },
    ];
    const docsB = [...docsA].reverse().map((doc) => ({
      ...doc,
      containers: [...doc.containers].reverse(),
    }));
    const invDocs = [
      { templatePath: 'templates/b.yaml', documentIndex: 1, name: 'pod-b' },
      { templatePath: 'templates/a.yaml', documentIndex: 0, name: 'pod-a' },
    ];

    const first = findHelmPodPortHostCollisions({
      inventory: makeInventory(invDocs),
      documents: docsA,
    });
    const second = findHelmPodPortHostCollisions({
      inventory: makeInventory([...invDocs].reverse()),
      documents: docsB,
    });

    expect(first).toEqual(second);
    expect(
      first.collisions.map((c) => [c.templatePath, c.first.container, c.second.container]),
    ).toEqual([
      ['templates/a.yaml', 'c1', 'c2'],
      ['templates/b.yaml', 'a', 'z'],
    ]);
  });

  it('rejects mismatched provenance envelope and invalid inputs', () => {
    expect(() =>
      findHelmPodPortHostCollisions({
        inventory: makeInventory(
          [{ templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api' }],
          { validationRevision: 'other-rev' },
        ),
        documents: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      findHelmPodPortHostCollisions({
        inventory: makeInventory([
          { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api' },
        ]),
        documents: [
          makePodDoc({
            containers: [
              { name: 'a', ports: [{ hostPort: 8080 }] },
              { name: 'a', ports: [{ hostPort: 8081 }] },
            ],
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      findHelmPodPortHostCollisions({
        inventory: makeInventory([
          { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api' },
        ]),
        documents: [
          makePodDoc({
            containers: [{ name: 'a', ports: [{ hostPort: 70000 }] }],
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      findHelmPodPortHostCollisions({
        inventory: makeInventory([
          { templatePath: 'templates/pod.yaml', documentIndex: 0, name: 'api' },
        ]),
        documents: [
          makePodDoc({
            containers: [{ name: 'a', ports: [{ hostPort: 8080 }] }],
          }),
          makePodDoc({
            containers: [{ name: 'b', ports: [{ hostPort: 8080 }] }],
          }),
        ],
      }),
    ).toThrow('invalid normalized input');
  });
});
