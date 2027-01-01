import { describe, expect, it } from 'vitest';
import {
  compareHelmServicePublishUnready,
  type HelmPublishUnreadyRender,
} from '../src/helm-service-publish-unready.js';

const chart = { name: 'payments', version: '1.0.0' };
const sts = (documentIndex: number, name: string, namespace: string) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  name,
  namespace,
});
const svc = (documentIndex: number, name: string, namespace: string) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Service',
  name,
  namespace,
});
function render(
  revision: string,
  workloads: ReturnType<typeof sts>[],
  services: ReturnType<typeof svc>[],
  observations: HelmPublishUnreadyRender['observations'],
  completeness: HelmPublishUnreadyRender['completeness'] = 'complete',
): HelmPublishUnreadyRender {
  const templates = [
    { path: 'templates/workloads.yaml', documents: workloads },
    { path: 'templates/services.yaml', documents: services },
  ];
  return {
    chart,
    renderRevision: revision,
    completeness,
    templates,
    validation: { chart, renderRevision: revision, report: [] },
    observations,
  };
}
function pair(
  beforeSettings: Array<boolean | undefined>,
  afterSettings: Array<boolean | undefined>,
  options: {
    serviceNames?: string[];
    namespaces?: string[];
    beforeClusterIP?: string;
    afterClusterIP?: string;
    completeness?: 'complete' | 'incomplete' | 'failed';
  } = {},
) {
  const names = options.serviceNames ?? ['db-headless'];
  const namespaces = options.namespaces ?? ['blue'];
  const workloads = namespaces.map((ns, i) => sts(i, `db-${i}`, ns));
  const services = namespaces.map((ns, i) => svc(i, names[i]!, ns));
  const mk = (
    rev: string,
    values: Array<boolean | undefined>,
    clusterIP: string,
    side: 'before' | 'after',
  ) =>
    render(
      rev,
      workloads,
      services,
      [
        ...workloads.map((w, i) => ({
          templatePath: 'templates/workloads.yaml',
          documentIndex: i,
          serviceName: names[i]!,
        })),
        ...services.map((s, i) => ({
          templatePath: 'templates/services.yaml',
          documentIndex: i,
          clusterIP,
          ...(values[i] === undefined ? {} : { publishNotReadyAddresses: values[i] }),
        })),
      ],
      side === 'after' ? options.completeness : 'complete',
    );
  return compareHelmServicePublishUnready({
    before: mk('render-1', beforeSettings, options.beforeClusterIP ?? 'None', 'before'),
    after: mk('render-2', afterSettings, options.afterClusterIP ?? 'None', 'after'),
    renderContext: { before: 'same-inputs', after: 'same-inputs' },
  });
}

describe('Helm publishNotReadyAddresses evidence', () => {
  it('reports true becoming explicit false and omitted false with both chart sources', () => {
    const result = pair([true], [false]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'publish-not-ready-disabled',
      beforeSetting: true,
      afterSetting: false,
      beforeSource: { templatePath: 'templates/workloads.yaml', documentIndex: 0 },
      afterSource: { templatePath: 'templates/workloads.yaml', documentIndex: 0 },
      beforeServiceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
      afterServiceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
      evidenceLevel: 'static_tool',
    });
    expect(pair([true], [undefined]).findings[0]?.afterSetting).toBe('omitted');
  });

  it('joins shared Service bindings independently by namespace', () => {
    const workloads = [sts(0, 'db-blue', 'blue'), sts(1, 'db-green', 'green')];
    const services = [svc(0, 'shared-headless', 'blue'), svc(1, 'shared-headless', 'green')];
    const make = (rev: string, values: [boolean, boolean]) =>
      render(rev, workloads, services, [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          serviceName: 'shared-headless',
        },
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 1,
          serviceName: 'shared-headless',
        },
        ...values.map((publishNotReadyAddresses, documentIndex) => ({
          templatePath: 'templates/services.yaml',
          documentIndex,
          clusterIP: 'None',
          publishNotReadyAddresses,
        })),
      ]);
    const result = compareHelmServicePublishUnready({
      before: make('r1', [true, true]),
      after: make('r2', [false, true]),
      renderContext: { before: 'ctx', after: 'ctx' },
    });
    expect(result.findings.map((f) => f.namespace)).toEqual(['blue']);
  });

  it('handles multiple StatefulSets sharing one governing Service and isolates namespaces', () => {
    const before = render(
      'r1',
      [sts(0, 'db-a', 'blue'), sts(1, 'db-b', 'blue')],
      [svc(0, 'shared', 'blue')],
      [
        { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'shared' },
        { templatePath: 'templates/workloads.yaml', documentIndex: 1, serviceName: 'shared' },
        {
          templatePath: 'templates/services.yaml',
          documentIndex: 0,
          clusterIP: 'None',
          publishNotReadyAddresses: true,
        },
      ],
    );
    const after = render(
      'r2',
      [sts(0, 'db-a', 'blue'), sts(1, 'db-b', 'blue')],
      [svc(0, 'shared', 'blue')],
      [
        { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'shared' },
        { templatePath: 'templates/workloads.yaml', documentIndex: 1, serviceName: 'shared' },
        { templatePath: 'templates/services.yaml', documentIndex: 0, clusterIP: 'None' },
      ],
    );
    const result = compareHelmServicePublishUnready({
      before,
      after,
      renderContext: { before: 'ctx', after: 'ctx' },
    });
    expect(result.findings.map((f) => f.name)).toEqual(['db-a', 'db-b']);

    const otherNamespace = render(
      'r2',
      [sts(0, 'db', 'blue')],
      [svc(0, 'shared', 'green')],
      [
        { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'shared' },
        { templatePath: 'templates/services.yaml', documentIndex: 0, clusterIP: 'None' },
      ],
    );
    expect(pair([true], [false]).findings).toHaveLength(1);
    const blue = render(
      'r1',
      [sts(0, 'db', 'blue')],
      [svc(0, 'shared', 'blue')],
      [
        { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'shared' },
        {
          templatePath: 'templates/services.yaml',
          documentIndex: 0,
          clusterIP: 'None',
          publishNotReadyAddresses: true,
        },
      ],
    );
    expect(
      compareHelmServicePublishUnready({
        before: blue,
        after: otherNamespace,
        renderContext: { before: 'ctx', after: 'ctx' },
      }).unassessed[0]?.code,
    ).toBe('missing-service');
  });

  it('does not join across namespaces, report reverse changes, or flag ordinary Services', () => {
    expect(pair([true], [false], { namespaces: ['blue'] }).findings).toHaveLength(1);
    expect(pair([false], [true]).findings).toEqual([]);
    expect(
      pair([true], [false], { beforeClusterIP: '10.0.0.1', afterClusterIP: '10.0.0.2' }).findings,
    ).toEqual([]);
  });

  it('marks changed bindings, missing services, and ambiguous render identities unassessed', () => {
    const base = render(
      'r1',
      [sts(0, 'db', 'blue')],
      [svc(0, 'old', 'blue')],
      [
        { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'old' },
        {
          templatePath: 'templates/services.yaml',
          documentIndex: 0,
          clusterIP: 'None',
          publishNotReadyAddresses: true,
        },
      ],
    );
    const changed = render(
      'r2',
      [sts(0, 'db', 'blue')],
      [svc(0, 'new', 'blue')],
      [
        { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'new' },
        { templatePath: 'templates/services.yaml', documentIndex: 0, clusterIP: 'None' },
      ],
    );
    const common = { before: base, renderContext: { before: 'ctx', after: 'ctx' } };
    expect(
      compareHelmServicePublishUnready({ ...common, after: changed }).unassessed[0]?.code,
    ).toBe('changed-binding');
    const missing = render(
      'r2',
      [sts(0, 'db', 'blue')],
      [],
      [{ templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'old' }],
    );
    expect(
      compareHelmServicePublishUnready({ ...common, after: missing }).unassessed[0]?.code,
    ).toBe('missing-service');
    const duplicate = render(
      'r2',
      [sts(0, 'db', 'blue'), sts(1, 'db', 'blue')],
      [svc(0, 'old', 'blue')],
      [],
    );
    expect(
      compareHelmServicePublishUnready({ ...common, after: duplicate }).unassessed[0]?.code,
    ).toBe('ambiguous-render-identity');
  });

  it('requires complete renders and complete service observations', () => {
    expect(pair([true], [false], { completeness: 'incomplete' })).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'render-unavailable' }],
    });
    const before = render(
      'r1',
      [sts(0, 'db', 'blue')],
      [svc(0, 'db-headless', 'blue')],
      [{ templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'db-headless' }],
    );
    const after = render(
      'r2',
      [sts(0, 'db', 'blue')],
      [svc(0, 'db-headless', 'blue')],
      [{ templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceName: 'db-headless' }],
    );
    expect(
      compareHelmServicePublishUnready({
        before,
        after,
        renderContext: { before: 'ctx', after: 'ctx' },
      }).unassessed[0]?.code,
    ).toBe('observation-unavailable');
  });
});
