import { describe, expect, it } from 'vitest';
import {
  compareCargoDefaultMemberReachability,
  type CargoDefaultMemberMetadata,
} from '../src/cargo-default-member-reachability.js';

const make = (
  edges: Record<string, string[]>,
  defaults: string[] | undefined,
  versions: Record<string, string> = {},
): CargoDefaultMemberMetadata => {
  const names = Object.keys(edges);
  return {
    packages: names.map((name) => ({ id: `id-${name}`, name, version: versions[name] ?? '1.0.0' })),
    workspace_members: names.map((name) => `id-${name}`),
    ...(defaults === undefined
      ? {}
      : { workspace_default_members: defaults.map((name) => `id-${name}`) }),
    resolve: {
      nodes: names.map((name) => ({
        id: `id-${name}`,
        deps: edges[name]!.map((to) => ({ pkg: `id-${to}`, dep_kinds: [{ kind: 'normal' }] })),
      })),
    },
  };
};

const markDevEdge = (
  metadata: CargoDefaultMemberMetadata,
  from: string,
  to: string,
): CargoDefaultMemberMetadata => ({
  ...metadata,
  resolve: {
    nodes: metadata.resolve!.nodes.map((node) =>
      node.id === `id-${from}`
        ? {
            ...node,
            deps: node.deps!.map((dep) =>
              dep.pkg === `id-${to}` ? { ...dep, dep_kinds: [{ kind: 'dev' }] } : dep,
            ),
          }
        : node,
    ),
  },
});

describe('Cargo default member reachability', () => {
  it('reports removed roots still reached and surviving crates that become unreachable with stable diamond paths', () => {
    const base = make(
      { app: ['left', 'right'], left: ['shared'], right: ['shared'], shared: [], extra: [] },
      ['app', 'extra'],
    );
    const head = make(
      { app: ['left', 'extra'], left: [], right: ['shared'], shared: [], extra: [] },
      ['app'],
    );
    const result = compareCargoDefaultMemberReachability({ base, head });
    expect(result.status).toBe('compared');
    expect(result.losses).toEqual([
      { crate: 'extra', kind: 'removed_default_root_still_reached', priorPath: ['extra'] },
      { crate: 'right', kind: 'surviving_crate_unreachable', priorPath: ['app', 'right'] },
      {
        crate: 'shared',
        kind: 'surviving_crate_unreachable',
        priorPath: ['app', 'left', 'shared'],
      },
    ]);
  });

  it('handles shared roots and cycles without duplicate or unstable paths', () => {
    const base = make({ a: ['b', 'c'], b: ['a', 'lost'], c: ['lost'], lost: [] }, ['a', 'b']);
    const head = make({ a: ['b'], b: ['a'], c: ['lost'], lost: [] }, ['b', 'a']);
    const first = compareCargoDefaultMemberReachability({ base, head });
    const reordered: CargoDefaultMemberMetadata = {
      ...head,
      packages: [...head.packages].reverse(),
      workspace_members: [...head.workspace_members].reverse(),
      workspace_default_members: [...head.workspace_default_members!].reverse(),
      resolve: { nodes: [...head.resolve!.nodes].reverse() },
    };
    expect(compareCargoDefaultMemberReachability({ base, head: reordered })).toEqual(first);
    expect(first.losses).toEqual([
      { crate: 'c', kind: 'surviving_crate_unreachable', priorPath: ['a', 'c'] },
      { crate: 'lost', kind: 'surviving_crate_unreachable', priorPath: ['b', 'lost'] },
    ]);
  });

  it('does not report crates removed from the workspace', () => {
    const result = compareCargoDefaultMemberReachability({
      base: make({ app: ['gone'], gone: [] }, ['app']),
      head: make({ app: [] }, ['app']),
    });
    expect(result.status).toBe('compared');
    expect(result.losses).toEqual([]);
  });

  it('does not treat dev-only edges as default-member coverage', () => {
    const base = make({ app: ['extra'], extra: [] }, ['app', 'extra']);
    const head = markDevEdge(make({ app: ['extra'], extra: [] }, ['app']), 'app', 'extra');
    expect(compareCargoDefaultMemberReachability({ base, head })).toMatchObject({
      status: 'compared',
      losses: [{ crate: 'extra', kind: 'surviving_crate_unreachable', priorPath: ['extra'] }],
    });

    const unchangedRootsBase = make({ app: ['lib'], lib: [] }, ['app']);
    const unchangedRootsHead = markDevEdge(make({ app: ['lib'], lib: [] }, ['app']), 'app', 'lib');
    expect(
      compareCargoDefaultMemberReachability({
        base: unchangedRootsBase,
        head: unchangedRootsHead,
      }),
    ).toMatchObject({
      status: 'compared',
      losses: [{ crate: 'lib', kind: 'surviving_crate_unreachable', priorPath: ['app', 'lib'] }],
    });

    const buildEdge: CargoDefaultMemberMetadata = {
      ...unchangedRootsHead,
      resolve: {
        nodes: unchangedRootsHead.resolve!.nodes.map((node) =>
          node.id === 'id-app'
            ? {
                ...node,
                deps: node.deps!.map((dep) =>
                  dep.pkg === 'id-lib' ? { ...dep, dep_kinds: [{ kind: 'build' }] } : dep,
                ),
              }
            : node,
        ),
      },
    };
    expect(
      compareCargoDefaultMemberReachability({ base: unchangedRootsBase, head: buildEdge }),
    ).toMatchObject({ status: 'compared', losses: [] });
  });

  it('treats missing dependency kinds as inconclusive', () => {
    const complete = make({ app: ['lib'], lib: [] }, ['app']);
    const nodes = complete.resolve!.nodes.map((node) =>
      node.id === 'id-app' ? { ...node, deps: [{ pkg: 'id-lib' }] } : node,
    );
    const missingKinds = { ...complete, resolve: { nodes } };
    expect(
      compareCargoDefaultMemberReachability({ base: missingKinds, head: complete }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete_graph', side: 'base', reason: 'missing_dep_kinds' }],
      losses: [],
    });
  });

  it('treats absent defaults, incomplete resolution, unresolved roots, and version ambiguity as inconclusive', () => {
    const complete = make({ app: ['lib'], lib: [] }, ['app']);
    const absent = make({ app: ['lib'], lib: [] }, undefined);
    const unresolved = { ...complete, workspace_default_members: ['missing'] };
    const incomplete = { ...complete, resolve: { nodes: [{ id: 'id-app', deps: [] }] } };
    const changedVersion = make({ app: ['lib'], lib: [] }, ['app'], { lib: '2.0.0' });
    for (const pair of [
      { base: absent, head: complete },
      { base: complete, head: unresolved },
      { base: incomplete, head: complete },
      { base: complete, head: changedVersion },
    ]) {
      expect(compareCargoDefaultMemberReachability(pair)).toMatchObject({
        status: 'inconclusive',
        losses: [],
      });
    }
  });

  it('rejects oversized default root lists', () => {
    const metadata = make({ app: [] }, ['app']);
    expect(() =>
      compareCargoDefaultMemberReachability({
        base: {
          ...metadata,
          workspace_default_members: Array.from({ length: 1001 }, () => 'id-app'),
        },
        head: metadata,
      }),
    ).toThrow('invalid cargo default member input');
  });
});
