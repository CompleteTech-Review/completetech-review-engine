import { describe, expect, it } from 'vitest';
import {
  reviewHelmStorageClassLinks,
  type HelmClaimStorageClassObservation,
  type HelmExternalStorageClass,
} from '../src/helm-storage-class-links.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const doc = (
  documentIndex: number,
  apiVersion: string,
  kind: string,
  name: string,
  namespace?: string,
) => ({
  documentIndex,
  apiVersion,
  kind,
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const project = (
  templates: { path: string; documents: ReturnType<typeof doc>[] }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates,
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const review = (
  inventory: ReturnType<typeof project>,
  claims: HelmClaimStorageClassObservation[],
  externalStorageClasses?: HelmExternalStorageClass[],
  effectiveNamespace = 'demo',
) =>
  reviewHelmStorageClassLinks({
    inventory,
    effectiveNamespace,
    claims,
    ...(externalStorageClasses === undefined ? {} : { externalStorageClasses }),
  });

describe('Helm storage class links', () => {
  it('resolves rendered StorageClasses across multiple templates in stable order', () => {
    const inventory = project([
      {
        path: 'templates/z-statefulset.yaml',
        documents: [doc(0, 'apps/v1', 'StatefulSet', 'db')],
      },
      {
        path: 'templates/a-storage.yaml',
        documents: [
          doc(0, 'storage.k8s.io/v1', 'StorageClass', 'fast'),
          doc(1, 'v1', 'PersistentVolumeClaim', 'cache'),
        ],
      },
    ]);
    const result = review(inventory, [
      {
        templatePath: 'templates/z-statefulset.yaml',
        documentIndex: 0,
        claimTemplateName: 'wal',
        storageClassName: 'fast',
      },
      {
        templatePath: 'templates/z-statefulset.yaml',
        documentIndex: 0,
        claimTemplateName: 'data',
        storageClassName: 'fast',
      },
      {
        templatePath: 'templates/a-storage.yaml',
        documentIndex: 1,
        storageClassName: 'fast',
      },
    ]);

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'storage-class-rendered',
        chart,
        resource: {
          apiVersion: 'v1',
          kind: 'PersistentVolumeClaim',
          name: 'cache',
          namespace: 'demo',
        },
        claim: { sourceKind: 'PersistentVolumeClaim', name: 'cache', namespace: 'demo' },
        storageClassName: 'fast',
        templatePath: 'templates/a-storage.yaml',
        documentIndex: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'storage-class-rendered',
        chart,
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'demo' },
        claim: {
          sourceKind: 'StatefulSetVolumeClaimTemplate',
          name: 'data',
          namespace: 'demo',
        },
        storageClassName: 'fast',
        templatePath: 'templates/z-statefulset.yaml',
        documentIndex: 0,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'storage-class-rendered',
        chart,
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'demo' },
        claim: {
          sourceKind: 'StatefulSetVolumeClaimTemplate',
          name: 'wal',
          namespace: 'demo',
        },
        storageClassName: 'fast',
        templatePath: 'templates/z-statefulset.yaml',
        documentIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps omitted, explicit empty string, and named references distinct without inferring defaults', () => {
    const inventory = project([
      {
        path: 'templates/claims.yaml',
        documents: [
          doc(0, 'v1', 'PersistentVolumeClaim', 'omitted-pvc'),
          doc(1, 'v1', 'PersistentVolumeClaim', 'empty-pvc'),
          doc(2, 'v1', 'PersistentVolumeClaim', 'named-pvc'),
          doc(3, 'storage.k8s.io/v1', 'StorageClass', 'standard'),
        ],
      },
    ]);
    const result = review(inventory, [
      { templatePath: 'templates/claims.yaml', documentIndex: 0 },
      { templatePath: 'templates/claims.yaml', documentIndex: 1, storageClassName: '' },
      { templatePath: 'templates/claims.yaml', documentIndex: 2, storageClassName: 'standard' },
    ]);

    expect(result.diagnostics.map((d) => [d.claim.name, d.code, d.storageClassName])).toEqual([
      ['omitted-pvc', 'storage-class-omitted', null],
      ['empty-pvc', 'storage-class-empty', ''],
      ['named-pvc', 'storage-class-rendered', 'standard'],
    ]);
  });

  it('reports a deleted class as absent only when complete and external inventory is supplied', () => {
    const inventory = project([
      {
        path: 'templates/pvc.yaml',
        documents: [doc(0, 'v1', 'PersistentVolumeClaim', 'uploads', 'media')],
      },
    ]);
    const claims: HelmClaimStorageClassObservation[] = [
      { templatePath: 'templates/pvc.yaml', documentIndex: 0, storageClassName: 'deleted-tier' },
    ];

    expect(review(inventory, claims).diagnostics[0]).toMatchObject({
      code: 'storage-class-unresolved',
      storageClassName: 'deleted-tier',
      claim: { sourceKind: 'PersistentVolumeClaim', name: 'uploads', namespace: 'media' },
      evidenceLevel: 'static_tool',
    });
    expect(review(inventory, claims, [{ name: 'gp3' }]).diagnostics[0]).toMatchObject({
      code: 'storage-class-absent',
      storageClassName: 'deleted-tier',
      claim: { sourceKind: 'PersistentVolumeClaim', name: 'uploads', namespace: 'media' },
      evidenceLevel: 'static_tool',
    });
  });

  it('matches trusted external StorageClasses when absent from the chart render', () => {
    const inventory = project([
      {
        path: 'templates/pvc.yaml',
        documents: [doc(0, 'v1', 'PersistentVolumeClaim', 'logs')],
      },
    ]);
    const result = review(
      inventory,
      [{ templatePath: 'templates/pvc.yaml', documentIndex: 0, storageClassName: 'gp3' }],
      [{ name: 'gp3' }],
    );

    expect(result.diagnostics[0]).toMatchObject({
      code: 'storage-class-external',
      chart,
      storageClassName: 'gp3',
      evidenceLevel: 'static_tool',
    });
  });

  it('does not treat a namespaced impostor or custom resource as a cluster-scoped StorageClass', () => {
    const inventory = project([
      {
        path: 'templates/claims.yaml',
        documents: [
          doc(0, 'v1', 'PersistentVolumeClaim', 'data'),
          doc(1, 'storage.k8s.io/v1', 'StorageClass', 'fast', 'demo'),
          doc(2, 'custom.example/v1', 'StorageClass', 'fast'),
        ],
      },
    ]);
    const claims: HelmClaimStorageClassObservation[] = [
      { templatePath: 'templates/claims.yaml', documentIndex: 0, storageClassName: 'fast' },
    ];

    expect(review(inventory, claims, []).diagnostics[0]?.code).toBe('storage-class-absent');
    expect(review(inventory, claims).diagnostics[0]?.code).toBe('storage-class-unresolved');
    expect(review(inventory, claims, [{ name: 'fast' }]).diagnostics[0]?.code).toBe(
      'storage-class-external',
    );
  });

  it('never infers absence from incomplete or failed renders', () => {
    const claims: HelmClaimStorageClassObservation[] = [
      { templatePath: 'templates/pvc.yaml', documentIndex: 0, storageClassName: 'gp3' },
    ];

    for (const completeness of ['incomplete', 'failed'] as const) {
      const inventory = project(
        [
          {
            path: 'templates/pvc.yaml',
            documents: [doc(0, 'v1', 'PersistentVolumeClaim', 'data')],
          },
        ],
        completeness,
      );
      expect(review(inventory, claims, [{ name: 'gp3' }]).diagnostics[0]).toMatchObject({
        code: 'storage-class-unresolved',
        chart,
        storageClassName: 'gp3',
        evidenceLevel: 'static_tool',
      });
    }
  });

  it('rejects duplicate sources, duplicate identities, duplicate claims, and invalid references', () => {
    const baseInventory = project([
      {
        path: 'templates/claims.yaml',
        documents: [
          doc(0, 'v1', 'PersistentVolumeClaim', 'data'),
          doc(1, 'apps/v1', 'StatefulSet', 'db'),
          doc(2, 'apps/v1', 'Deployment', 'api'),
        ],
      },
    ]);

    const duplicateSourceInventory = {
      ...baseInventory,
      resources: [
        baseInventory.resources[0]!,
        { ...baseInventory.resources[1]!, source: baseInventory.resources[0]!.source },
      ],
    };
    expect(() => review(duplicateSourceInventory, [])).toThrow('invalid normalized input');

    const duplicateClassInventory = project([
      {
        path: 'templates/classes.yaml',
        documents: [
          doc(0, 'storage.k8s.io/v1', 'StorageClass', 'fast'),
          doc(1, 'storage.k8s.io/v1', 'StorageClass', 'fast'),
        ],
      },
    ]);
    expect(() => review(duplicateClassInventory, [])).toThrow('invalid normalized input');

    expect(() => review(baseInventory, [], [{ name: 'gp3' }, { name: 'gp3' }])).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      review(baseInventory, [
        { templatePath: 'templates/claims.yaml', documentIndex: 0, storageClassName: 'fast' },
        { templatePath: 'templates/claims.yaml', documentIndex: 0, storageClassName: 'fast' },
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      review(baseInventory, [
        {
          templatePath: 'templates/claims.yaml',
          documentIndex: 1,
          claimTemplateName: 'data',
          storageClassName: 'fast',
        },
        {
          templatePath: 'templates/claims.yaml',
          documentIndex: 1,
          claimTemplateName: 'data',
          storageClassName: 'slow',
        },
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      review(baseInventory, [{ templatePath: 'templates/claims.yaml', documentIndex: 2 }]),
    ).toThrow('invalid normalized input');

    expect(() =>
      review(baseInventory, [{ templatePath: 'templates/missing.yaml', documentIndex: 0 }]),
    ).toThrow('invalid normalized input');

    expect(() =>
      review(baseInventory, [{ templatePath: 'templates/claims.yaml', documentIndex: 1 }]),
    ).toThrow('invalid normalized input');

    expect(() =>
      review(baseInventory, [
        {
          templatePath: 'templates/claims.yaml',
          documentIndex: 0,
          claimTemplateName: 'unexpected',
        },
      ]),
    ).toThrow('invalid normalized input');
  });
});
