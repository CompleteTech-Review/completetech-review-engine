import { describe, expect, it } from 'vitest';
import {
  CARGO_WORKSPACE_GRAPH_VERSION,
  projectCargoWorkspaceGraph,
  type CargoMetadataInput,
} from '../src/cargo-workspace-graph.js';
import { compareImportCycles } from '../src/import-cycle-delta.js';

const pkg = (id: string, name: string, version = '0.1.0') => ({ id, name, version });

describe('cargo workspace graph adapter', () => {
  it('projects resolved intra-workspace dependencies and keeps external crates outside the graph', () => {
    const metadata: CargoMetadataInput = {
      packages: [
        pkg('id-app', 'app'),
        pkg('id-core', 'core'),
        pkg('id-ext-1', 'serde', '1.0.100'),
        pkg('id-ext-2', 'serde', '1.0.210'),
      ],
      workspace_members: ['id-app', 'id-core'],
      resolve: {
        nodes: [
          {
            id: 'id-app',
            deps: [
              { name: 'core', pkg: 'id-core' },
              { name: 'serde', pkg: 'id-ext-1' },
            ],
          },
          {
            id: 'id-core',
            deps: [{ name: 'serde', pkg: 'id-ext-2' }],
          },
          { id: 'id-ext-1', deps: [] },
          { id: 'id-ext-2', deps: [] },
        ],
      },
    };

    const result = projectCargoWorkspaceGraph(metadata);
    expect(result).toEqual({
      adapterVersion: CARGO_WORKSPACE_GRAPH_VERSION,
      evidenceCeiling: 'static_tool',
      complete: true,
      incompleteReasons: [],
      modules: [
        { module: 'app', imports: ['core'] },
        { module: 'core', imports: [] },
      ],
    });
  });

  it('resolves renamed dependency labels by opaque package ID and preserves isolated members', () => {
    const metadata: CargoMetadataInput = {
      packages: [
        pkg('opaque://alpha#1', 'alpha'),
        pkg('opaque://beta#2', 'beta'),
        pkg('opaque://gamma#3', 'gamma'),
      ],
      workspace_members: ['opaque://alpha#1', 'opaque://beta#2', 'opaque://gamma#3'],
      resolve: {
        nodes: [
          {
            id: 'opaque://alpha#1',
            deps: [
              { name: 'renamed_beta', pkg: 'opaque://beta#2' },
              { name: 'renamed_beta_alias', pkg: 'opaque://beta#2' },
            ],
          },
          { id: 'opaque://beta#2', deps: [] },
          { id: 'opaque://gamma#3', deps: [] },
        ],
      },
    };

    const result = projectCargoWorkspaceGraph(metadata);
    expect(result.complete).toBe(true);
    expect(result.incompleteReasons).toEqual([]);
    expect(result.modules).toEqual([
      { module: 'alpha', imports: ['beta'] },
      { module: 'beta', imports: [] },
      { module: 'gamma', imports: [] },
    ]);
  });

  it('handles two versions of an external crate with identical crate names without ambiguity', () => {
    const metadata: CargoMetadataInput = {
      packages: [
        pkg('ws-a', 'service-a'),
        pkg('ws-b', 'service-b'),
        pkg('reg-rand-08', 'rand', '0.8.5'),
        pkg('reg-rand-09', 'rand', '0.9.0'),
      ],
      workspace_members: ['ws-a', 'ws-b'],
      resolve: {
        nodes: [
          {
            id: 'ws-a',
            deps: [
              { name: 'rand', pkg: 'reg-rand-08' },
              { name: 'service_b', pkg: 'ws-b' },
            ],
          },
          {
            id: 'ws-b',
            deps: [{ name: 'rand', pkg: 'reg-rand-09' }],
          },
          { id: 'reg-rand-08', deps: [] },
          { id: 'reg-rand-09', deps: [] },
        ],
      },
    };

    const result = projectCargoWorkspaceGraph(metadata);
    expect(result.complete).toBe(true);
    expect(result.modules).toEqual([
      { module: 'service-a', imports: ['service-b'] },
      { module: 'service-b', imports: [] },
    ]);
  });

  it('falls back to node.dependencies when node.deps is absent', () => {
    const metadata: CargoMetadataInput = {
      packages: [pkg('p1', 'one'), pkg('p2', 'two')],
      workspace_members: ['p1', 'p2'],
      resolve: {
        nodes: [
          { id: 'p1', dependencies: ['p2'] },
          { id: 'p2', dependencies: [] },
        ],
      },
    };

    const result = projectCargoWorkspaceGraph(metadata);
    expect(result.complete).toBe(true);
    expect(result.modules).toEqual([
      { module: 'one', imports: ['two'] },
      { module: 'two', imports: [] },
    ]);
  });

  it('produces identical output under reordered metadata and detects a new workspace cycle via compareImportCycles', () => {
    const base: CargoMetadataInput = {
      packages: [
        pkg('id-a', 'crate-a'),
        pkg('id-b', 'crate-b'),
        pkg('id-c', 'crate-c'),
        pkg('id-ext', 'tokio', '1.40.0'),
      ],
      workspace_members: ['id-a', 'id-b', 'id-c'],
      resolve: {
        nodes: [
          {
            id: 'id-a',
            deps: [
              { name: 'b_alias', pkg: 'id-b' },
              { name: 'tokio', pkg: 'id-ext' },
            ],
          },
          { id: 'id-b', deps: [] },
          { id: 'id-c', deps: [] },
          { id: 'id-ext', deps: [] },
        ],
      },
    };

    const head: CargoMetadataInput = {
      packages: [...base.packages].reverse(),
      workspace_members: [...base.workspace_members].reverse(),
      resolve: {
        nodes: [
          { id: 'id-ext', deps: [] },
          { id: 'id-c', deps: [] },
          {
            id: 'id-b',
            deps: [{ name: 'a_alias', pkg: 'id-a' }],
          },
          {
            id: 'id-a',
            deps: [
              { name: 'tokio', pkg: 'id-ext' },
              { name: 'b_alias', pkg: 'id-b' },
            ],
          },
        ],
      },
    };

    const baseBefore = structuredClone(base);
    const headBefore = structuredClone(head);

    const baseProjected = projectCargoWorkspaceGraph(base);
    const headProjected = projectCargoWorkspaceGraph(head);
    const headReordered = projectCargoWorkspaceGraph({
      packages: [...head.packages].reverse(),
      workspace_members: [...head.workspace_members].reverse(),
      resolve: {
        nodes: [...head.resolve!.nodes].reverse().map((node) => ({
          id: node.id,
          ...(node.deps ? { deps: [...node.deps].reverse() } : {}),
        })),
      },
    });

    expect(baseProjected.complete).toBe(true);
    expect(headProjected.complete).toBe(true);
    expect(headReordered).toEqual(headProjected);
    expect(base).toEqual(baseBefore);
    expect(head).toEqual(headBefore);

    const delta = compareImportCycles({
      base: baseProjected.modules,
      head: headProjected.modules,
    });
    expect(delta.evidenceCeiling).toBe('static_tool');
    expect(delta.cycles).toEqual([
      {
        status: 'new',
        modules: ['crate-a', 'crate-b'],
        witness: ['crate-a', 'crate-b', 'crate-a'],
      },
    ]);
  });

  it('flags absent resolution as incomplete so partial data cannot appear cycle-free', () => {
    const cases: CargoMetadataInput[] = [
      {
        packages: [pkg('id-a', 'a'), pkg('id-b', 'b')],
        workspace_members: ['id-a', 'id-b'],
      },
      {
        packages: [pkg('id-a', 'a'), pkg('id-b', 'b')],
        workspace_members: ['id-a', 'id-b'],
        resolve: null,
      },
    ];
    for (const metadata of cases) {
      const result = projectCargoWorkspaceGraph(metadata);
      expect(result.complete).toBe(false);
      expect(result.incompleteReasons).toEqual(['resolve_absent']);
      expect(result.evidenceCeiling).toBe('static_tool');
      expect(result.modules).toEqual([
        { module: 'a', imports: [] },
        { module: 'b', imports: [] },
      ]);
    }
  });

  it('flags missing workspace member nodes in resolve as incomplete', () => {
    const result = projectCargoWorkspaceGraph({
      packages: [pkg('id-a', 'a'), pkg('id-b', 'b')],
      workspace_members: ['id-a', 'id-b'],
      resolve: {
        nodes: [{ id: 'id-a', deps: [] }],
      },
    });
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual(['missing_member_node']);
    expect(result.modules).toEqual([
      { module: 'a', imports: [] },
      { module: 'b', imports: [] },
    ]);
  });

  it('flags unresolved package references in workspace members and dependency edges as incomplete', () => {
    const missingMemberPkg = projectCargoWorkspaceGraph({
      packages: [pkg('id-a', 'a')],
      workspace_members: ['id-a', 'id-missing'],
      resolve: {
        nodes: [
          { id: 'id-a', deps: [] },
          { id: 'id-missing', deps: [] },
        ],
      },
    });
    expect(missingMemberPkg.complete).toBe(false);
    expect(missingMemberPkg.incompleteReasons).toEqual(['unresolved_package_ref']);
    expect(missingMemberPkg.modules).toEqual([{ module: 'a', imports: [] }]);

    const missingDepPkg = projectCargoWorkspaceGraph({
      packages: [pkg('id-a', 'a')],
      workspace_members: ['id-a'],
      resolve: {
        nodes: [{ id: 'id-a', deps: [{ name: 'ghost', pkg: 'id-ghost' }] }],
      },
    });
    expect(missingDepPkg.complete).toBe(false);
    expect(missingDepPkg.incompleteReasons).toEqual(['unresolved_package_ref']);
    expect(missingDepPkg.modules).toEqual([{ module: 'a', imports: [] }]);
  });

  it('combines multiple incomplete reasons in deterministic order', () => {
    const result = projectCargoWorkspaceGraph({
      packages: [pkg('id-a', 'a'), pkg('id-b', 'b')],
      workspace_members: ['id-a', 'id-b', 'id-unknown'],
      resolve: {
        nodes: [{ id: 'id-a', deps: [{ name: 'ghost', pkg: 'id-ghost' }] }],
      },
    });
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual(['missing_member_node', 'unresolved_package_ref']);
  });

  it('rejects duplicate workspace module labels, duplicate IDs, unsafe labels, sparse arrays, and malformed input without echoing data', () => {
    const invalidInputs: unknown[] = [
      null,
      'not-an-object',
      [],
      { packages: new Array(1), workspace_members: [] },
      { packages: [], workspace_members: new Array(1) },
      {
        packages: [pkg('id-1', 'dup'), pkg('id-2', 'dup')],
        workspace_members: ['id-1', 'id-2'],
        resolve: {
          nodes: [
            { id: 'id-1', deps: [] },
            { id: 'id-2', deps: [] },
          ],
        },
      },
      {
        packages: [pkg('id-1', 'a'), pkg('id-1', 'b')],
        workspace_members: ['id-1'],
        resolve: { nodes: [{ id: 'id-1', deps: [] }] },
      },
      {
        packages: [pkg('id-1', 'a')],
        workspace_members: ['id-1', 'id-1'],
        resolve: { nodes: [{ id: 'id-1', deps: [] }] },
      },
      {
        packages: [pkg('id-1', '../private-crate')],
        workspace_members: ['id-1'],
        resolve: { nodes: [{ id: 'id-1', deps: [] }] },
      },
      {
        packages: [pkg('id-1', 'a')],
        workspace_members: ['id-1'],
        resolve: {
          nodes: [
            { id: 'id-1', deps: [] },
            { id: 'id-1', deps: [] },
          ],
        },
      },
      {
        packages: [pkg('id-1', 'a')],
        workspace_members: ['id-1'],
        resolve: { nodes: [{ id: 'id-1' }] },
      },
    ];

    for (const input of invalidInputs) {
      expect(() => projectCargoWorkspaceGraph(input as CargoMetadataInput)).toThrow(
        'invalid cargo metadata input',
      );
    }
  });

  it('bounds packages and edges and rejects oversized inputs without echoing them', () => {
    const tooManyPackages = Array.from({ length: 1001 }, (_, index) =>
      pkg(`id-${index}`, `crate-${index}`),
    );
    expect(() =>
      projectCargoWorkspaceGraph({
        packages: tooManyPackages,
        workspace_members: [],
        resolve: { nodes: [] },
      }),
    ).toThrow('invalid cargo metadata input');

    expect(() =>
      projectCargoWorkspaceGraph({
        packages: [pkg('id-a', 'a')],
        workspace_members: ['id-a'],
        resolve: {
          nodes: [
            {
              id: 'id-a',
              deps: Array.from({ length: 10001 }, () => ({ name: 'a', pkg: 'id-a' })),
            },
          ],
        },
      }),
    ).toThrow('invalid cargo metadata input');
  });

  it('strips extra metadata fields and never copies private data into the result', () => {
    const result = projectCargoWorkspaceGraph({
      packages: [
        {
          id: 'id-a',
          name: 'alpha',
          manifest_path: '/secret/home/repo/Cargo.toml',
          description: 'private description',
        },
      ],
      workspace_members: ['id-a'],
      resolve: {
        nodes: [{ id: 'id-a', deps: [], features: ['private-feature'] }],
      },
    } as unknown as CargoMetadataInput);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('private description');
    expect(serialized).not.toContain('/secret/home');
    expect(serialized).not.toContain('private-feature');
    expect(result.evidenceCeiling).toBe('static_tool');
  });
});
