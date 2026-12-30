import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreNamespaceCollisions,
  type VeleroRestoreNamespaceCollisionInput,
} from '../src/velero-restore-namespace-collisions.js';

const object = (overrides: Record<string, unknown> = {}) => ({
  sourceNamespace: 'team-a',
  apiGroup: 'apps',
  resource: 'deployments',
  name: 'worker',
  selected: true,
  ...overrides,
});

const input = (
  overrides: Partial<VeleroRestoreNamespaceCollisionInput> = {},
): VeleroRestoreNamespaceCollisionInput => ({
  inventoryComplete: true,
  objects: [object()],
  namespaceMappings: [],
  ...overrides,
});

describe('reviewVeleroRestoreNamespaceCollisions', () => {
  it('reports distinct source namespaces resolving to one restore identity', () => {
    const report = reviewVeleroRestoreNamespaceCollisions(
      input({
        objects: [object(), object({ sourceNamespace: 'team-b' })],
        namespaceMappings: [
          { sourceNamespace: 'team-a', targetNamespace: 'shared' },
          { sourceNamespace: 'team-b', targetNamespace: 'shared' },
        ],
      }),
    );
    expect(report.status).toBe('collision');
    expect(report.collisions).toEqual([
      {
        targetNamespace: 'shared',
        apiGroup: 'apps',
        resource: 'deployments',
        name: 'worker',
        sources: [
          { sourceNamespace: 'team-a', observations: 1 },
          { sourceNamespace: 'team-b', observations: 1 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats repeated observations from one source as one identity', () => {
    const report = reviewVeleroRestoreNamespaceCollisions(input({ objects: [object(), object()] }));
    expect(report.status).toBe('clear');
    expect(report.collisions).toEqual([]);
    expect(report.observations).toEqual([
      expect.objectContaining({ targetNamespace: 'team-a', observations: 2 }),
    ]);
  });

  it('keeps unchanged destination namespaces and permits distinct names and kinds', () => {
    const report = reviewVeleroRestoreNamespaceCollisions(
      input({
        objects: [
          object(),
          object({ sourceNamespace: 'team-b', name: 'other' }),
          object({ sourceNamespace: 'team-b', resource: 'services' }),
        ],
      }),
    );
    expect(report.status).toBe('clear');
    expect(report.observations.map((item) => item.targetNamespace)).toEqual([
      'team-a',
      'team-b',
      'team-b',
    ]);
  });

  it('ignores excluded objects', () => {
    const report = reviewVeleroRestoreNamespaceCollisions(
      input({
        objects: [object(), object({ sourceNamespace: 'team-b', selected: false })],
        namespaceMappings: [{ sourceNamespace: 'team-b', targetNamespace: 'team-a' }],
      }),
    );
    expect(report.status).toBe('clear');
    expect(report.observations).toHaveLength(1);
  });

  it('does not assess a partial inventory as clear', () => {
    const report = reviewVeleroRestoreNamespaceCollisions(input({ inventoryComplete: false }));
    expect(report.status).toBe('unknown');
    expect(report.collisions).toEqual([]);
  });

  it('does not assess ambiguous mappings as clear', () => {
    const report = reviewVeleroRestoreNamespaceCollisions(
      input({
        namespaceMappings: [
          { sourceNamespace: 'team-a', targetNamespace: 'one' },
          { sourceNamespace: 'team-a', targetNamespace: 'two' },
        ],
      }),
    );
    expect(report.status).toBe('unknown');
    expect(report.ambiguousNamespaces).toEqual(['team-a']);
  });

  it('does not compare cluster-scoped resources', () => {
    const report = reviewVeleroRestoreNamespaceCollisions(
      input({
        objects: [
          object({ resource: 'nodes', apiGroup: '', scope: 'cluster' }),
          object({ sourceNamespace: 'team-b', resource: 'nodes', apiGroup: '', scope: 'cluster' }),
        ],
      }),
    );
    expect(report.status).toBe('clear');
    expect(report.observations).toEqual([]);
  });

  it('orders results deterministically and rejects malformed or oversized data', () => {
    const a = reviewVeleroRestoreNamespaceCollisions(
      input({ objects: [object({ sourceNamespace: 'z' }), object({ sourceNamespace: 'a' })] }),
    );
    const b = reviewVeleroRestoreNamespaceCollisions(
      input({ objects: [object({ sourceNamespace: 'a' }), object({ sourceNamespace: 'z' })] }),
    );
    expect(a).toEqual(b);
    expect(() =>
      reviewVeleroRestoreNamespaceCollisions(input({ objects: [object({ name: 'bad name' })] })),
    ).toThrow('invalid normalized input');
    expect(() =>
      reviewVeleroRestoreNamespaceCollisions(input({ objects: Array(1001).fill(object()) })),
    ).toThrow('invalid normalized input');
  });
});
