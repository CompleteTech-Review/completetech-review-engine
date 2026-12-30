import { describe, expect, it } from 'vitest';
import { validateHelmPvcVolumeLinks } from '../src/helm-pvc-volume-links.js';

const chart = { name: 'shop', version: '2.1.0' };

const workload = (kind: string, name: string, namespace: string, volumes: unknown[]) => ({
  apiVersion: 'apps/v1',
  kind,
  metadata: { name, namespace },
  spec: {
    ...(kind === 'StatefulSet' ? { volumeClaimTemplates: [{ metadata: { name: 'data' } }] } : {}),
    template: { spec: { volumes } },
  },
});

const pvc = (name: string, namespace: string) => ({
  apiVersion: 'v1',
  kind: 'PersistentVolumeClaim',
  metadata: { name, namespace },
});

const validate = (
  documents: unknown[],
  options: { complete?: boolean; includesExternalResources?: boolean } = {},
) =>
  validateHelmPvcVolumeLinks({
    chart,
    renderRevision: 'render-42',
    completeness: 'complete',
    claimCoverage: {
      complete: options.complete ?? true,
      includesExternalResources: options.includesExternalResources ?? true,
    },
    templates: [{ path: 'templates/rendered.yaml', documents }],
  });

describe('Helm PVC volume links', () => {
  it('matches claims by exact namespace and name and attributes each volume', () => {
    const result = validate([
      workload('Deployment', 'api', 'prod', [
        { name: 'data-a', persistentVolumeClaim: { claimName: 'shared' } },
        { name: 'data-b', persistentVolumeClaim: { claimName: 'shared' } },
        { name: 'cache', emptyDir: {} },
      ]),
      pvc('shared', 'other'),
    ]);

    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'missing-persistent-volume-claim',
        templatePath: 'templates/rendered.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'prod' },
        volumeName: 'data-a',
        claim: { namespace: 'prod', name: 'shared' },
      }),
      expect.objectContaining({
        code: 'missing-persistent-volume-claim',
        volumeName: 'data-b',
        claim: { namespace: 'prod', name: 'shared' },
      }),
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('resolves a matching PVC and ignores non-PVC volume sources', () => {
    const result = validate([
      workload('Deployment', 'api', 'prod', [
        { name: 'data', persistentVolumeClaim: { claimName: 'shared' } },
        { name: 'config', configMap: { name: 'settings' } },
        { name: 'scratch', emptyDir: {} },
      ]),
      pvc('shared', 'prod'),
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not claim absence when coverage is incomplete or excludes external resources', () => {
    for (const claimCoverage of [
      { complete: false, includesExternalResources: true },
      { complete: true, includesExternalResources: false },
    ]) {
      const result = validate(
        [
          workload('Deployment', 'api', 'prod', [
            { name: 'data', persistentVolumeClaim: { claimName: 'external' } },
          ]),
        ],
        claimCoverage,
      );
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'claim-coverage-incomplete' }),
      );
    }
  });

  it('reports ambiguous duplicate PVC inventory entries without declaring a miss', () => {
    const result = validate([
      workload('Deployment', 'api', 'prod', [
        { name: 'data', persistentVolumeClaim: { claimName: 'shared' } },
      ]),
      pvc('shared', 'prod'),
      pvc('shared', 'prod'),
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'duplicate-persistent-volume-claim',
        claim: { namespace: 'prod', name: 'shared' },
      }),
    );
  });

  it('distinguishes StatefulSet generated claims from missing PVCs', () => {
    const result = validate([
      workload('StatefulSet', 'db', 'prod', [
        { name: 'data', persistentVolumeClaim: { claimName: 'data-db-0' } },
        { name: 'missing', persistentVolumeClaim: { claimName: 'not-rendered' } },
      ]),
    ]);
    expect(result.findings.map((finding) => finding.volumeName)).toEqual(['missing']);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'statefulset-generated-claim',
        volumeName: 'data',
        claim: { namespace: 'prod', name: 'data-db-0' },
      }),
    );
  });
});
