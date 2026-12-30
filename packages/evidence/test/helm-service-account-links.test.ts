import { describe, expect, it } from 'vitest';
import { reviewHelmServiceAccountLinks } from '../src/helm-service-account-links.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const object = (documentIndex: number, kind: string, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: kind === 'CronJob' ? 'batch/v1' : kind === 'Deployment' ? 'apps/v1' : 'v1',
  kind,
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const project = (
  documents: ReturnType<typeof object>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents }],
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const review = (
  inventory: ReturnType<typeof project>,
  workloads: { templatePath: string; documentIndex: number; serviceAccountName?: string }[],
  externalAccounts?: { name: string; namespace: string }[],
  effectiveNamespace = 'demo',
) =>
  reviewHelmServiceAccountLinks({
    inventory,
    effectiveNamespace,
    workloads,
    ...(externalAccounts === undefined ? {} : { externalAccounts }),
  });

describe('Helm service account links', () => {
  it('matches explicit Deployment and CronJob references with their effective namespace and source', () => {
    const result = review(
      project([
        object(0, 'Deployment', 'api'),
        object(1, 'CronJob', 'nightly'),
        object(2, 'ServiceAccount', 'runner'),
      ]),
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          serviceAccountName: 'runner',
        },
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 1,
          serviceAccountName: 'runner',
        },
      ],
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.map((link) => link.code)).toEqual([
      'service-account-rendered',
      'service-account-rendered',
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      chart,
      templatePath: 'templates/workloads.yaml',
      documentIndex: 0,
      serviceAccount: { name: 'runner', namespace: 'demo' },
      evidenceLevel: 'static_tool',
    });
  });

  it('matches exact namespaces, ignores omitted defaults, and distinguishes absent from unresolved external availability', () => {
    const inventory = project([
      object(0, 'Deployment', 'blue-app', 'blue'),
      object(1, 'Deployment', 'green-app', 'green'),
      object(2, 'Deployment', 'default-app', 'blue'),
      object(3, 'ServiceAccount', 'runner', 'green'),
      object(4, 'Deployment', 'implicit-default', 'blue'),
    ]);
    const workloads = [
      { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceAccountName: 'runner' },
      { templatePath: 'templates/workloads.yaml', documentIndex: 1, serviceAccountName: 'runner' },
      { templatePath: 'templates/workloads.yaml', documentIndex: 2, serviceAccountName: 'missing' },
      { templatePath: 'templates/workloads.yaml', documentIndex: 4 },
    ];
    expect(review(inventory, workloads).diagnostics.map((link) => link.code)).toEqual([
      'service-account-unresolved',
      'service-account-rendered',
      'service-account-unresolved',
    ]);
    expect(
      review(inventory, workloads, [{ name: 'runner', namespace: 'blue' }]).diagnostics.map(
        (link) => link.code,
      ),
    ).toEqual(['service-account-external', 'service-account-rendered', 'service-account-absent']);
  });

  it('does not treat a custom resource as a core ServiceAccount', () => {
    const inventory = project([
      object(0, 'Deployment', 'api'),
      { ...object(1, 'ServiceAccount', 'runner'), apiVersion: 'custom.example/v1' },
    ]);
    const workloads = [
      { templatePath: 'templates/workloads.yaml', documentIndex: 0, serviceAccountName: 'runner' },
    ];
    expect(review(inventory, workloads, []).diagnostics[0]?.code).toBe('service-account-absent');
    expect(review(inventory, workloads).diagnostics[0]?.code).toBe('service-account-unresolved');
    expect(
      review(inventory, workloads, [{ name: 'runner', namespace: 'demo' }]).diagnostics[0]?.code,
    ).toBe('service-account-external');
  });

  it('does not infer absence from incomplete output and recognizes trusted external accounts', () => {
    const inventory = project([object(0, 'Deployment', 'api')], 'incomplete');
    const result = review(
      inventory,
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          serviceAccountName: 'remote',
        },
      ],
      [{ name: 'remote', namespace: 'demo' }],
    );
    expect(result.diagnostics[0]).toMatchObject({ code: 'service-account-unresolved', chart });
  });

  it('rejects duplicate resource identities, duplicate external identities, and invalid workload sources', () => {
    const duplicate = project([
      object(0, 'ServiceAccount', 'runner', 'demo'),
      object(1, 'ServiceAccount', 'runner', 'demo'),
    ]);
    expect(() => review(duplicate, [])).toThrow('invalid normalized input');
    const inventory = project([object(0, 'Deployment', 'api')]);
    expect(() =>
      review(
        inventory,
        [],
        [
          { name: 'runner', namespace: 'demo' },
          { name: 'runner', namespace: 'demo' },
        ],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(inventory, [{ templatePath: 'templates/other.yaml', documentIndex: 0 }]),
    ).toThrow('invalid normalized input');
  });
});
