import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import { inspectHelmStatefulClaimMounts } from '../src/helm-stateful-claim-mounts.js';

const chart = { name: 'shop', version: '1.0.0' };
const stateful = (
  name: string,
  namespace: string,
  claims: string[],
  pod: Record<string, unknown>,
) => ({
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  metadata: { name, namespace },
  spec: {
    volumeClaimTemplates: claims.map((claim) => ({ metadata: { name: claim }, spec: {} })),
    template: { spec: pod },
  },
});
const mount = (name: string) => ({ name, mountPath: `/data/${name}` });
const device = (name: string) => ({ name, devicePath: `/dev/${name}` });

function inspect(
  documents: unknown[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) {
  const resources = documents.map((document, documentIndex) => {
    const value = document as {
      apiVersion: string;
      kind: string;
      metadata: { name: string; namespace?: string };
    };
    return {
      ...value,
      documentIndex,
      ...(value.metadata.namespace ? { namespace: value.metadata.namespace } : {}),
      name: value.metadata.name,
    };
  });
  const inventory = projectHelmRenderInventory({
    chart,
    renderRevision: 'r1',
    completeness,
    templates: [{ path: 'templates/stateful.yaml', documents: resources }],
    validation: { chart, renderRevision: 'r1', report: [] },
  });
  return inspectHelmStatefulClaimMounts({
    inventory,
    templates: [{ path: 'templates/stateful.yaml', documents }],
  });
}

describe('Helm StatefulSet claim template mount relationships', () => {
  it('binds by workload and namespace, reporting both missing and unused claims', () => {
    const result = inspect([
      stateful('db', 'east', ['data', 'orphan'], {
        containers: [{ name: 'db', volumeMounts: [mount('data'), mount('missing')] }],
      }),
      stateful('db', 'west', ['data'], { containers: [{ name: 'db', volumeMounts: [] }] }),
    ]);
    expect(
      result.findings.map(({ code, resource, claimName }) => [code, resource.namespace, claimName]),
    ).toEqual([
      ['missing-claim-template', 'east', 'missing'],
      ['unused-claim-template', 'east', 'orphan'],
      ['unused-claim-template', 'west', 'data'],
    ]);
  });

  it('counts block devices and init container mounts as consumers', () => {
    const result = inspect([
      stateful('db', 'default', ['disk', 'setup'], {
        containers: [{ name: 'db', volumeDevices: [device('disk')] }],
        initContainers: [{ name: 'init', volumeMounts: [mount('setup')] }],
      }),
    ]);
    expect(result.findings).toEqual([]);
  });

  it('distinguishes explicit volumes and duplicate claim names from confirmed unused templates', () => {
    const result = inspect([
      {
        ...stateful('db', 'default', ['same', 'duplicate', 'duplicate', 'orphan'], {
          containers: [{ name: 'db', volumeMounts: [mount('same'), mount('duplicate')] }],
        }),
        spec: {
          ...stateful('db', 'default', [], {}).spec,
          volumeClaimTemplates: ['same', 'duplicate', 'duplicate', 'orphan'].map((name) => ({
            metadata: { name },
            spec: {},
          })),
          template: {
            spec: {
              containers: [{ name: 'db', volumeMounts: [mount('same'), mount('duplicate')] }],
              volumes: [{ name: 'same', emptyDir: {} }],
            },
          },
        },
      },
    ]);
    expect(result.findings.map((item) => item.code)).toEqual([
      'ambiguous-claim-template',
      'unused-claim-template',
    ]);
    expect(result.diagnostics.map((item) => item.code)).toContain(
      'claim-name-collides-with-volume',
    );
  });

  it('does not make unused claims assertions when render or mount inventories are incomplete', () => {
    expect(
      inspect(
        [stateful('db', 'default', ['data'], { containers: [{ name: 'db', volumeMounts: [] }] })],
        'incomplete',
      ).findings,
    ).toEqual([]);
    const malformed = inspect([
      stateful('db', 'default', ['data'], {
        containers: [{ name: 'db', volumeMounts: [] }],
        initContainers: 'unknown',
      }),
    ]);
    expect(malformed.findings).toEqual([]);
    expect(malformed.diagnostics.some((item) => item.code === 'incomplete-pod-inventory')).toBe(
      true,
    );
  });

  it('reports no stale unused claim when its template and final consumer are removed together', () => {
    const result = inspect([
      stateful('db', 'default', [], { containers: [{ name: 'db', volumeMounts: [] }] }),
    ]);
    expect(result.findings).toEqual([]);
  });

  it('rejects a raw document whose identity does not match its inventory slot', () => {
    const rendered = stateful('db', 'default', ['data'], {
      containers: [{ name: 'db', volumeMounts: [] }],
    });
    const inventory = projectHelmRenderInventory({
      chart,
      renderRevision: 'r1',
      completeness: 'complete',
      templates: [
        {
          path: 'templates/stateful.yaml',
          documents: [
            {
              apiVersion: 'apps/v1',
              kind: 'StatefulSet',
              documentIndex: 0,
              name: 'db',
              namespace: 'default',
            },
          ],
        },
      ],
      validation: { chart, renderRevision: 'r1', report: [] },
    });
    const result = inspectHelmStatefulClaimMounts({
      inventory,
      templates: [
        {
          path: 'templates/stateful.yaml',
          documents: [{ ...rendered, metadata: { name: 'other', namespace: 'default' } }],
        },
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toEqual(['inventory-document-mismatch']);
  });
});
