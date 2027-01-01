import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import { inspectHelmStatefulPartitionCoverage } from '../src/helm-stateful-partition-coverage.js';

const chart = { name: 'shop', version: '1.0.0' };
const stateful = (
  name: string,
  namespace: string,
  replicas: number,
  start: number,
  partition: number,
  strategy: 'RollingUpdate' | 'OnDelete' = 'RollingUpdate',
) => ({
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  metadata: { name, namespace },
  spec: {
    replicas,
    ordinals: { start },
    updateStrategy: {
      type: strategy,
      rollingUpdate: { partition },
    },
  },
});

function render(
  documents: unknown[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) {
  const templates = [{ path: 'templates/stateful.yaml', documents }];
  const resources = documents.flatMap((document, documentIndex) => {
    if (!document || typeof document !== 'object') return [];
    const value = document as {
      apiVersion?: string;
      kind?: string;
      metadata?: { name?: string; namespace?: string };
    };
    if (!value.metadata?.name || !value.apiVersion || !value.kind) return [];
    return [
      {
        apiVersion: value.apiVersion,
        kind: value.kind,
        name: value.metadata.name,
        ...(value.metadata.namespace ? { namespace: value.metadata.namespace } : {}),
        path: 'templates/stateful.yaml',
        documentIndex,
      },
    ];
  });
  return {
    inventory: projectHelmRenderInventory({
      chart,
      renderRevision: 'r1',
      completeness,
      templates: [{ path: 'templates/stateful.yaml', documents: resources }],
      validation: { chart, renderRevision: 'r1', report: [] },
    }),
    templates,
  };
}

const inspect = (current: unknown[], previous?: unknown[]) =>
  inspectHelmStatefulPartitionCoverage({
    current: render(current),
    ...(previous ? { previous: render(previous) } : {}),
  });

describe('Helm StatefulSet partition coverage', () => {
  it('counts declared ordinal coverage without expanding replicas', () => {
    const result = inspect([stateful('db', 'east', 5, 10, 12)]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'partition-coverage',
        belowPartition: 2,
        updateEligible: 3,
        desiredReplicas: 5,
      }),
    ]);
  });

  it('handles equality, scale-down, and zero replicas at ordinal boundaries', () => {
    expect(inspect([stateful('db', 'east', 3, 10, 10)]).findings[0]).toMatchObject({
      belowPartition: 0,
      updateEligible: 3,
    });
    expect(inspect([stateful('db', 'east', 3, 10, 13)]).findings[0]).toMatchObject({
      belowPartition: 3,
      updateEligible: 0,
    });
    expect(inspect([stateful('db', 'east', 0, 10, 100)]).findings).toEqual([]);
  });

  it('highlights a retained nonempty transition from eligible replicas to none', () => {
    const result = inspect(
      [stateful('db', 'east', 3, 10, 13)],
      [stateful('db', 'east', 5, 10, 12)],
    );
    expect(result.findings.map((item) => item.code)).toEqual([
      'no-update-eligible-transition',
      'partition-coverage',
    ]);
  });

  it('does not pair namespaces or claim a transition after scale to zero', () => {
    expect(
      inspect([stateful('db', 'west', 3, 0, 3)], [stateful('db', 'east', 3, 0, 2)]).findings.map(
        (item) => item.code,
      ),
    ).toEqual(['partition-coverage']);
    expect(
      inspect([stateful('db', 'east', 0, 0, 3)], [stateful('db', 'east', 3, 0, 2)]).findings.map(
        (item) => item.code,
      ),
    ).toEqual([]);
  });

  it('surfaces OnDelete partition configuration without computing rollout coverage', () => {
    const result = inspect([stateful('db', 'east', 4, 0, 2, 'OnDelete')]);
    expect(result.findings.map((item) => item.code)).toEqual(['on-delete-partition-configured']);
    expect(result.findings[0]).not.toHaveProperty('updateEligible');
  });

  it('does not make coverage claims for incomplete renders or mismatched documents', () => {
    expect(
      inspectHelmStatefulPartitionCoverage({
        current: render([stateful('db', 'east', 2, 0, 1)], 'incomplete'),
      }).findings,
    ).toEqual([]);
    const mismatched = render([stateful('db', 'east', 2, 0, 1)]);
    const result = inspectHelmStatefulPartitionCoverage({
      current: {
        ...mismatched,
        templates: [
          { path: 'templates/stateful.yaml', documents: [stateful('other', 'east', 2, 0, 1)] },
        ],
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toContain('inventory-document-mismatch');
  });

  it('rejects unsafe arithmetic and incomplete required fields', () => {
    const result = inspect([
      stateful('overflow', 'east', Number.MAX_SAFE_INTEGER, 1, 1),
      { ...stateful('missing', 'east', 2, 0, 1), spec: { replicas: 2, ordinals: { start: 0 } } },
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toContain('unsafe-ordinal-arithmetic');
    expect(result.diagnostics.map((item) => item.code)).toContain('incomplete-statefulset');
  });
});
