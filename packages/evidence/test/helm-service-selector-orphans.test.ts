import { describe, expect, it } from 'vitest';
import { compareHelmServiceSelectorOrphans } from '../src/helm-service-selector-orphans.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (documentIndex: number, kind: string, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: kind === 'Deployment' ? 'apps/v1' : 'v1',
  kind,
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const side = (
  documents: ReturnType<typeof resource>[],
  services: {
    documentIndex: number;
    selector?: Record<string, string>;
    type?: string;
    externalName?: string;
  }[],
  workloads: { documentIndex: number; labels?: Record<string, string> }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({
  inventory: projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates: [{ path: 'templates/all.yaml', documents }],
    validation: { chart, renderRevision: 'render-one', report: [] },
  }),
  services: services.map(({ documentIndex, ...rest }) => ({
    templatePath: 'templates/all.yaml',
    documentIndex,
    ...rest,
  })),
  workloads: workloads.map(({ documentIndex, ...rest }) => ({
    templatePath: 'templates/all.yaml',
    documentIndex,
    ...rest,
  })),
});
const compare = (before: ReturnType<typeof side>, after: ReturnType<typeof side>) =>
  compareHelmServiceSelectorOrphans({ before, after, effectiveNamespace: 'demo' });

describe('Helm Service selector orphan transitions', () => {
  it('reports only when all selector pairs stop matching one template after a prior match', () => {
    const docs = [resource(0, 'Service', 'api'), resource(1, 'Deployment', 'api')];
    const prior = side(
      docs,
      [{ documentIndex: 0, selector: { app: 'api', tier: 'web' } }],
      [{ documentIndex: 1, labels: { app: 'api', tier: 'web', extra: 'kept' } }],
    );
    const lost = side(
      docs,
      [{ documentIndex: 0, selector: { app: 'api', tier: 'web' } }],
      [{ documentIndex: 1, labels: { app: 'api', tier: 'worker' } }],
    );
    expect(compare(prior, lost).diagnostics).toMatchObject([
      { code: 'service-selector-orphan-transition', service: { name: 'api', namespace: 'demo' } },
    ]);
  });

  it('does not combine labels split across workloads and accepts a replacement workload', () => {
    const docs = [
      resource(0, 'Service', 'api'),
      resource(1, 'Deployment', 'old'),
      resource(2, 'Deployment', 'new'),
    ];
    const service = [{ documentIndex: 0, selector: { app: 'api', tier: 'web' } }];
    const split = side(docs, service, [
      { documentIndex: 1, labels: { app: 'api' } },
      { documentIndex: 2, labels: { tier: 'web' } },
    ]);
    const prior = side(docs, service, [
      { documentIndex: 1, labels: { app: 'api', tier: 'web' } },
      { documentIndex: 2, labels: {} },
    ]);
    const replacement = side(docs, service, [
      { documentIndex: 1, labels: {} },
      { documentIndex: 2, labels: { app: 'api', tier: 'web' } },
    ]);
    expect(compare(prior, split).diagnostics).toHaveLength(1);
    expect(compare(prior, replacement).diagnostics).toHaveLength(0);
    expect(compare(split, replacement).diagnostics).toHaveLength(0);
  });

  it('uses effective namespaces and ignores selectorless and ExternalName Services', () => {
    const docs = [
      resource(0, 'Service', 'implicit'),
      resource(1, 'Service', 'headless'),
      resource(2, 'Service', 'external'),
      resource(3, 'Deployment', 'api', 'demo'),
    ];
    const services = [
      { documentIndex: 0, selector: { app: 'api' } },
      { documentIndex: 1 },
      {
        documentIndex: 2,
        selector: { app: 'api' },
        type: 'ExternalName',
        externalName: 'db.example',
      },
    ];
    const before = side(docs, services, [{ documentIndex: 3, labels: { app: 'api' } }]);
    const after = side(docs, services, [{ documentIndex: 3, labels: { app: 'gone' } }]);
    expect(compare(before, after).diagnostics.map((entry) => entry.service.name)).toEqual([
      'implicit',
    ]);
    const foreign = side(
      [resource(0, 'Service', 'implicit', 'other'), resource(1, 'Deployment', 'api')],
      [{ documentIndex: 0, selector: { app: 'api' } }],
      [{ documentIndex: 1, labels: { app: 'api' } }],
    );
    expect(compare(before, foreign).diagnostics).toHaveLength(0);
  });

  it('requires complete inventories and known template metadata on both sides', () => {
    const docs = [resource(0, 'Service', 'api'), resource(1, 'Deployment', 'api')];
    const before = side(
      docs,
      [{ documentIndex: 0, selector: { app: 'api' } }],
      [{ documentIndex: 1, labels: { app: 'api' } }],
    );
    expect(
      compare(
        before,
        side(docs, [{ documentIndex: 0, selector: { app: 'api' } }], [{ documentIndex: 1 }]),
      ).diagnostics,
    ).toHaveLength(0);
    expect(
      compare(
        before,
        side(
          docs,
          [{ documentIndex: 0, selector: { app: 'api' } }],
          [{ documentIndex: 1, labels: {} }],
          'incomplete',
        ),
      ).diagnostics,
    ).toHaveLength(0);
  });

  it('orders output deterministically and rejects malformed and oversized inputs', () => {
    const docs = [
      resource(2, 'Service', 'z'),
      resource(0, 'Service', 'a'),
      resource(3, 'Deployment', 'z'),
      resource(1, 'Deployment', 'a'),
    ];
    const services = [
      { documentIndex: 2, selector: { app: 'z' } },
      { documentIndex: 0, selector: { app: 'a' } },
    ];
    const workloads = [
      { documentIndex: 3, labels: {} },
      { documentIndex: 1, labels: {} },
    ];
    const result = compare(side(docs, services, workloads), side(docs, services, workloads));
    expect(result.diagnostics).toEqual([]);
    const before = side(docs, services, [
      { documentIndex: 3, labels: { app: 'z' } },
      { documentIndex: 1, labels: { app: 'a' } },
    ]);
    expect(
      compare(before, side(docs, services, workloads)).diagnostics.map((x) => x.service.name),
    ).toEqual(['a', 'z']);
    const bad = side(docs, [{ documentIndex: 2, selector: { app: '' } }], workloads);
    expect(() => compare(before, bad)).toThrow('invalid normalized input');
    expect(() =>
      compare(before, {
        ...before,
        services: Array.from({ length: 10001 }, () => before.services[0]!),
      }),
    ).toThrow('invalid normalized input');
  });
});
