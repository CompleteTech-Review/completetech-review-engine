import { describe, expect, it } from 'vitest';
import {
  CARGO_WORKSPACE_VERSION_SPLIT_VERSION,
  detectCargoWorkspaceVersionSplits,
  type CargoVersionSplitInput,
  type CargoVersionSplitMetadataInput,
  type CargoVersionSplitObservation,
  type CargoVersionSplitSelection,
} from '../src/cargo-workspace-version-split.js';

const DEFAULT_SELECTION: CargoVersionSplitSelection = {
  target: 'x86_64-unknown-linux-gnu',
  features: ['std'],
  noDefaultFeatures: false,
  allFeatures: false,
};

function makeObs(
  metadata: CargoVersionSplitMetadataInput,
  overrides: Partial<Omit<CargoVersionSplitObservation, 'metadata'>> = {},
): CargoVersionSplitObservation {
  return {
    source: 'tool',
    trusted: true,
    selection: DEFAULT_SELECTION,
    metadata,
    ...overrides,
  };
}

function makeInput(
  base: CargoVersionSplitObservation,
  head: CargoVersionSplitObservation,
  changedMemberId = 'member-app',
  extra: Partial<Pick<CargoVersionSplitInput, 'expectedSelection'>> = {},
): CargoVersionSplitInput {
  return {
    changedMemberId,
    base,
    head,
    ...extra,
  };
}

describe('detectCargoWorkspaceVersionSplits', () => {
  it('detects a newly introduced second resolved version reachable from the changed member', () => {
    const base = makeObs({
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-mid-a', name: 'mid-a', version: '0.1.0', source: 'crates-io' },
        { id: 'pkg-foo-1', name: 'foo', version: '1.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          { id: 'member-app', deps: [{ pkg: 'pkg-mid-a', name: 'mid_a' }] },
          { id: 'pkg-mid-a', deps: [{ pkg: 'pkg-foo-1', name: 'foo' }] },
          { id: 'pkg-foo-1', deps: [] },
        ],
      },
    });
    const head = makeObs({
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-mid-a', name: 'mid-a', version: '0.1.0', source: 'crates-io' },
        { id: 'pkg-mid-b', name: 'mid-b', version: '0.2.0', source: 'crates-io' },
        { id: 'pkg-foo-1', name: 'foo', version: '1.0.0', source: 'crates-io' },
        { id: 'pkg-foo-2', name: 'foo', version: '2.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          {
            id: 'member-app',
            deps: [
              { pkg: 'pkg-mid-a', name: 'mid_a' },
              { pkg: 'pkg-mid-b', name: 'mid_b' },
            ],
          },
          { id: 'pkg-mid-a', deps: [{ pkg: 'pkg-foo-1', name: 'foo' }] },
          { id: 'pkg-mid-b', deps: [{ pkg: 'pkg-foo-2', name: 'foo' }] },
          { id: 'pkg-foo-1', deps: [] },
          { id: 'pkg-foo-2', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspaceVersionSplits(makeInput(base, head));

    expect(result.adapterVersion).toBe(CARGO_WORKSPACE_VERSION_SPLIT_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('compared');
    expect(result.complete).toBe(true);
    expect(result.truncated).toBe(false);
    expect(result.preExistingSplitCount).toBe(0);
    expect(result.sourceAttribution).toEqual({
      base: { source: 'tool', trusted: true },
      head: { source: 'tool', trusted: true },
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.splits).toEqual([
      {
        name: 'foo',
        source: 'crates-io',
        baseVersions: ['1.0.0'],
        headVersions: ['1.0.0', '2.0.0'],
        versions: [
          {
            version: '1.0.0',
            packageIds: ['pkg-foo-1'],
            shortestPathPackageIds: ['member-app', 'pkg-mid-a', 'pkg-foo-1'],
            shortestPath: [
              { fromPackageId: 'member-app', toPackageId: 'pkg-mid-a', edgeName: 'mid_a' },
              { fromPackageId: 'pkg-mid-a', toPackageId: 'pkg-foo-1', edgeName: 'foo' },
            ],
          },
          {
            version: '2.0.0',
            packageIds: ['pkg-foo-2'],
            shortestPathPackageIds: ['member-app', 'pkg-mid-b', 'pkg-foo-2'],
            shortestPath: [
              { fromPackageId: 'member-app', toPackageId: 'pkg-mid-b', edgeName: 'mid_b' },
              { fromPackageId: 'pkg-mid-b', toPackageId: 'pkg-foo-2', edgeName: 'foo' },
            ],
          },
        ],
      },
    ]);
  });

  it('groups renamed dependency edges by actual package name and retains distinct package IDs', () => {
    const base = makeObs({
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-foo-1a', name: 'foo', version: '1.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          { id: 'member-app', deps: [{ pkg: 'pkg-foo-1a', name: 'foo_legacy' }] },
          { id: 'pkg-foo-1a', deps: [] },
        ],
      },
    });
    const head = makeObs({
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-foo-1a', name: 'foo', version: '1.0.0', source: 'crates-io' },
        { id: 'pkg-foo-1b', name: 'foo', version: '1.0.0', source: 'crates-io' },
        { id: 'pkg-foo-2', name: 'foo', version: '2.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          {
            id: 'member-app',
            deps: [
              { pkg: 'pkg-foo-1b', name: 'foo_alt_one' },
              { pkg: 'pkg-foo-1a', name: 'foo_legacy' },
              { pkg: 'pkg-foo-2', name: 'foo_v2' },
            ],
          },
          { id: 'pkg-foo-1a', deps: [] },
          { id: 'pkg-foo-1b', deps: [] },
          { id: 'pkg-foo-2', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspaceVersionSplits(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.splits).toHaveLength(1);
    const split = result.splits[0]!;
    expect(split.name).toBe('foo');
    expect(split.source).toBe('crates-io');
    expect(split.versions[0]).toEqual({
      version: '1.0.0',
      packageIds: ['pkg-foo-1a', 'pkg-foo-1b'],
      shortestPathPackageIds: ['member-app', 'pkg-foo-1a'],
      shortestPath: [
        { fromPackageId: 'member-app', toPackageId: 'pkg-foo-1a', edgeName: 'foo_legacy' },
      ],
    });
    expect(split.versions[1]).toEqual({
      version: '2.0.0',
      packageIds: ['pkg-foo-2'],
      shortestPathPackageIds: ['member-app', 'pkg-foo-2'],
      shortestPath: [{ fromPackageId: 'member-app', toPackageId: 'pkg-foo-2', edgeName: 'foo_v2' }],
    });
  });

  it('does not separate versions of the same package name with different caller-supplied sources', () => {
    const metadata: CargoVersionSplitMetadataInput = {
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-foo-a', name: 'foo', version: '1.0.0', source: 'registry-a' },
        { id: 'pkg-foo-b', name: 'foo', version: '2.0.0', source: 'registry-b' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          {
            id: 'member-app',
            deps: [
              { pkg: 'pkg-foo-a', name: 'foo_a' },
              { pkg: 'pkg-foo-b', name: 'foo_b' },
            ],
          },
          { id: 'pkg-foo-a', deps: [] },
          { id: 'pkg-foo-b', deps: [] },
        ],
      },
    };

    const result = detectCargoWorkspaceVersionSplits(
      makeInput(
        makeObs({
          packages: [metadata.packages[0]!],
          workspace_members: ['member-app'],
          resolve: { nodes: [{ id: 'member-app', deps: [] }] },
        }),
        makeObs(metadata),
      ),
    );

    expect(result.status).toBe('compared');
    expect(result.complete).toBe(true);
    expect(result.splits).toEqual([]);
  });

  it('does not report a split for diamond paths to one resolved version', () => {
    const metadata: CargoVersionSplitMetadataInput = {
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-left', name: 'left', version: '0.1.0', source: 'crates-io' },
        { id: 'pkg-right', name: 'right', version: '0.1.0', source: 'crates-io' },
        { id: 'pkg-shared-1', name: 'shared', version: '1.2.3', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          {
            id: 'member-app',
            deps: [
              { pkg: 'pkg-left', name: 'left' },
              { pkg: 'pkg-right', name: 'right' },
            ],
          },
          { id: 'pkg-left', deps: [{ pkg: 'pkg-shared-1', name: 'shared' }] },
          { id: 'pkg-right', deps: [{ pkg: 'pkg-shared-1', name: 'shared' }] },
          { id: 'pkg-shared-1', deps: [] },
        ],
      },
    };

    const base = makeObs({
      packages: [metadata.packages[0]!],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [] }] },
    });

    const result = detectCargoWorkspaceVersionSplits(makeInput(base, makeObs(metadata)));

    expect(result.status).toBe('compared');
    expect(result.splits).toEqual([]);
  });

  it('ignores disjoint versions reachable only from a different workspace member', () => {
    const metadata: CargoVersionSplitMetadataInput = {
      packages: [
        { id: 'member-a', name: 'app-a', version: '0.1.0', source: null },
        { id: 'member-b', name: 'app-b', version: '0.1.0', source: null },
        { id: 'pkg-foo-1', name: 'foo', version: '1.0.0', source: 'crates-io' },
        { id: 'pkg-foo-2', name: 'foo', version: '2.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-a', 'member-b'],
      resolve: {
        nodes: [
          { id: 'member-a', deps: [{ pkg: 'pkg-foo-1', name: 'foo' }] },
          { id: 'member-b', deps: [{ pkg: 'pkg-foo-2', name: 'foo' }] },
          { id: 'pkg-foo-1', deps: [] },
          { id: 'pkg-foo-2', deps: [] },
        ],
      },
    };

    const base = makeObs({
      packages: [metadata.packages[0]!, metadata.packages[1]!, metadata.packages[2]!],
      workspace_members: ['member-a', 'member-b'],
      resolve: {
        nodes: [
          { id: 'member-a', deps: [{ pkg: 'pkg-foo-1', name: 'foo' }] },
          { id: 'member-b', deps: [] },
          { id: 'pkg-foo-1', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspaceVersionSplits(
      makeInput(base, makeObs(metadata), 'member-a'),
    );

    expect(result.status).toBe('compared');
    expect(result.splits).toEqual([]);
  });

  it('excludes pre-existing splits present in base', () => {
    const baseAndHead: CargoVersionSplitMetadataInput = {
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-foo-1', name: 'foo', version: '1.0.0', source: 'crates-io' },
        { id: 'pkg-foo-2', name: 'foo', version: '2.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          {
            id: 'member-app',
            deps: [
              { pkg: 'pkg-foo-1', name: 'foo_1' },
              { pkg: 'pkg-foo-2', name: 'foo_2' },
            ],
          },
          { id: 'pkg-foo-1', deps: [] },
          { id: 'pkg-foo-2', deps: [] },
        ],
      },
    };

    const result = detectCargoWorkspaceVersionSplits(
      makeInput(makeObs(baseAndHead), makeObs(baseAndHead)),
    );

    expect(result.status).toBe('compared');
    expect(result.splits).toEqual([]);
    expect(result.preExistingSplitCount).toBe(1);
  });

  it('handles cycles and chooses deterministic shortest paths regardless of input order', () => {
    const base = makeObs({
      packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [] }] },
    });

    const buildHead = (reverse: boolean): CargoVersionSplitObservation => {
      const packages = [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-a', name: 'a', version: '0.1.0', source: 'crates-io' },
        { id: 'pkg-b', name: 'b', version: '0.1.0', source: 'crates-io' },
        { id: 'pkg-z', name: 'z', version: '0.1.0', source: 'crates-io' },
        { id: 'pkg-foo-1', name: 'foo', version: '1.0.0', source: 'crates-io' },
        { id: 'pkg-foo-2', name: 'foo', version: '2.0.0', source: 'crates-io' },
      ];
      const nodes = [
        {
          id: 'member-app',
          deps: reverse
            ? [
                { pkg: 'pkg-z', name: 'z' },
                { pkg: 'pkg-a', name: 'a' },
              ]
            : [
                { pkg: 'pkg-a', name: 'a' },
                { pkg: 'pkg-z', name: 'z' },
              ],
        },
        {
          id: 'pkg-a',
          deps: [
            { pkg: 'pkg-b', name: 'b' },
            { pkg: 'pkg-foo-1', name: 'foo_short' },
          ],
        },
        {
          id: 'pkg-b',
          deps: [
            { pkg: 'pkg-a', name: 'cycle_back' },
            { pkg: 'pkg-foo-2', name: 'foo_long' },
          ],
        },
        { id: 'pkg-z', deps: [{ pkg: 'pkg-foo-2', name: 'foo_via_z' }] },
        { id: 'pkg-foo-1', deps: [{ pkg: 'pkg-a', name: 'back_to_a' }] },
        { id: 'pkg-foo-2', deps: [] },
      ];

      return makeObs({
        packages: reverse ? [...packages].reverse() : packages,
        workspace_members: ['member-app'],
        resolve: { nodes: reverse ? [...nodes].reverse() : nodes },
      });
    };

    const forward = detectCargoWorkspaceVersionSplits(makeInput(base, buildHead(false)));
    const reversed = detectCargoWorkspaceVersionSplits(makeInput(base, buildHead(true)));

    expect(forward).toEqual(reversed);
    expect(forward.status).toBe('compared');
    expect(forward.splits[0]?.versions[0]?.shortestPathPackageIds).toEqual([
      'member-app',
      'pkg-a',
      'pkg-foo-1',
    ]);
    // Shortest path to pkg-foo-2 is via pkg-z (2 hops), not via pkg-a -> pkg-b (3 hops)
    expect(forward.splits[0]?.versions[1]?.shortestPathPackageIds).toEqual([
      'member-app',
      'pkg-z',
      'pkg-foo-2',
    ]);
  });

  it('rejects selection mismatches and non-like-for-like scopes as inconclusive', () => {
    const metadata: CargoVersionSplitMetadataInput = {
      packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [] }] },
    };

    const result = detectCargoWorkspaceVersionSplits(
      makeInput(
        makeObs(metadata, {
          selection: {
            target: 'x86_64-unknown-linux-gnu',
            features: ['std'],
            noDefaultFeatures: false,
            allFeatures: false,
          },
        }),
        makeObs(metadata, {
          selection: {
            target: 'aarch64-apple-darwin',
            features: ['std', 'tls'],
            noDefaultFeatures: true,
            allFeatures: true,
          },
        }),
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.splits).toEqual([]);
    expect(result.diagnostics.map((d) => `${d.code}:${d.field}`)).toEqual([
      'selection_mismatch:allFeatures',
      'selection_mismatch:features',
      'selection_mismatch:noDefaultFeatures',
      'selection_mismatch:target',
    ]);
  });

  it('checks expected pinned selection scope and preserves source attribution', () => {
    const metadata: CargoVersionSplitMetadataInput = {
      packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [] }] },
    };

    const result = detectCargoWorkspaceVersionSplits(
      makeInput(
        makeObs(metadata, { source: 'synthetic', trusted: false }),
        makeObs(metadata, { source: 'tool', trusted: true }),
        'member-app',
        {
          expectedSelection: {
            target: 'wasm32-unknown-unknown',
            features: ['std'],
            noDefaultFeatures: false,
            allFeatures: false,
          },
        },
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.sourceAttribution).toEqual({
      base: { source: 'synthetic', trusted: false },
      head: { source: 'tool', trusted: true },
    });
    expect(result.diagnostics).toEqual([
      { code: 'non_tool_observation', side: 'base' },
      { code: 'selection_mismatch', side: 'base', field: 'target' },
      { code: 'selection_mismatch', side: 'head', field: 'target' },
      { code: 'untrusted_observation', side: 'base' },
    ]);
  });

  it('reports incomplete resolution for absent resolve, missing member node, and unresolved package refs', () => {
    const absentResolve = makeObs({
      packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: null,
    });
    const missingMemberNode = makeObs({
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-orphan', name: 'orphan', version: '1.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'pkg-orphan', deps: [] }] },
    });
    const unresolvedRef = makeObs({
      packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [{ pkg: 'pkg-missing', name: 'missing' }] }] },
    });

    const r1 = detectCargoWorkspaceVersionSplits(makeInput(absentResolve, missingMemberNode));
    expect(r1.complete).toBe(false);
    expect(r1.status).toBe('inconclusive');
    expect(r1.evidenceLevel).toBeNull();
    expect(r1.diagnostics).toEqual([
      { code: 'missing_member_node', side: 'head' },
      { code: 'resolve_absent', side: 'base' },
    ]);

    const r2 = detectCargoWorkspaceVersionSplits(makeInput(unresolvedRef, unresolvedRef));
    expect(r2.complete).toBe(false);
    expect(r2.status).toBe('inconclusive');
    expect(r2.diagnostics).toEqual([
      { code: 'unresolved_package_ref', side: 'base' },
      { code: 'unresolved_package_ref', side: 'head' },
    ]);
  });

  it('reports incomplete resolution when a reachable dependency is missing version or source', () => {
    const valid = makeObs({
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-foo', name: 'foo', version: '1.0.0', source: 'crates-io' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          { id: 'member-app', deps: [{ pkg: 'pkg-foo', name: 'foo' }] },
          { id: 'pkg-foo', deps: [] },
        ],
      },
    });
    const missingVersionAndSource = makeObs({
      packages: [
        { id: 'member-app', name: 'app', version: '0.1.0', source: null },
        { id: 'pkg-foo', name: 'foo' },
      ],
      workspace_members: ['member-app'],
      resolve: {
        nodes: [
          { id: 'member-app', deps: [{ pkg: 'pkg-foo', name: 'foo' }] },
          { id: 'pkg-foo', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspaceVersionSplits(makeInput(valid, missingVersionAndSource));
    expect(result.complete).toBe(false);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'missing_package_source', side: 'head', packageId: 'pkg-foo' },
      { code: 'missing_package_version', side: 'head', packageId: 'pkg-foo' },
    ]);
  });

  it('reports unknown changed member and member identity change', () => {
    const base = makeObs({
      packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [] }] },
    });
    const renamedMember = makeObs({
      packages: [{ id: 'member-app', name: 'app-renamed', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [] }] },
    });

    const missingResult = detectCargoWorkspaceVersionSplits(makeInput(base, base, 'member-other'));
    expect(missingResult.complete).toBe(false);
    expect(missingResult.diagnostics).toEqual([
      { code: 'unknown_changed_member', side: 'base', packageId: 'member-other' },
      { code: 'unknown_changed_member', side: 'head', packageId: 'member-other' },
    ]);

    const identityResult = detectCargoWorkspaceVersionSplits(makeInput(base, renamedMember));
    expect(identityResult.complete).toBe(false);
    expect(identityResult.diagnostics).toEqual([
      { code: 'member_identity_changed', packageId: 'member-app' },
    ]);
  });

  it('throws a fixed error for malformed and oversized inputs without echoing input data', () => {
    const validMeta: CargoVersionSplitMetadataInput = {
      packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
      workspace_members: ['member-app'],
      resolve: { nodes: [{ id: 'member-app', deps: [] }] },
    };

    const sparseDeps = new Array(1);
    const badCases: readonly unknown[] = [
      null,
      'not-an-object',
      { changedMemberId: '', base: makeObs(validMeta), head: makeObs(validMeta) },
      makeInput(makeObs(validMeta, { source: 'invalid' as 'tool' }), makeObs(validMeta)),
      makeInput(makeObs(validMeta, { trusted: 'yes' as unknown as boolean }), makeObs(validMeta)),
      makeInput(
        makeObs(validMeta, {
          selection: {
            target: '',
            features: [],
            noDefaultFeatures: false,
          },
        }),
        makeObs(validMeta),
      ),
      makeInput(
        makeObs({
          packages: [{ id: 'member-app', name: 'app', version: '', source: null }],
          workspace_members: ['member-app'],
          resolve: { nodes: [{ id: 'member-app', deps: [] }] },
        }),
        makeObs(validMeta),
      ),
      makeInput(
        makeObs({
          packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: '' }],
          workspace_members: ['member-app'],
          resolve: { nodes: [{ id: 'member-app', deps: [] }] },
        }),
        makeObs(validMeta),
      ),
      makeInput(
        makeObs({
          packages: [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }],
          workspace_members: ['member-app'],
          resolve: { nodes: [{ id: 'member-app', deps: sparseDeps as never }] },
        }),
        makeObs(validMeta),
      ),
      makeInput(
        makeObs({
          packages: Array.from({ length: 1001 }, (_, i) => ({
            id: `pkg-${i}`,
            name: `pkg-${i}`,
            version: '1.0.0',
            source: 'crates-io',
          })),
          workspace_members: ['pkg-0'],
          resolve: { nodes: [] },
        }),
        makeObs(validMeta),
      ),
    ];

    for (const bad of badCases) {
      expect(() => detectCargoWorkspaceVersionSplits(bad as CargoVersionSplitInput)).toThrow(
        'invalid cargo workspace version split input',
      );
    }
  });

  it('bounds output splits when many newly introduced splits exist', () => {
    const splitCount = 210;
    const basePackages: Array<{
      id: string;
      name: string;
      version: string;
      source: string | null;
    }> = [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }];
    const headPackages: Array<{
      id: string;
      name: string;
      version: string;
      source: string | null;
    }> = [{ id: 'member-app', name: 'app', version: '0.1.0', source: null }];
    const baseNodes: Array<{ id: string; deps: Array<{ pkg: string; name: string }> }> = [
      { id: 'member-app', deps: [] },
    ];
    const headNodes: Array<{ id: string; deps: Array<{ pkg: string; name: string }> }> = [
      { id: 'member-app', deps: [] },
    ];

    for (let i = 0; i < splitCount; i++) {
      const name = `dep-${String(i).padStart(3, '0')}`;
      const id1 = `${name}-v1`;
      const id2 = `${name}-v2`;
      basePackages.push({ id: id1, name, version: '1.0.0', source: 'crates-io' });
      baseNodes[0]!.deps.push({ pkg: id1, name });
      baseNodes.push({ id: id1, deps: [] });

      headPackages.push({ id: id1, name, version: '1.0.0', source: 'crates-io' });
      headPackages.push({ id: id2, name, version: '2.0.0', source: 'crates-io' });
      headNodes[0]!.deps.push({ pkg: id1, name: `${name}_1` });
      headNodes[0]!.deps.push({ pkg: id2, name: `${name}_2` });
      headNodes.push({ id: id1, deps: [] });
      headNodes.push({ id: id2, deps: [] });
    }

    const result = detectCargoWorkspaceVersionSplits(
      makeInput(
        makeObs({
          packages: basePackages,
          workspace_members: ['member-app'],
          resolve: { nodes: baseNodes },
        }),
        makeObs({
          packages: headPackages,
          workspace_members: ['member-app'],
          resolve: { nodes: headNodes },
        }),
      ),
    );

    expect(result.status).toBe('compared');
    expect(result.truncated).toBe(true);
    expect(result.splits).toHaveLength(200);
    expect(result.splits[0]?.name).toBe('dep-000');
    expect(result.splits[199]?.name).toBe('dep-199');
  });
});
