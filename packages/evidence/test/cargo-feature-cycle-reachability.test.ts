import { describe, expect, it } from 'vitest';
import {
  analyzeCargoFeatureCycleReachability,
  type CargoFeatureCycleSnapshot,
} from '../src/cargo-feature-cycle-reachability.js';

const snapshot = (
  featureEdges: CargoFeatureCycleSnapshot['featureEdges'],
  roots: CargoFeatureCycleSnapshot['roots'] = [{ packageId: 'p', feature: 'root' }],
  packages: CargoFeatureCycleSnapshot['workspace']['packages'] = [{ id: 'p', name: 'pkg' }],
): CargoFeatureCycleSnapshot => ({
  workspace: {
    packages,
    workspace_members: packages.map(({ id }) => id),
    resolve: { nodes: packages.map(({ id }) => ({ id, deps: [] })) },
  },
  featureEdges,
  roots,
});

const edge = (
  fromPackageId: string,
  fromFeature: string,
  toPackageId: string,
  toFeature: string,
) => ({
  from: { packageId: fromPackageId, feature: fromFeature },
  to: { packageId: toPackageId, feature: toFeature },
});

describe('Cargo feature cycle reachability', () => {
  it('reports a reachable self edge with a deterministic witness', () => {
    const result = analyzeCargoFeatureCycleReachability({
      base: snapshot([]),
      head: snapshot([edge('p', 'root', 'p', 'root')]),
    });
    expect(result.complete).toBe(true);
    expect(result.groups).toEqual([
      expect.objectContaining({
        status: 'new_cycle',
        members: [{ packageId: 'p', feature: 'root' }],
        witness: [
          { packageId: 'p', feature: 'root' },
          { packageId: 'p', feature: 'root' },
        ],
      }),
    ]);
  });

  it('keeps disconnected cycles separate and namesake features in different packages distinct', () => {
    const packages = [
      { id: 'p', name: 'pkg' },
      { id: 'q', name: 'other' },
    ];
    const result = analyzeCargoFeatureCycleReachability({
      base: snapshot([], [], packages),
      head: snapshot(
        [edge('p', 'same', 'p', 'same'), edge('q', 'same', 'q', 'same')],
        [{ packageId: 'p', feature: 'same' }],
        packages,
      ),
    });
    expect(result.groups).toHaveLength(2);
    expect(result.groups.map((group) => group.members[0]?.packageId)).toEqual(['p', 'q']);
    expect(result.groups.map((group) => group.status)).toEqual(['new_cycle', 'dormant']);
  });

  it('uses caller-resolved references across renamed dependency aliases', () => {
    const packages = [
      { id: 'app-id', name: 'app' },
      { id: 'lib-id', name: 'library' },
    ];
    const result = analyzeCargoFeatureCycleReachability({
      base: snapshot([], [], packages),
      head: snapshot(
        [edge('app-id', 'root', 'lib-id', 'entry'), edge('lib-id', 'entry', 'app-id', 'root')],
        [{ packageId: 'app-id', feature: 'root' }],
        packages,
      ),
    });
    expect(result.groups[0]).toMatchObject({ status: 'new_cycle', reachable: true });
  });

  it('does not mistake a diamond for a cycle', () => {
    const result = analyzeCargoFeatureCycleReachability({
      base: snapshot([]),
      head: snapshot([
        edge('p', 'root', 'p', 'left'),
        edge('p', 'root', 'p', 'right'),
        edge('p', 'left', 'p', 'leaf'),
        edge('p', 'right', 'p', 'leaf'),
      ]),
    });
    expect(result.groups).toEqual([]);
  });

  it('marks a newly reachable path into a previously dormant cyclic group', () => {
    const cycle = [edge('p', 'loop-a', 'p', 'loop-b'), edge('p', 'loop-b', 'p', 'loop-a')];
    const result = analyzeCargoFeatureCycleReachability({
      base: snapshot(cycle),
      head: snapshot([...cycle, edge('p', 'root', 'p', 'loop-a')]),
    });
    expect(result.groups[0]).toMatchObject({ status: 'newly_reachable', reachable: true });
    expect(result.groups[0]?.witness[0]).toEqual({ packageId: 'p', feature: 'root' });
  });

  it('marks a previously reachable cycle dormant when head roots no longer reach it', () => {
    const cycle = [edge('p', 'loop-a', 'p', 'loop-b'), edge('p', 'loop-b', 'p', 'loop-a')];
    const result = analyzeCargoFeatureCycleReachability({
      base: snapshot([...cycle, edge('p', 'root', 'p', 'loop-a')]),
      head: snapshot(cycle),
    });
    expect(result.groups).toEqual([
      expect.objectContaining({ status: 'dormant', reachable: false, witness: [] }),
    ]);
  });

  it('produces the same witness regardless of edge and root ordering', () => {
    const edges = [
      edge('p', 'root-b', 'p', 'cycle-a'),
      edge('p', 'root-a', 'p', 'cycle-a'),
      edge('p', 'cycle-a', 'p', 'cycle-b'),
      edge('p', 'cycle-b', 'p', 'cycle-a'),
    ];
    const first = analyzeCargoFeatureCycleReachability({
      base: snapshot([]),
      head: snapshot(edges, [
        { packageId: 'p', feature: 'root-b' },
        { packageId: 'p', feature: 'root-a' },
      ]),
    });
    const second = analyzeCargoFeatureCycleReachability({
      base: snapshot([]),
      head: snapshot([...edges].reverse(), [
        { packageId: 'p', feature: 'root-a' },
        { packageId: 'p', feature: 'root-b' },
      ]),
    });
    expect(second).toEqual(first);
    expect(first.groups[0]?.witness[0]).toEqual({ packageId: 'p', feature: 'root-a' });
  });

  it('returns unknown when a caller reference names a missing external package', () => {
    const result = analyzeCargoFeatureCycleReachability({
      base: snapshot([]),
      head: snapshot([edge('p', 'root', 'external-missing', 'x')]),
    });
    expect(result.complete).toBe(false);
    expect(result.groups).toEqual([]);
    expect(result.diagnostics).toContainEqual({ code: 'unresolved_feature_package', side: 'head' });
  });

  it('returns unknown for incomplete normalized workspace resolution', () => {
    const completeSnapshot = snapshot([edge('p', 'root', 'p', 'root')]);
    const incomplete: CargoFeatureCycleSnapshot = {
      ...completeSnapshot,
      workspace: { ...completeSnapshot.workspace, resolve: null },
    };
    const result = analyzeCargoFeatureCycleReachability({ base: snapshot([]), head: incomplete });
    expect(result.complete).toBe(false);
    expect(result.groups).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'incomplete_workspace',
      side: 'head',
      reason: 'resolve_absent',
    });
  });
});
