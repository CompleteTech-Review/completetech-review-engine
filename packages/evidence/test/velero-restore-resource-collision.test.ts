import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreResourceCollisions,
  type VeleroRestoreInventory,
  type VeleroRestoreResource,
} from '../src/velero-restore-resource-collision.js';

const object = (
  namespace: string | null,
  patch: Partial<VeleroRestoreResource> = {},
): VeleroRestoreResource => ({
  apiGroup: 'apps',
  resource: 'deployments',
  apiVersion: 'apps/v1',
  namespace,
  name: 'api',
  included: true,
  ...patch,
});
const mapping = (from: string, to: string, line: number) => ({
  from,
  to,
  source: { file: 'restore/plan.yaml', line },
});
const blue = mapping('blue', 'shared', 8);
const green = mapping('green', 'shared', 9);
const inventory = (patch: Partial<VeleroRestoreInventory> = {}): VeleroRestoreInventory => ({
  inventoryComplete: true,
  resources: [object('blue'), object('green')],
  namespaceMappings: [blue, green],
  ...patch,
});
const review = (after = inventory(), before = inventory({ namespaceMappings: [] })) =>
  reviewVeleroRestoreResourceCollisions({ before, after });

describe('reviewVeleroRestoreResourceCollisions', () => {
  it('identifies the target and both mapping locations across API versions', () => {
    const alias = object('green', { apiVersion: 'apps/v1beta1' });
    const result = review(inventory({ resources: [alias, object('blue')] }));
    expect(result).toMatchObject({
      status: 'compared',
      evidenceLevel: 'model_inferred',
      omittedPairCount: 0,
      collisions: [
        {
          evidenceLevel: 'model_inferred',
          target: { apiGroup: 'apps', resource: 'deployments', namespace: 'shared', name: 'api' },
          sources: [
            { namespace: 'blue', mappingSource: blue.source },
            { namespace: 'green', mappingSource: green.source },
          ],
        },
      ],
    });
    expect(review(inventory({ resources: [alias, object('green')] })).collisions).toEqual([]);
    expect(review(inventory({ resources: [alias, object('blue'), object('green')] }))).toEqual(
      result,
    );
  });

  it('includes an unmapped resident of the destination from the same backup', () => {
    const config = { apiGroup: '', resource: 'configmaps', apiVersion: 'v1' };
    const result = review(
      inventory({
        resources: [object('shared', config), object('blue', config)],
        namespaceMappings: [blue],
      }),
    );
    expect(result.collisions).toMatchObject([
      {
        target: { apiGroup: '', resource: 'configmaps', name: 'api', namespace: 'shared' },
        sources: [
          { namespace: 'blue', mappingSource: blue.source },
          { namespace: 'shared', mappingSource: null },
        ],
      },
    ]);
  });

  it('does not infer an object collision from a common namespace alone', () => {
    const resources = [
      object('blue'),
      object('green', { resource: 'statefulsets' }),
      object('green', { apiGroup: 'custom.example', apiVersion: 'custom.example/v1' }),
      object('green', { name: 'worker' }),
    ];
    expect(review(inventory({ resources })).collisions).toEqual([]);
    expect(review(inventory({ resources: [] })).collisions).toEqual([]);
  });

  it('applies each mapping once and keeps distinct destination namespaces separate', () => {
    const mappings = [mapping('blue', 'green', 1), green];
    expect(review(inventory({ namespaceMappings: mappings })).collisions).toEqual([]);
  });

  it('ignores filtered objects and cluster-scoped resources, including namespace objects', () => {
    const cluster = object(null, {
      apiGroup: '',
      resource: 'namespaces',
      name: 'blue',
      apiVersion: 'v1',
    });
    const resources = [
      object('blue'),
      object('green', { included: false }),
      cluster,
      { ...cluster, name: 'green' },
    ];
    expect(review(inventory({ resources })).collisions).toEqual([]);
  });

  it('reports only new pairs when a third source joins a previously colliding pair', () => {
    const after = inventory({ resources: [object('green'), object('shared'), object('blue')] });
    const before = inventory({
      namespaceMappings: [mapping('green', 'old', 2), mapping('blue', 'old', 3)],
      resources: [object('blue', { apiVersion: 'apps/v1beta1' }), object('green')],
    });
    expect(
      review(after, before).collisions.map((pair) => pair.sources.map((s) => s.namespace)),
    ).toEqual([
      ['blue', 'shared'],
      ['green', 'shared'],
    ]);
    expect(review(after, after).collisions).toEqual([]);
    expect(review(before, after).collisions).toEqual([]);
  });

  it('counts newly included sources even when mappings are unchanged', () => {
    const before = inventory({ resources: [object('blue'), object('green', { included: false })] });
    expect(review(inventory(), before).collisions).toHaveLength(1);
  });

  it('preserves uncertainty on either side of the comparison', () => {
    const partial = inventory({ inventoryComplete: false });
    for (const result of [
      review(partial),
      review(inventory(), partial),
      review(partial, partial),
    ]) {
      expect(result).toMatchObject({
        status: 'unknown',
        evidenceLevel: 'model_inferred',
        collisions: [],
      });
    }
  });

  it('sorts targets and pairs deterministically without mutating or aliasing input', () => {
    const resources = ['green', 'blue', 'shared'].flatMap((ns) => [
      object(ns, { name: 'web' }),
      object(ns),
    ]);
    const after = inventory({ resources, namespaceMappings: [green, blue] });
    const original = structuredClone(after);
    const result = review(after);
    expect(result.collisions.map((c) => c.target.name)).toEqual([
      'api',
      'api',
      'api',
      'web',
      'web',
      'web',
    ]);
    expect(result).toEqual(review(inventory({ resources: resources.toReversed() })));
    expect(after).toEqual(original);
    expect(result.collisions[0]!.sources[0].mappingSource).not.toBe(blue.source);
  });

  it('bounds output and counts only omitted new pairs', () => {
    const resources = Array.from({ length: 100 }, (_, i) => object('team-' + i));
    const namespaceMappings = resources.map((r, i) => mapping(r.namespace!, 'shared', i + 1));
    const before = inventory({ resources, namespaceMappings: namespaceMappings.slice(0, 50) });
    const result = review(inventory({ resources, namespaceMappings }), before);
    expect(result.collisions).toHaveLength(1000);
    expect(result.omittedPairCount).toBe(4950 - 1225 - 1000);
    expect(result).toEqual(
      review(
        inventory({
          resources: resources.toReversed(),
          namespaceMappings: namespaceMappings.toReversed(),
        }),
        before,
      ),
    );
  });

  it('rejects ambiguous mappings, contradictory aliases, malformed records and oversized inputs', () => {
    const invalid = [
      { namespaceMappings: [blue, mapping('blue', 'other', 10)] },
      { namespaceMappings: [mapping('blue', 'shared', 0)] },
      { namespaceMappings: [{ ...blue, source: { file: '../outside', line: 1 } }] },
      {
        resources: [
          object('blue'),
          object('blue', { apiVersion: 'apps/v1beta1', included: false }),
        ],
      },
      { resources: [object('')] },
      { resources: [object('unresolved.ns')] },
      { namespaceMappings: [mapping('blue', 'x'.repeat(64), 5)] },
      { resources: [object('blue', { resource: '' })] },
      { resources: [object('blue', { name: 'a'.repeat(254) })] },
      { resources: [{ ...object('blue'), included: 'false' }] },
      { inventoryComplete: 'yes' },
      { resources: new Array(1) },
      { namespaceMappings: new Array(1) },
      { resources: Array(5001).fill(object('blue')) },
      {
        namespaceMappings: Array.from({ length: 1001 }, (_, i) =>
          mapping('team-' + i, 'shared', 1),
        ),
      },
    ];
    for (const patch of invalid) {
      const bad = inventory(patch as Partial<VeleroRestoreInventory>);
      expect(() => review(bad)).toThrow(/^invalid normalized input$/);
      expect(() => review(inventory(), bad)).toThrow(/^invalid normalized input$/);
    }
  });
});
