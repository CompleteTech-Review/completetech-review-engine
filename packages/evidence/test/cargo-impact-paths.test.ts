import { describe, expect, it } from 'vitest';
import { compareCargoImpactPaths, type CargoImpactMetadata } from '../src/cargo-impact-paths.js';

const metadata = (edges: Record<string, string[]>, order?: string[]): CargoImpactMetadata => {
  const ids = order ?? Object.keys(edges);
  return {
    packages: ids.map((id) => ({ id: `id-${id}`, name: id })),
    workspace_members: ids.map((id) => `id-${id}`),
    resolve: {
      nodes: ids.map((id) => ({
        id: `id-${id}`,
        deps: (edges[id] ?? []).map((target) => ({ pkg: `id-${target}` })),
      })),
    },
  };
};

describe('Cargo transitive impact paths', () => {
  it('returns new retained callers and deterministic shortest paths through a diamond and cycle', () => {
    const base = metadata({
      target: [],
      left: [],
      right: [],
      caller: ['left', 'right'],
      cycle: ['cycle'],
      isolated: [],
    });
    const head = metadata({
      target: [],
      left: ['target'],
      right: ['target'],
      caller: ['right', 'left'],
      cycle: ['target', 'cycle'],
      isolated: [],
      newcomer: ['target'],
      externalUser: ['external'],
      external: [],
    });
    const result = compareCargoImpactPaths({ targetMemberId: 'id-target', base, head });
    expect(result.complete).toBe(true);
    expect(result.dependencies).toEqual([
      { module: 'caller', kind: 'indirect', chain: ['caller', 'left', 'target'] },
      { module: 'cycle', kind: 'direct', chain: ['cycle', 'target'] },
      { module: 'left', kind: 'direct', chain: ['left', 'target'] },
      { module: 'right', kind: 'direct', chain: ['right', 'target'] },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('is independent of reordered decoded metadata', () => {
    const base = metadata({ target: [], a: [] });
    const head = metadata({ target: [], a: ['target'] });
    expect(compareCargoImpactPaths({ targetMemberId: 'id-target', base, head })).toEqual(
      compareCargoImpactPaths({
        targetMemberId: 'id-target',
        base: {
          ...base,
          packages: [...base.packages].reverse(),
          workspace_members: [...base.workspace_members].reverse(),
          resolve: { nodes: [...base.resolve!.nodes].reverse() },
        },
        head: {
          ...head,
          packages: [...head.packages].reverse(),
          workspace_members: [...head.workspace_members].reverse(),
          resolve: { nodes: [...head.resolve!.nodes].reverse() },
        },
      }),
    );
  });

  it('withholds impact for incomplete graphs and inconsistent target identity', () => {
    const base = metadata({ target: [], caller: [] });
    const incomplete = { ...metadata({ target: [], caller: ['target'] }), resolve: null };
    expect(
      compareCargoImpactPaths({ targetMemberId: 'id-target', base, head: incomplete }),
    ).toMatchObject({
      complete: false,
      dependencies: [],
      diagnostics: [{ code: 'incomplete_graph' }],
    });
    const renamed = {
      ...metadata({ target: [], caller: ['target'] }),
      packages: [
        { id: 'id-target', name: 'renamed' },
        { id: 'id-caller', name: 'caller' },
      ],
    };
    expect(
      compareCargoImpactPaths({ targetMemberId: 'id-target', base, head: renamed }),
    ).toMatchObject({
      complete: false,
      dependencies: [],
      diagnostics: [{ code: 'module_identity_changed', memberId: 'id-target' }],
    });
  });

  it('withholds impact when a removed member name is reused by a different package ID', () => {
    const base: CargoImpactMetadata = {
      packages: [
        { id: 'id-target', name: 'target' },
        { id: 'id-old', name: 'foo' },
      ],
      workspace_members: ['id-target', 'id-old'],
      resolve: {
        nodes: [
          { id: 'id-target', deps: [] },
          { id: 'id-old', deps: [] },
        ],
      },
    };
    const head: CargoImpactMetadata = {
      packages: [
        { id: 'id-target', name: 'target' },
        { id: 'id-new', name: 'foo' },
      ],
      workspace_members: ['id-target', 'id-new'],
      resolve: {
        nodes: [
          { id: 'id-target', deps: [] },
          { id: 'id-new', deps: [{ pkg: 'id-target' }] },
        ],
      },
    };

    expect(compareCargoImpactPaths({ targetMemberId: 'id-target', base, head })).toMatchObject({
      complete: false,
      dependencies: [],
      diagnostics: [{ code: 'module_identity_changed', memberId: 'id-new' }],
    });
  });

  it('diagnoses unknown changed members in stable order', () => {
    const result = compareCargoImpactPaths({
      targetMemberId: 'id-target',
      base: metadata({ target: [], caller: [] }),
      head: metadata({ target: [], caller: ['target'] }),
      changedMemberIds: ['missing-z', 'id-caller', 'missing-a'],
    });
    expect(result.diagnostics).toEqual([
      { code: 'unknown_changed_member', memberId: 'missing-a' },
      { code: 'unknown_changed_member', memberId: 'missing-z' },
    ]);
    expect(result.dependencies.map((item) => item.module)).toEqual(['caller']);
  });
});
