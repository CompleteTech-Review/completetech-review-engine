import { describe, expect, it } from 'vitest';
import {
  CARGO_WORKSPACE_PATH_RETARGET_VERSION,
  detectCargoWorkspacePathRetargets,
  type CargoPathRetargetMetadata,
  type CargoWorkspaceMemberCorrespondence,
  type CargoWorkspacePathRetargetInput,
} from '../src/cargo-workspace-path-retarget.js';

function makeMetadata(
  overrides: Partial<CargoPathRetargetMetadata> = {},
): CargoPathRetargetMetadata {
  return {
    workspace_root: '/repo',
    packages: [
      {
        id: 'app#0.1.0',
        name: 'app',
        version: '0.1.0',
        manifest_path: '/repo/crates/app/Cargo.toml',
      },
      {
        id: 'core-a#0.1.0',
        name: 'core',
        version: '0.1.0',
        manifest_path: '/repo/crates/core-a/Cargo.toml',
      },
      {
        id: 'core-b#0.1.0',
        name: 'core',
        version: '0.1.0',
        manifest_path: '/repo/crates/core-b/Cargo.toml',
      },
    ],
    workspace_members: ['app#0.1.0', 'core-a#0.1.0', 'core-b#0.1.0'],
    resolve: {
      nodes: [
        {
          id: 'app#0.1.0',
          deps: [
            {
              pkg: 'core-a#0.1.0',
              name: 'core',
              dep_kinds: [{ kind: 'normal', target: null }],
            },
          ],
        },
        { id: 'core-a#0.1.0', deps: [] },
        { id: 'core-b#0.1.0', deps: [] },
      ],
    },
    ...overrides,
  };
}

function makeCorrespondence(
  overrides: readonly CargoWorkspaceMemberCorrespondence[] = [],
): readonly CargoWorkspaceMemberCorrespondence[] {
  if (overrides.length > 0) return overrides;
  return [
    { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
    { memberId: 'member:core-a', basePackageId: 'core-a#0.1.0', headPackageId: 'core-a#0.1.0' },
    { memberId: 'member:core-b', basePackageId: 'core-b#0.1.0', headPackageId: 'core-b#0.1.0' },
  ];
}

function makeInput(
  overrides: Partial<CargoWorkspacePathRetargetInput> = {},
): CargoWorkspacePathRetargetInput {
  return {
    base: makeMetadata(),
    head: makeMetadata(),
    memberCorrespondence: makeCorrespondence(),
    ...overrides,
  };
}

describe('detectCargoWorkspacePathRetargets', () => {
  it('detects a retargeted local member even when package name and version stay the same', () => {
    const head = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-b#0.1.0',
                name: 'core',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
          { id: 'core-b#0.1.0', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspacePathRetargets(makeInput({ head }));

    expect(result.adapterVersion).toBe(CARGO_WORKSPACE_PATH_RETARGET_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('compared');
    expect(result.complete).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.movedMemberEdges).toEqual([]);
    expect(result.affectedManifests).toEqual([
      'crates/app/Cargo.toml',
      'crates/core-a/Cargo.toml',
      'crates/core-b/Cargo.toml',
    ]);
    expect(result.retargetedEdges).toEqual([
      {
        classification: 'retargeted_member',
        fromMemberId: 'member:app',
        baseConsumerManifestPath: 'crates/app/Cargo.toml',
        headConsumerManifestPath: 'crates/app/Cargo.toml',
        alias: 'core',
        kind: 'normal',
        target: null,
        oldTargetMemberId: 'member:core-a',
        newTargetMemberId: 'member:core-b',
        oldTargetPackageId: 'core-a#0.1.0',
        newTargetPackageId: 'core-b#0.1.0',
        oldTargetManifestPath: 'crates/core-a/Cargo.toml',
        newTargetManifestPath: 'crates/core-b/Cargo.toml',
        oldTargetPackageName: 'core',
        newTargetPackageName: 'core',
        oldTargetVersion: '0.1.0',
        newTargetVersion: '0.1.0',
        samePackageName: true,
        samePackageVersion: true,
        affectedManifests: [
          'crates/app/Cargo.toml',
          'crates/core-a/Cargo.toml',
          'crates/core-b/Cargo.toml',
        ],
      },
    ]);
    expect(result.summary).toEqual({
      retargetedCount: 1,
      matchedDirectoryMoveCount: 0,
      samePathMemberSwitchCount: 0,
      unchangedWorkspaceCount: 0,
      externalCount: 0,
      unmatchedBaseCount: 0,
      unmatchedHeadCount: 0,
      ambiguousCount: 0,
    });
  });

  it('distinguishes a matched directory move from a switch to a different member', () => {
    const head = makeMetadata({
      packages: [
        {
          id: 'app#0.1.0',
          name: 'app',
          version: '0.1.0',
          manifest_path: '/repo/crates/app/Cargo.toml',
        },
        {
          id: 'core-a#0.1.0',
          name: 'core',
          version: '0.1.0',
          manifest_path: '/repo/packages/core-a/Cargo.toml',
        },
        {
          id: 'core-b#0.1.0',
          name: 'core',
          version: '0.1.0',
          manifest_path: '/repo/crates/core-b/Cargo.toml',
        },
      ],
    });

    const result = detectCargoWorkspacePathRetargets(makeInput({ head }));

    expect(result.status).toBe('compared');
    expect(result.retargetedEdges).toEqual([]);
    expect(result.affectedManifests).toEqual([]);
    expect(result.movedMemberEdges).toEqual([
      {
        classification: 'matched_directory_move',
        fromMemberId: 'member:app',
        baseConsumerManifestPath: 'crates/app/Cargo.toml',
        headConsumerManifestPath: 'crates/app/Cargo.toml',
        alias: 'core',
        kind: 'normal',
        target: null,
        oldTargetMemberId: 'member:core-a',
        newTargetMemberId: 'member:core-a',
        oldTargetPackageId: 'core-a#0.1.0',
        newTargetPackageId: 'core-a#0.1.0',
        oldTargetManifestPath: 'crates/core-a/Cargo.toml',
        newTargetManifestPath: 'packages/core-a/Cargo.toml',
        oldTargetPackageName: 'core',
        newTargetPackageName: 'core',
        oldTargetVersion: '0.1.0',
        newTargetVersion: '0.1.0',
        samePackageName: true,
        samePackageVersion: true,
        affectedManifests: [
          'crates/app/Cargo.toml',
          'crates/core-a/Cargo.toml',
          'packages/core-a/Cargo.toml',
        ],
      },
    ]);
    expect(result.summary.retargetedCount).toBe(0);
    expect(result.summary.matchedDirectoryMoveCount).toBe(1);
  });

  it('tracks unchanged checkout-independent paths and hyphen/underscore aliases', () => {
    const base = makeMetadata({
      workspace_root: '/checkout-base',
      packages: [
        {
          id: 'app#0.1.0',
          name: 'app',
          version: '0.1.0',
          manifest_path: '/checkout-base/crates/app/Cargo.toml',
        },
        {
          id: 'core-a#0.1.0',
          name: 'my-core',
          version: '0.1.0',
          manifest_path: '/checkout-base/crates/core-a/Cargo.toml',
        },
      ],
      workspace_members: ['app#0.1.0', 'core-a#0.1.0'],
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-a#0.1.0',
                name: 'my-core',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
        ],
      },
    });
    const head = makeMetadata({
      workspace_root: '/checkout-head',
      packages: [
        {
          id: 'app#0.1.0',
          name: 'app',
          version: '0.1.0',
          manifest_path: '/checkout-head/crates/app/Cargo.toml',
        },
        {
          id: 'core-a#0.1.0',
          name: 'my-core',
          version: '0.1.0',
          manifest_path: '/checkout-head/crates/core-a/Cargo.toml',
        },
      ],
      workspace_members: ['app#0.1.0', 'core-a#0.1.0'],
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-a#0.1.0',
                name: 'my_core',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspacePathRetargets({
      base,
      head,
      memberCorrespondence: [
        { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
        { memberId: 'member:core-a', basePackageId: 'core-a#0.1.0', headPackageId: 'core-a#0.1.0' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.retargetedEdges).toEqual([]);
    expect(result.movedMemberEdges).toEqual([]);
    expect(result.summary.unchangedWorkspaceCount).toBe(1);
  });

  it('detects retargets for inherited workspace declarations across renamed consumers', () => {
    const base = makeMetadata({
      packages: [
        {
          id: 'app-old#0.1.0',
          name: 'app-old',
          version: '0.1.0',
          manifest_path: '/repo/crates/app-old/Cargo.toml',
        },
        {
          id: 'shared-1#0.2.0',
          name: 'shared',
          version: '0.2.0',
          manifest_path: '/repo/crates/shared-1/Cargo.toml',
        },
        {
          id: 'shared-2#0.2.0',
          name: 'shared',
          version: '0.2.0',
          manifest_path: '/repo/crates/shared-2/Cargo.toml',
        },
      ],
      workspace_members: ['app-old#0.1.0', 'shared-1#0.2.0', 'shared-2#0.2.0'],
      resolve: {
        nodes: [
          {
            id: 'app-old#0.1.0',
            deps: [
              {
                pkg: 'shared-1#0.2.0',
                name: 'shared',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'shared-1#0.2.0', deps: [] },
          { id: 'shared-2#0.2.0', deps: [] },
        ],
      },
    });
    const head = makeMetadata({
      packages: [
        {
          id: 'app-new#0.1.0',
          name: 'app-new',
          version: '0.1.0',
          manifest_path: '/repo/crates/app-new/Cargo.toml',
        },
        {
          id: 'shared-1#0.2.0',
          name: 'shared',
          version: '0.2.0',
          manifest_path: '/repo/crates/shared-1/Cargo.toml',
        },
        {
          id: 'shared-2#0.2.0',
          name: 'shared',
          version: '0.2.0',
          manifest_path: '/repo/crates/shared-2/Cargo.toml',
        },
      ],
      workspace_members: ['app-new#0.1.0', 'shared-1#0.2.0', 'shared-2#0.2.0'],
      resolve: {
        nodes: [
          {
            id: 'app-new#0.1.0',
            deps: [
              {
                pkg: 'shared-2#0.2.0',
                name: 'shared',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'shared-1#0.2.0', deps: [] },
          { id: 'shared-2#0.2.0', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspacePathRetargets({
      base,
      head,
      memberCorrespondence: [
        { memberId: 'member:app', basePackageId: 'app-old#0.1.0', headPackageId: 'app-new#0.1.0' },
        {
          memberId: 'member:shared-1',
          basePackageId: 'shared-1#0.2.0',
          headPackageId: 'shared-1#0.2.0',
        },
        {
          memberId: 'member:shared-2',
          basePackageId: 'shared-2#0.2.0',
          headPackageId: 'shared-2#0.2.0',
        },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.retargetedEdges).toHaveLength(1);
    expect(result.retargetedEdges[0]).toMatchObject({
      classification: 'retargeted_member',
      fromMemberId: 'member:app',
      baseConsumerManifestPath: 'crates/app-old/Cargo.toml',
      headConsumerManifestPath: 'crates/app-new/Cargo.toml',
      alias: 'shared',
      oldTargetManifestPath: 'crates/shared-1/Cargo.toml',
      newTargetManifestPath: 'crates/shared-2/Cargo.toml',
      samePackageName: true,
      samePackageVersion: true,
    });
    expect(result.affectedManifests).toEqual([
      'crates/app-new/Cargo.toml',
      'crates/app-old/Cargo.toml',
      'crates/shared-1/Cargo.toml',
      'crates/shared-2/Cargo.toml',
    ]);
  });

  it('compares target-specific edges and dependency kinds independently', () => {
    const base = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-a#0.1.0',
                name: 'core',
                dep_kinds: [
                  { kind: 'normal', target: 'cfg(unix)' },
                  { kind: 'dev', target: 'cfg(windows)' },
                ],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
          { id: 'core-b#0.1.0', deps: [] },
        ],
      },
    });
    const head = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-a#0.1.0',
                name: 'core',
                dep_kinds: [{ kind: 'normal', target: 'cfg(unix)' }],
              },
              {
                pkg: 'core-b#0.1.0',
                name: 'core',
                dep_kinds: [{ kind: 'dev', target: 'cfg(windows)' }],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
          { id: 'core-b#0.1.0', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspacePathRetargets(makeInput({ base, head }));

    expect(result.status).toBe('compared');
    expect(result.retargetedEdges).toHaveLength(1);
    expect(result.retargetedEdges[0]).toMatchObject({
      alias: 'core',
      kind: 'dev',
      target: 'cfg(windows)',
      oldTargetMemberId: 'member:core-a',
      newTargetMemberId: 'member:core-b',
    });
    expect(result.summary.unchangedWorkspaceCount).toBe(1);
    expect(result.summary.retargetedCount).toBe(1);
  });

  it('counts same-path member switches separately from changed-path retargets', () => {
    const head = makeMetadata({
      packages: [
        {
          id: 'app#0.1.0',
          name: 'app',
          version: '0.1.0',
          manifest_path: '/repo/crates/app/Cargo.toml',
        },
        {
          id: 'core-replacement#0.1.0',
          name: 'core',
          version: '0.1.0',
          manifest_path: '/repo/crates/core-a/Cargo.toml',
        },
      ],
      workspace_members: ['app#0.1.0', 'core-replacement#0.1.0'],
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-replacement#0.1.0',
                name: 'core',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'core-replacement#0.1.0', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspacePathRetargets({
      base: makeMetadata(),
      head,
      memberCorrespondence: [
        { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
        { memberId: 'member:core-a', basePackageId: 'core-a#0.1.0' },
        { memberId: 'member:core-b', basePackageId: 'core-b#0.1.0' },
        { memberId: 'member:core-replacement', headPackageId: 'core-replacement#0.1.0' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.retargetedEdges).toEqual([]);
    expect(result.movedMemberEdges).toEqual([]);
    expect(result.summary.samePathMemberSwitchCount).toBe(1);
  });

  it('reports ambiguous edge targets without hiding uniquely resolved retargets', () => {
    const base = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-a#0.1.0',
                name: 'core',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'core-a#0.1.0',
                name: 'ambig',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'core-b#0.1.0',
                name: 'ambig',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
          { id: 'core-b#0.1.0', deps: [] },
        ],
      },
    });
    const head = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-b#0.1.0',
                name: 'core',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'core-b#0.1.0',
                name: 'ambig',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
          { id: 'core-b#0.1.0', deps: [] },
        ],
      },
    });

    const result = detectCargoWorkspacePathRetargets(makeInput({ base, head }));

    expect(result.status).toBe('compared');
    expect(result.retargetedEdges).toHaveLength(1);
    expect(result.retargetedEdges[0]?.alias).toBe('core');
    expect(result.ambiguousEdges).toEqual([
      {
        fromMemberId: 'member:app',
        alias: 'ambig',
        kind: 'normal',
        target: null,
        baseTargets: [
          'workspace:member:core-a:crates/core-a/Cargo.toml',
          'workspace:member:core-b:crates/core-b/Cargo.toml',
        ],
        headTargets: ['workspace:member:core-b:crates/core-b/Cargo.toml'],
      },
    ]);
    expect(result.diagnostics).toContainEqual({
      code: 'ambiguous_edge_target',
      side: 'base',
      memberId: 'member:app',
      alias: 'ambig',
    });
    expect(result.summary.ambiguousCount).toBe(1);
  });

  it('returns inconclusive when member correspondence is ambiguous or incomplete', () => {
    const ambiguous = detectCargoWorkspacePathRetargets(
      makeInput({
        memberCorrespondence: [
          { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
          {
            memberId: 'member:core-a',
            basePackageId: 'core-a#0.1.0',
            headPackageId: 'core-a#0.1.0',
          },
          {
            memberId: 'member:core-dup',
            basePackageId: 'core-a#0.1.0',
            headPackageId: 'core-b#0.1.0',
          },
          {
            memberId: 'member:core-b',
            basePackageId: 'core-b#0.1.0',
            headPackageId: 'core-b#0.1.0',
          },
        ],
      }),
    );

    expect(ambiguous.status).toBe('inconclusive');
    expect(ambiguous.complete).toBe(false);
    expect(ambiguous.evidenceLevel).toBeNull();
    expect(ambiguous.retargetedEdges).toEqual([]);
    expect(ambiguous.movedMemberEdges).toEqual([]);
    expect(ambiguous.diagnostics.some((d) => d.code === 'ambiguous_member_correspondence')).toBe(
      true,
    );

    const unmapped = detectCargoWorkspacePathRetargets(
      makeInput({
        memberCorrespondence: [
          { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
          {
            memberId: 'member:core-a',
            basePackageId: 'core-a#0.1.0',
            headPackageId: 'core-a#0.1.0',
          },
        ],
      }),
    );

    expect(unmapped.status).toBe('inconclusive');
    expect(unmapped.diagnostics).toContainEqual({
      code: 'unmapped_member',
      side: 'base',
      packageId: 'core-b#0.1.0',
    });
  });

  it('returns inconclusive on incomplete graph data', () => {
    const missingResolve = detectCargoWorkspacePathRetargets(
      makeInput({ head: makeMetadata({ resolve: null }) }),
    );
    expect(missingResolve.status).toBe('inconclusive');
    expect(missingResolve.diagnostics).toContainEqual({ code: 'resolve_absent', side: 'head' });

    const missingNode = detectCargoWorkspacePathRetargets(
      makeInput({
        head: makeMetadata({
          resolve: {
            nodes: [{ id: 'app#0.1.0', deps: [] }],
          },
        }),
      }),
    );
    expect(missingNode.status).toBe('inconclusive');
    expect(missingNode.diagnostics).toContainEqual({
      code: 'missing_member_node',
      side: 'head',
      packageId: 'core-a#0.1.0',
    });

    const missingManifest = detectCargoWorkspacePathRetargets(
      makeInput({
        head: makeMetadata({
          packages: [
            {
              id: 'app#0.1.0',
              name: 'app',
              version: '0.1.0',
              manifest_path: '/repo/crates/app/Cargo.toml',
            },
            { id: 'core-a#0.1.0', name: 'core', version: '0.1.0' },
            {
              id: 'core-b#0.1.0',
              name: 'core',
              version: '0.1.0',
              manifest_path: '/repo/crates/core-b/Cargo.toml',
            },
          ],
        }),
      }),
    );
    expect(missingManifest.status).toBe('inconclusive');
    expect(missingManifest.diagnostics).toContainEqual({
      code: 'missing_manifest_path',
      side: 'head',
      packageId: 'core-a#0.1.0',
    });

    const legacyDeps = detectCargoWorkspacePathRetargets(
      makeInput({
        base: makeMetadata({
          resolve: {
            nodes: [
              { id: 'app#0.1.0', dependencies: ['core-a#0.1.0'] },
              { id: 'core-a#0.1.0', deps: [] },
              { id: 'core-b#0.1.0', deps: [] },
            ],
          },
        }),
      }),
    );
    expect(legacyDeps.status).toBe('inconclusive');
    expect(legacyDeps.diagnostics).toContainEqual({
      code: 'missing_dep_kinds',
      side: 'base',
      packageId: 'app#0.1.0',
    });

    const missingAlias = detectCargoWorkspacePathRetargets(
      makeInput({
        base: makeMetadata({
          resolve: {
            nodes: [
              {
                id: 'app#0.1.0',
                deps: [
                  {
                    pkg: 'core-a#0.1.0',
                    dep_kinds: [{ kind: 'normal', target: null }],
                  },
                ],
              },
              { id: 'core-a#0.1.0', deps: [] },
              { id: 'core-b#0.1.0', deps: [] },
            ],
          },
        }),
      }),
    );
    expect(missingAlias.status).toBe('inconclusive');
    expect(missingAlias.diagnostics).toContainEqual({
      code: 'missing_dep_alias',
      side: 'base',
      packageId: 'app#0.1.0',
    });

    const unresolvedRef = detectCargoWorkspacePathRetargets(
      makeInput({
        head: makeMetadata({
          resolve: {
            nodes: [
              {
                id: 'app#0.1.0',
                deps: [
                  {
                    pkg: 'ghost#0.1.0',
                    name: 'ghost',
                    dep_kinds: [{ kind: 'normal', target: null }],
                  },
                ],
              },
              { id: 'core-a#0.1.0', deps: [] },
              { id: 'core-b#0.1.0', deps: [] },
            ],
          },
        }),
      }),
    );
    expect(unresolvedRef.status).toBe('inconclusive');
    expect(unresolvedRef.diagnostics).toContainEqual({
      code: 'unresolved_package_ref',
      side: 'head',
      packageId: 'ghost#0.1.0',
    });
  });

  it('produces identical results regardless of input ordering', () => {
    const base = makeMetadata();
    const head = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'core-b#0.1.0',
                name: 'core',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'core-a#0.1.0', deps: [] },
          { id: 'core-b#0.1.0', deps: [] },
        ],
      },
    });
    const correspondence = makeCorrespondence();

    const forward = detectCargoWorkspacePathRetargets({
      base,
      head,
      memberCorrespondence: correspondence,
    });
    const reversed = detectCargoWorkspacePathRetargets({
      base: {
        ...base,
        packages: [...base.packages].reverse(),
        workspace_members: [...base.workspace_members].reverse(),
        resolve: { nodes: [...(base.resolve?.nodes ?? [])].reverse() },
      },
      head: {
        ...head,
        packages: [...head.packages].reverse(),
        workspace_members: [...head.workspace_members].reverse(),
        resolve: { nodes: [...(head.resolve?.nodes ?? [])].reverse() },
      },
      memberCorrespondence: [...correspondence].reverse(),
    });

    expect(reversed).toEqual(forward);
  });

  it('throws a fixed error for malformed inputs without echoing data', () => {
    expect(() =>
      detectCargoWorkspacePathRetargets(null as unknown as CargoWorkspacePathRetargetInput),
    ).toThrow('invalid cargo workspace path retarget input');

    const sparse: CargoWorkspaceMemberCorrespondence[] = [];
    sparse[1] = { memberId: 'member:app', basePackageId: 'app#0.1.0' };
    expect(() =>
      detectCargoWorkspacePathRetargets(makeInput({ memberCorrespondence: sparse })),
    ).toThrow('invalid cargo workspace path retarget input');

    expect(() =>
      detectCargoWorkspacePathRetargets(
        makeInput({
          base: makeMetadata({
            packages: [
              {
                id: 'secret\0id',
                name: 'app',
                manifest_path: '/repo/crates/app/Cargo.toml',
              },
            ],
          }),
        }),
      ),
    ).toThrow('invalid cargo workspace path retarget input');
  });
});
