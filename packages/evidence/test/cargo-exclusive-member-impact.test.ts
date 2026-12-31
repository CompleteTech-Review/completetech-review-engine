import { describe, expect, it } from 'vitest';
import {
  compareCargoExclusiveMemberImpact as compare,
  type CargoExclusiveMemberMetadata,
} from '../src/cargo-exclusive-member-impact.js';

function graph(members: string[], edges: Record<string, string[]>) {
  return {
    packages: Object.keys(edges).map((id) => ({ id, name: id, version: '1.0.0' })),
    workspace_members: members,
    resolve: { nodes: Object.entries(edges).map(([id, dependencies]) => ({ id, dependencies })) },
  };
}

function reorder(input: CargoExclusiveMemberMetadata): CargoExclusiveMemberMetadata {
  return {
    packages: [...input.packages].reverse(),
    workspace_members: [...input.workspace_members].reverse(),
    resolve: {
      nodes: [...input.resolve!.nodes].reverse().map((node) => ({
        ...node,
        ...(node.deps && { deps: [...node.deps].reverse() }),
        ...(node.dependencies && { dependencies: [...node.dependencies].reverse() }),
      })),
    },
  };
}

const members = ['c', 'b', 'a'];
const base = graph(members, { a: ['lib'], b: [], c: [], lib: [] });
const head = graph(members, { a: ['lib'], b: ['lib'], c: [], lib: [] });

describe('compareCargoExclusiveMemberImpact', () => {
  it('reports a private dependency shared through renamed edges with stable shortest witnesses', () => {
    const location = { file: 'b/Cargo.toml', line: 5, column: 3 };
    const snapshot = {
      packages: [
        ...base.packages.filter(({ id }) => id !== 'lib'),
        { id: 'lib', name: 'lib', source: 'registry', version: '1.0.0' },
        { id: 'Z', name: 'last' },
        { id: 'd', name: 'first' },
      ],
      workspace_members: members,
      resolve: {
        nodes: [
          { id: 'a', dependencies: ['lib'] },
          {
            id: 'b',
            dependencies: ['lib'],
            deps: [
              { pkg: 'd', name: 'aaa' },
              { pkg: 'Z', name: 'z' },
              { pkg: 'Z', name: 'alias', location: { ...location, line: 10 } },
              { pkg: 'Z', name: 'alias', location: { ...location, extra: 'ignored' } },
            ],
          },
          { id: 'Z', deps: [{ pkg: 'b' }, { pkg: 'lib', name: 'renamed' }] },
          { id: 'd', dependencies: ['lib'] },
          { id: 'c', dependencies: ['b', 'c', 'lib', 'lib'] },
          { id: 'lib', dependencies: ['lib'] },
        ],
      },
    };
    const before = structuredClone(snapshot);
    const result = compare({ base, head: snapshot });
    expect(result).toMatchObject({
      status: 'compared',
      complete: true,
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    });
    expect(result.impacts).toEqual([
      {
        packageId: 'lib',
        name: 'lib',
        version: '1.0.0',
        source: 'registry',
        kind: 'private_to_shared',
        retainedRoots: ['a'],
        newRoots: [
          {
            root: 'b',
            path: ['b', 'Z', 'lib'],
            steps: [
              { fromPackageId: 'b', toPackageId: 'Z', edgeName: 'alias', location },
              { fromPackageId: 'Z', toPackageId: 'lib', edgeName: 'renamed' },
            ],
          },
          {
            root: 'c',
            path: ['c', 'lib'],
            steps: [{ fromPackageId: 'c', toPackageId: 'lib', edgeName: null }],
          },
        ],
      },
    ]);
    expect(snapshot).toEqual(before);
    expect(compare({ base: reorder(base), head: reorder(snapshot) })).toEqual(result);
  });

  it('reports further sharing separately and sorts impacts by opaque package ID', () => {
    const prior = graph(members, { a: ['x', 'Y'], b: ['x'], c: [], x: [], Y: [] });
    const next = graph(members, { a: ['x', 'Y'], b: ['x'], c: ['x', 'Y'], x: [], Y: [] });
    expect(compare({ base: prior, head: next }).impacts).toMatchObject([
      {
        packageId: 'Y',
        kind: 'private_to_shared',
        retainedRoots: ['a'],
        newRoots: [{ root: 'c' }],
      },
      {
        packageId: 'x',
        kind: 'shared_expansion',
        retainedRoots: ['a', 'b'],
        newRoots: [{ root: 'c' }],
      },
    ]);
  });

  it('never conflates same-name versions or reports a version replacement as sharing', () => {
    const prior = graph(members, { a: ['lib'], b: [], c: [], lib: [], other: [] });
    const next = graph(members, { a: ['other'], b: ['other'], c: [], lib: [], other: [] });
    for (const snapshot of [prior, next]) {
      snapshot.packages[4] = { id: 'other', name: 'lib', version: '2.0.0' };
    }
    expect(compare({ base: prior, head: next })).toMatchObject({ status: 'compared', impacts: [] });
    next.resolve.nodes[0]!.dependencies.push('lib');
    next.resolve.nodes[2]!.dependencies.push('lib');
    expect(compare({ base: prior, head: next }).impacts).toMatchObject([
      { packageId: 'lib', version: '1.0.0', retainedRoots: ['a'], newRoots: [{ root: 'c' }] },
    ]);
  });

  it('keeps identical package labels separate and ignores feature hints and path shortening', () => {
    const left = 'opaque:left#1';
    const right = 'opaque:right#1';
    const packages = [
      { id: 'a', name: 'app' },
      { id: 'b', name: 'worker' },
      { id: 'mid', name: 'mid' },
      ...[left, right].map((id) => ({ id, name: 'lib', version: '1.0.0', source: null })),
    ];
    const common = [
      { id: 'mid', dependencies: [left] },
      { id: left, dependencies: [] },
      { id: right, dependencies: [] },
    ];
    const prior = {
      packages,
      workspace_members: ['a', 'b'],
      resolve: {
        nodes: [...common, { id: 'a', dependencies: ['mid'] }, { id: 'b', dependencies: [right] }],
      },
    };
    const next = {
      ...prior,
      resolve: {
        nodes: [
          ...common,
          { id: 'a', dependencies: [left] },
          {
            id: 'b',
            deps: [{ pkg: right, name: 'lib' }],
            dependencies: [left, right],
            features: ['lib'],
          },
        ],
      },
    };
    expect(compare({ base: prior, head: next })).toMatchObject({ status: 'compared', impacts: [] });
    const expanded = {
      ...next,
      resolve: {
        nodes: [
          ...common,
          { id: 'a', dependencies: [left] },
          { id: 'b', dependencies: [left, right] },
        ],
      },
    };
    expect(compare({ base: prior, head: expanded }).impacts).toMatchObject([
      {
        packageId: left,
        name: 'lib',
        source: null,
        retainedRoots: ['a'],
        newRoots: [{ root: 'b' }],
      },
    ]);
  });

  it('ignores unchanged, contracted, exchanged or partially lost root sets even with net growth', () => {
    for (const after of [head, base, graph(members, { a: [], b: ['lib'], c: ['lib'], lib: [] })]) {
      expect(compare({ base: head, head: after }).impacts).toEqual([]);
    }
    const exchanged = graph(members, { a: [], b: ['lib'], c: ['lib'], lib: [] });
    expect(compare({ base, head: exchanged }).impacts).toEqual([]);
  });

  it('compares only retained roots and skips disconnected or first-time dependencies', () => {
    const prior = graph(['gone', 'a', 'b'], {
      gone: ['lib'],
      a: ['lib'],
      b: [],
      lib: [],
      idle: ['lib'],
    });
    const next = graph(['added', 'a', 'b'], {
      added: ['lib'],
      a: ['lib', 'idle'],
      b: [],
      lib: [],
      idle: ['lib'],
    });
    expect(compare({ base: prior, head: next })).toMatchObject({ status: 'compared', impacts: [] });
    next.resolve.nodes[2]!.dependencies.push('added', 'idle');
    expect(compare({ base: prior, head: next }).impacts).toMatchObject([
      {
        packageId: 'lib',
        retainedRoots: ['a'],
        newRoots: [{ root: 'b', path: ['b', 'added', 'lib'] }],
      },
    ]);
    expect(
      compare({ base: prior, head: graph(['new'], { new: ['lib'], lib: [] }) }).impacts,
    ).toEqual([]);
  });

  it('counts workspace dependencies without counting self reachability through cycles', () => {
    const roots = [...members, 'lib'];
    const prior = graph(roots, { a: ['lib'], b: [], c: [], lib: ['a'] });
    const next = graph(roots, { a: ['lib'], b: ['a'], c: [], lib: ['a'] });
    expect(compare({ base: prior, head: next }).impacts).toMatchObject([
      { packageId: 'a', retainedRoots: ['lib'], newRoots: [{ root: 'b' }] },
      {
        packageId: 'lib',
        retainedRoots: ['a'],
        newRoots: [{ root: 'b', path: ['b', 'a', 'lib'] }],
      },
    ]);
  });

  it('suppresses all conclusions for incomplete resolution on either side', () => {
    const missing = (id: string) => ({
      ...base,
      resolve: { nodes: base.resolve.nodes.filter((n) => n.id !== id) },
    });
    const cases = [
      [{ ...base, resolve: null }, 'resolve_absent'],
      [missing('c'), 'missing_member_node'],
      [missing('lib'), 'missing_dependency_node'],
      [graph(members, { a: ['unknown'], b: [], c: [] }), 'unresolved_package_ref'],
      [{ ...base, packages: base.packages.slice(0, -1) }, 'unresolved_package_ref'],
    ] as const;
    for (const [broken, code] of cases) {
      for (const side of ['base', 'head'] as const) {
        const result = compare({ base, head, [side]: broken });
        expect(result).toMatchObject({ status: 'inconclusive', complete: false, impacts: [] });
        expect(result.diagnostics).toContainEqual({ side, code });
      }
    }
  });

  it('rejects conflicting facts about the same ID with deterministic diagnostics', () => {
    const changed = {
      ...head,
      packages: head.packages.map((pkg) => ({ ...pkg, version: '2.0.0' })),
    };
    const result = compare({ base, head: changed });
    expect(result).toMatchObject({
      status: 'inconclusive',
      impacts: [],
      diagnostics: ['a', 'b', 'c', 'lib'].map((packageId) => ({
        code: 'package_identity_changed',
        packageId,
      })),
    });
    expect(compare({ base: reorder(base), head: reorder(changed) })).toEqual(result);
  });

  it('rejects malformed, unsafe, sparse, duplicate and oversized inputs without echoing them', () => {
    const bad = 'untrusted-value';
    const location = { file: 'Cargo.toml', line: 1 };
    const withLocation = (value: unknown) => ({
      ...head,
      resolve: { nodes: [{ id: 'a', deps: [{ pkg: 'lib', location: value }] }] },
    });
    for (const snapshot of [
      null,
      { ...base, packages: [...base.packages, ...base.packages] },
      { ...base, workspace_members: ['a', 'a'] },
      { ...base, workspace_members: new Array(3) },
      { ...base, resolve: { nodes: new Array(1001) } },
      { ...base, resolve: { nodes: [{ id: 'a', deps: new Array(2) }] } },
      { ...base, resolve: { nodes: [{ id: 'a', dependencies: Array(10_001).fill('lib') }] } },
      { ...base, packages: [...base.packages, { id: bad, name: bad, version: 'v'.repeat(129) }] },
      { ...base, packages: [...base.packages, { id: 'x'.repeat(1025), name: bad }] },
      withLocation({ ...location, file: '../' + bad }),
      withLocation({ ...location, line: 0 }),
      withLocation({ ...location, column: 1_000_001 }),
    ]) {
      expect(() => compare({ base, head: snapshot as CargoExclusiveMemberMetadata })).toThrowError(
        /^invalid cargo exclusive member impact input$/,
      );
    }
  });

  it('fails closed when many small paths exceed the aggregate root bound', () => {
    const targets = Array.from({ length: 101 }, (_, i) => 't' + i);
    const roots = Array.from({ length: 100 }, (_, i) => 'r' + i);
    const leaves = Object.fromEntries(targets.map((id) => [id, []]));
    const prior = graph(roots, {
      ...leaves,
      ...Object.fromEntries(roots.map((id) => [id, []])),
      r0: targets,
    });
    const next = graph(roots, {
      ...leaves,
      ...Object.fromEntries(roots.map((id) => [id, ['hub']])),
      hub: targets,
    });
    expect(compare({ base: prior, head: next })).toMatchObject({
      status: 'inconclusive',
      complete: false,
      impacts: [],
      diagnostics: [{ code: 'impact_limit_exceeded' }],
    });
  });

  it('bounds traversal across roots even if a dense cyclic graph produces no impacts', () => {
    const roots = Array.from({ length: 400 }, (_, i) => 'r' + i);
    const edges = Object.fromEntries(
      roots.map((id, i) => [
        id,
        Array.from({ length: 10 }, (_, j) => roots[(i + j + 1) % roots.length]!),
      ]),
    );
    const dense = graph(roots, edges);
    expect(compare({ base: dense, head: dense })).toMatchObject({
      status: 'inconclusive',
      complete: false,
      impacts: [],
      diagnostics: [{ code: 'traversal_limit_exceeded' }],
    });
  });

  it('bounds aggregate witness length without returning partial paths', () => {
    const chain = Array.from({ length: 500 }, (_, i) => 'p' + i);
    const edges = Object.fromEntries(chain.map((id, i) => [id, chain.slice(i + 1, i + 2)]));
    const prior = graph(members, { a: ['p0'], b: [], c: [], ...edges });
    const next = graph(members, { a: ['p0'], b: ['p0'], c: [], ...edges });
    expect(compare({ base: prior, head: next })).toMatchObject({
      status: 'inconclusive',
      complete: false,
      impacts: [],
      diagnostics: [{ code: 'impact_limit_exceeded' }],
    });
  });
});
