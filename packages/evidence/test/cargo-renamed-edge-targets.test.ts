import { describe, expect, it } from 'vitest';
import {
  CARGO_RENAMED_EDGE_TARGETS_VERSION,
  compareCargoRenamedEdgeTargets,
  type CargoRenamedEdgeComparisonInput,
  type CargoRenamedEdgeMetadata,
  type CargoStableMemberIdentity,
} from '../src/cargo-renamed-edge-targets.js';

function makeMetadata(overrides: Partial<CargoRenamedEdgeMetadata> = {}): CargoRenamedEdgeMetadata {
  return {
    packages: [
      { id: 'app#0.1.0', name: 'app', version: '0.1.0' },
      { id: 'svc-a#0.1.0', name: 'svc-a', version: '0.1.0' },
      { id: 'svc-b#0.1.0', name: 'svc-b', version: '0.1.0' },
    ],
    workspace_members: ['app#0.1.0', 'svc-a#0.1.0', 'svc-b#0.1.0'],
    resolve: {
      nodes: [
        {
          id: 'app#0.1.0',
          deps: [
            {
              pkg: 'svc-a#0.1.0',
              name: 'backend',
              dep_kinds: [{ kind: 'normal', target: null }],
            },
          ],
        },
        { id: 'svc-a#0.1.0', deps: [] },
        { id: 'svc-b#0.1.0', deps: [] },
      ],
    },
    ...overrides,
  };
}

function makeIdentities(
  overrides: readonly CargoStableMemberIdentity[] = [],
): readonly CargoStableMemberIdentity[] {
  if (overrides.length > 0) return overrides;
  return [
    { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
    { memberId: 'member:svc-a', basePackageId: 'svc-a#0.1.0', headPackageId: 'svc-a#0.1.0' },
    { memberId: 'member:svc-b', basePackageId: 'svc-b#0.1.0', headPackageId: 'svc-b#0.1.0' },
  ];
}

function makeInput(
  overrides: Partial<CargoRenamedEdgeComparisonInput> = {},
): CargoRenamedEdgeComparisonInput {
  return {
    base: makeMetadata(),
    head: makeMetadata(),
    memberIdentities: makeIdentities(),
    ...overrides,
  };
}

describe('compareCargoRenamedEdgeTargets', () => {
  it('detects a retained alias resolving to a different workspace package', () => {
    const result = compareCargoRenamedEdgeTargets(
      makeInput({
        head: makeMetadata({
          resolve: {
            nodes: [
              {
                id: 'app#0.1.0',
                deps: [
                  {
                    pkg: 'svc-b#0.1.0',
                    name: 'backend',
                    dep_kinds: [{ kind: 'normal', target: null }],
                  },
                ],
              },
              { id: 'svc-a#0.1.0', deps: [] },
              { id: 'svc-b#0.1.0', deps: [] },
            ],
          },
        }),
      }),
    );

    expect(result.adapterVersion).toBe(CARGO_RENAMED_EDGE_TARGETS_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('compared');
    expect(result.complete).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.ambiguousEdges).toEqual([]);
    expect(result.renamedEdges).toEqual([
      {
        fromMemberId: 'member:app',
        alias: 'backend',
        kind: 'normal',
        target: null,
        oldTargetMemberId: 'member:svc-a',
        newTargetMemberId: 'member:svc-b',
        oldTargetPackageId: 'svc-a#0.1.0',
        newTargetPackageId: 'svc-b#0.1.0',
      },
    ]);
    expect(result.summary.renamedCount).toBe(1);
  });

  it('separates ordinary version bumps from renamed targets using stable member identities', () => {
    const result = compareCargoRenamedEdgeTargets({
      base: makeMetadata(),
      head: {
        packages: [
          { id: 'app#0.2.0', name: 'app', version: '0.2.0' },
          { id: 'svc-a#2.0.0', name: 'svc-a', version: '2.0.0' },
          { id: 'svc-b#0.2.0', name: 'svc-b', version: '0.2.0' },
        ],
        workspace_members: ['app#0.2.0', 'svc-a#2.0.0', 'svc-b#0.2.0'],
        resolve: {
          nodes: [
            {
              id: 'app#0.2.0',
              deps: [
                {
                  pkg: 'svc-a#2.0.0',
                  name: 'backend',
                  dep_kinds: [{ kind: 'normal', target: null }],
                },
              ],
            },
            { id: 'svc-a#2.0.0', deps: [] },
            { id: 'svc-b#0.2.0', deps: [] },
          ],
        },
      },
      memberIdentities: [
        { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.2.0' },
        { memberId: 'member:svc-a', basePackageId: 'svc-a#0.1.0', headPackageId: 'svc-a#2.0.0' },
        { memberId: 'member:svc-b', basePackageId: 'svc-b#0.1.0', headPackageId: 'svc-b#0.2.0' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.renamedEdges).toEqual([]);
    expect(result.summary.renamedCount).toBe(0);
    expect(result.summary.unchangedWorkspaceCount).toBe(1);
    expect(result.summary.versionBumpedWorkspaceCount).toBe(1);
  });

  it('tracks two members reusing the same alias independently', () => {
    const base: CargoRenamedEdgeMetadata = {
      packages: [
        { id: 'app-1#0.1.0', name: 'app-1' },
        { id: 'app-2#0.1.0', name: 'app-2' },
        { id: 'svc-a#0.1.0', name: 'svc-a' },
        { id: 'svc-b#0.1.0', name: 'svc-b' },
      ],
      workspace_members: ['app-1#0.1.0', 'app-2#0.1.0', 'svc-a#0.1.0', 'svc-b#0.1.0'],
      resolve: {
        nodes: [
          {
            id: 'app-1#0.1.0',
            deps: [
              {
                pkg: 'svc-a#0.1.0',
                name: 'client',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          {
            id: 'app-2#0.1.0',
            deps: [
              {
                pkg: 'svc-a#0.1.0',
                name: 'client',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
        ],
      },
    };
    const head: CargoRenamedEdgeMetadata = {
      ...base,
      resolve: {
        nodes: [
          {
            id: 'app-1#0.1.0',
            deps: [
              {
                pkg: 'svc-b#0.1.0',
                name: 'client',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          {
            id: 'app-2#0.1.0',
            deps: [
              {
                pkg: 'svc-a#0.1.0',
                name: 'client',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
        ],
      },
    };
    const result = compareCargoRenamedEdgeTargets({
      base,
      head,
      memberIdentities: [
        { memberId: 'member:app-1', basePackageId: 'app-1#0.1.0', headPackageId: 'app-1#0.1.0' },
        { memberId: 'member:app-2', basePackageId: 'app-2#0.1.0', headPackageId: 'app-2#0.1.0' },
        { memberId: 'member:svc-a', basePackageId: 'svc-a#0.1.0', headPackageId: 'svc-a#0.1.0' },
        { memberId: 'member:svc-b', basePackageId: 'svc-b#0.1.0', headPackageId: 'svc-b#0.1.0' },
      ],
    });

    expect(result.renamedEdges).toEqual([
      {
        fromMemberId: 'member:app-1',
        alias: 'client',
        kind: 'normal',
        target: null,
        oldTargetMemberId: 'member:svc-a',
        newTargetMemberId: 'member:svc-b',
        oldTargetPackageId: 'svc-a#0.1.0',
        newTargetPackageId: 'svc-b#0.1.0',
      },
    ]);
    expect(result.summary.unchangedWorkspaceCount).toBe(1);
    expect(result.summary.renamedCount).toBe(1);
  });

  it('detects simultaneous alias swaps and renames deterministically', () => {
    const base = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'svc-a#0.1.0',
                name: 'primary',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'svc-b#0.1.0',
                name: 'secondary',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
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
                pkg: 'svc-b#0.1.0',
                name: 'primary',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'svc-a#0.1.0',
                name: 'secondary',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
        ],
      },
    });

    const result = compareCargoRenamedEdgeTargets(makeInput({ base, head }));

    expect(result.renamedEdges).toEqual([
      {
        fromMemberId: 'member:app',
        alias: 'primary',
        kind: 'normal',
        target: null,
        oldTargetMemberId: 'member:svc-a',
        newTargetMemberId: 'member:svc-b',
        oldTargetPackageId: 'svc-a#0.1.0',
        newTargetPackageId: 'svc-b#0.1.0',
      },
      {
        fromMemberId: 'member:app',
        alias: 'secondary',
        kind: 'normal',
        target: null,
        oldTargetMemberId: 'member:svc-b',
        newTargetMemberId: 'member:svc-a',
        oldTargetPackageId: 'svc-b#0.1.0',
        newTargetPackageId: 'svc-a#0.1.0',
      },
    ]);
    expect(result.summary.renamedCount).toBe(2);
  });

  it('distinguishes dev versus normal dependencies with the same alias', () => {
    const base = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'svc-a#0.1.0',
                name: 'backend',
                dep_kinds: [
                  { kind: 'normal', target: null },
                  { kind: 'dev', target: null },
                ],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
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
                pkg: 'svc-a#0.1.0',
                name: 'backend',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'svc-b#0.1.0',
                name: 'backend',
                dep_kinds: [{ kind: 'dev', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
        ],
      },
    });

    const result = compareCargoRenamedEdgeTargets(makeInput({ base, head }));

    expect(result.renamedEdges).toEqual([
      {
        fromMemberId: 'member:app',
        alias: 'backend',
        kind: 'dev',
        target: null,
        oldTargetMemberId: 'member:svc-a',
        newTargetMemberId: 'member:svc-b',
        oldTargetPackageId: 'svc-a#0.1.0',
        newTargetPackageId: 'svc-b#0.1.0',
      },
    ]);
    expect(result.summary.unchangedWorkspaceCount).toBe(1);
    expect(result.summary.renamedCount).toBe(1);
  });

  it('separates changed target filters from renamed targets', () => {
    const base = makeMetadata({
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'svc-a#0.1.0',
                name: 'backend',
                dep_kinds: [{ kind: 'normal', target: 'cfg(unix)' }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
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
                pkg: 'svc-b#0.1.0',
                name: 'backend',
                dep_kinds: [{ kind: 'normal', target: 'cfg(windows)' }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
        ],
      },
    });

    const result = compareCargoRenamedEdgeTargets(makeInput({ base, head }));

    expect(result.status).toBe('compared');
    expect(result.renamedEdges).toEqual([]);
    expect(result.summary.unmatchedBaseCount).toBe(1);
    expect(result.summary.unmatchedHeadCount).toBe(1);
  });

  it('separates external dependencies from workspace member renames', () => {
    const base = makeMetadata({
      packages: [
        { id: 'app#0.1.0', name: 'app' },
        { id: 'svc-a#0.1.0', name: 'svc-a' },
        { id: 'ext-1#1.0.0', name: 'ext-lib' },
        { id: 'ext-2#1.0.0', name: 'ext-lib-v2' },
      ],
      workspace_members: ['app#0.1.0', 'svc-a#0.1.0'],
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'ext-1#1.0.0',
                name: 'ext_alias',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'svc-a#0.1.0',
                name: 'to_ext',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
        ],
      },
    });
    const head = makeMetadata({
      packages: base.packages,
      workspace_members: base.workspace_members,
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'ext-2#1.0.0',
                name: 'ext_alias',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'ext-2#1.0.0',
                name: 'to_ext',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
        ],
      },
    });

    const result = compareCargoRenamedEdgeTargets({
      base,
      head,
      memberIdentities: [
        { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
        { memberId: 'member:svc-a', basePackageId: 'svc-a#0.1.0', headPackageId: 'svc-a#0.1.0' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.renamedEdges).toEqual([]);
    expect(result.summary.externalCount).toBe(2);
    expect(result.summary.renamedCount).toBe(0);
  });

  it('produces identical output for shuffled records and normalizes hyphenated aliases', () => {
    const ordered = compareCargoRenamedEdgeTargets({
      base: makeMetadata({
        resolve: {
          nodes: [
            {
              id: 'app#0.1.0',
              deps: [
                {
                  pkg: 'svc-a#0.1.0',
                  name: 'my-backend',
                  dep_kinds: [{ kind: 'normal', target: null }],
                },
                {
                  pkg: 'svc-b#0.1.0',
                  name: 'my-other',
                  dep_kinds: [{ kind: 'dev', target: null }],
                },
              ],
            },
            { id: 'svc-a#0.1.0', deps: [] },
            { id: 'svc-b#0.1.0', deps: [] },
          ],
        },
      }),
      head: makeMetadata({
        resolve: {
          nodes: [
            {
              id: 'app#0.1.0',
              deps: [
                {
                  pkg: 'svc-b#0.1.0',
                  name: 'my_backend',
                  dep_kinds: [{ kind: 'normal', target: null }],
                },
                {
                  pkg: 'svc-a#0.1.0',
                  name: 'my_other',
                  dep_kinds: [{ kind: 'dev', target: null }],
                },
              ],
            },
            { id: 'svc-a#0.1.0', deps: [] },
            { id: 'svc-b#0.1.0', deps: [] },
          ],
        },
      }),
      memberIdentities: makeIdentities(),
    });

    const shuffled = compareCargoRenamedEdgeTargets({
      base: makeMetadata({
        packages: [...makeMetadata().packages].reverse(),
        workspace_members: [...makeMetadata().workspace_members].reverse(),
        resolve: {
          nodes: [
            { id: 'svc-b#0.1.0', deps: [] },
            { id: 'svc-a#0.1.0', deps: [] },
            {
              id: 'app#0.1.0',
              deps: [
                {
                  pkg: 'svc-b#0.1.0',
                  name: 'my-other',
                  dep_kinds: [{ kind: 'dev', target: null }],
                },
                {
                  pkg: 'svc-a#0.1.0',
                  name: 'my-backend',
                  dep_kinds: [{ kind: 'normal', target: null }],
                },
              ],
            },
          ],
        },
      }),
      head: makeMetadata({
        packages: [...makeMetadata().packages].reverse(),
        workspace_members: [...makeMetadata().workspace_members].reverse(),
        resolve: {
          nodes: [
            { id: 'svc-b#0.1.0', deps: [] },
            {
              id: 'app#0.1.0',
              deps: [
                {
                  pkg: 'svc-a#0.1.0',
                  name: 'my_other',
                  dep_kinds: [{ kind: 'dev', target: null }],
                },
                {
                  pkg: 'svc-b#0.1.0',
                  name: 'my_backend',
                  dep_kinds: [{ kind: 'normal', target: null }],
                },
              ],
            },
            { id: 'svc-a#0.1.0', deps: [] },
          ],
        },
      }),
      memberIdentities: [...makeIdentities()].reverse(),
    });

    expect(shuffled).toEqual(ordered);
    expect(ordered.renamedEdges.map((edge) => edge.alias)).toEqual(['my_backend', 'my_other']);
  });

  it('excludes ambiguous targets while still reporting uniquely resolved renames', () => {
    const base = makeMetadata({
      packages: [
        { id: 'app#0.1.0', name: 'app' },
        { id: 'svc-a#0.1.0', name: 'svc-a' },
        { id: 'svc-b#0.1.0', name: 'svc-b' },
        { id: 'svc-c#0.1.0', name: 'svc-c' },
      ],
      workspace_members: ['app#0.1.0', 'svc-a#0.1.0', 'svc-b#0.1.0', 'svc-c#0.1.0'],
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'svc-a#0.1.0',
                name: 'ambig',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'svc-b#0.1.0',
                name: 'ambig',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'svc-a#0.1.0',
                name: 'clear',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
          { id: 'svc-c#0.1.0', deps: [] },
        ],
      },
    });
    const head = makeMetadata({
      packages: base.packages,
      workspace_members: base.workspace_members,
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [
              {
                pkg: 'svc-c#0.1.0',
                name: 'ambig',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
              {
                pkg: 'svc-c#0.1.0',
                name: 'clear',
                dep_kinds: [{ kind: 'normal', target: null }],
              },
            ],
          },
          { id: 'svc-a#0.1.0', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
          { id: 'svc-c#0.1.0', deps: [] },
        ],
      },
    });

    const result = compareCargoRenamedEdgeTargets({
      base,
      head,
      memberIdentities: [
        { memberId: 'member:app', basePackageId: 'app#0.1.0', headPackageId: 'app#0.1.0' },
        { memberId: 'member:svc-a', basePackageId: 'svc-a#0.1.0', headPackageId: 'svc-a#0.1.0' },
        { memberId: 'member:svc-b', basePackageId: 'svc-b#0.1.0', headPackageId: 'svc-b#0.1.0' },
        { memberId: 'member:svc-c', basePackageId: 'svc-c#0.1.0', headPackageId: 'svc-c#0.1.0' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.renamedEdges).toEqual([
      {
        fromMemberId: 'member:app',
        alias: 'clear',
        kind: 'normal',
        target: null,
        oldTargetMemberId: 'member:svc-a',
        newTargetMemberId: 'member:svc-c',
        oldTargetPackageId: 'svc-a#0.1.0',
        newTargetPackageId: 'svc-c#0.1.0',
      },
    ]);
    expect(result.ambiguousEdges).toEqual([
      {
        fromMemberId: 'member:app',
        alias: 'ambig',
        kind: 'normal',
        target: null,
        baseTargets: ['workspace:member:svc-a', 'workspace:member:svc-b'],
        headTargets: ['workspace:member:svc-c'],
      },
    ]);
    expect(result.summary.ambiguousCount).toBe(1);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous_edge_target',
        side: 'base',
        memberId: 'member:app',
        alias: 'ambig',
      },
    ]);
  });

  it('marks incomplete inventories inconclusive without emitting renamed edges', () => {
    const missingResolve = compareCargoRenamedEdgeTargets(
      makeInput({
        head: makeMetadata({ resolve: null }),
      }),
    );
    expect(missingResolve.complete).toBe(false);
    expect(missingResolve.status).toBe('inconclusive');
    expect(missingResolve.evidenceLevel).toBeNull();
    expect(missingResolve.renamedEdges).toEqual([]);
    expect(missingResolve.diagnostics).toContainEqual({
      code: 'resolve_absent',
      side: 'head',
    });

    const missingDepKinds = compareCargoRenamedEdgeTargets(
      makeInput({
        head: makeMetadata({
          resolve: {
            nodes: [
              { id: 'app#0.1.0', deps: [{ pkg: 'svc-b#0.1.0', name: 'backend' }] },
              { id: 'svc-a#0.1.0', deps: [] },
              { id: 'svc-b#0.1.0', deps: [] },
            ],
          },
        }),
      }),
    );
    expect(missingDepKinds.complete).toBe(false);
    expect(missingDepKinds.status).toBe('inconclusive');
    expect(missingDepKinds.evidenceLevel).toBeNull();
    expect(missingDepKinds.diagnostics).toContainEqual({
      code: 'missing_dep_kinds',
      side: 'head',
      packageId: 'app#0.1.0',
    });

    const missingAlias = compareCargoRenamedEdgeTargets(
      makeInput({
        head: makeMetadata({
          resolve: {
            nodes: [
              {
                id: 'app#0.1.0',
                deps: [{ pkg: 'svc-b#0.1.0', dep_kinds: [{ kind: 'normal', target: null }] }],
              },
              { id: 'svc-a#0.1.0', deps: [] },
              { id: 'svc-b#0.1.0', deps: [] },
            ],
          },
        }),
      }),
    );
    expect(missingAlias.complete).toBe(false);
    expect(missingAlias.status).toBe('inconclusive');
    expect(missingAlias.diagnostics).toContainEqual({
      code: 'missing_dep_alias',
      side: 'head',
      packageId: 'app#0.1.0',
    });

    const ambiguousIdentity = compareCargoRenamedEdgeTargets(
      makeInput({
        memberIdentities: [
          ...makeIdentities(),
          { memberId: 'member:dup', basePackageId: 'svc-a#0.1.0' },
        ],
      }),
    );
    expect(ambiguousIdentity.complete).toBe(false);
    expect(ambiguousIdentity.status).toBe('inconclusive');
    expect(ambiguousIdentity.diagnostics).toContainEqual({
      code: 'ambiguous_member_identity',
      side: 'base',
      packageId: 'svc-a#0.1.0',
    });
  });

  it('checks incomplete external nodes on either side', () => {
    const externalNodes = [
      { id: 'external', dependencies: ['app#0.1.0'] },
      { id: 'external', deps: [{ pkg: 'app#0.1.0', dep_kinds: [{ kind: 'normal' as const }] }] },
      { id: 'external', deps: [{ pkg: 'app#0.1.0', name: 'app' }] },
      { id: 'external', deps: [{ pkg: 'app#0.1.0', name: 'app', dep_kinds: [] }] },
    ];
    for (const [index, node] of externalNodes.entries()) {
      const metadata = makeMetadata();
      const snapshot = makeMetadata({
        packages: [...metadata.packages, { id: 'external', name: 'external' }],
        resolve: { nodes: [...metadata.resolve!.nodes, node] },
      });
      for (const side of ['base', 'head'] as const) {
        const result = compareCargoRenamedEdgeTargets(makeInput({ [side]: snapshot }));
        expect(result.status).toBe('inconclusive');
        expect(result.complete).toBe(false);
        expect(result.diagnostics).toContainEqual({
          code: index === 1 ? 'missing_dep_alias' : 'missing_dep_kinds',
          side,
          packageId: 'external',
        });
      }
    }
  });

  it('enforces the dependency budget across nodes even for empty kinds', () => {
    const metadata = makeMetadata();
    const deps = (count: number) =>
      Array.from({ length: count }, () => ({
        pkg: 'app#0.1.0',
        name: 'app',
        dep_kinds: [],
      }));
    const snapshot = (count: number) =>
      makeMetadata({
        packages: [
          ...metadata.packages,
          { id: 'ext1', name: 'ext1' },
          { id: 'ext2', name: 'ext2' },
        ],
        resolve: {
          nodes: [
            ...metadata.resolve!.nodes,
            { id: 'ext1', deps: deps(5000) },
            { id: 'ext2', deps: deps(count) },
          ],
        },
      });
    // The default workspace edge consumes one entry too.
    expect(compareCargoRenamedEdgeTargets(makeInput({ head: snapshot(4999) })).status).toBe(
      'inconclusive',
    );
    expect(() => compareCargoRenamedEdgeTargets(makeInput({ head: snapshot(5000) }))).toThrow(
      'invalid cargo renamed edge input',
    );
    expect(() => compareCargoRenamedEdgeTargets(makeInput({ head: snapshot(10001) }))).toThrow(
      'invalid cargo renamed edge input',
    );
  });

  it('uses actual versions rather than changed package IDs for bump counts', () => {
    const head = makeMetadata({
      packages: [
        { id: 'app#0.1.0', name: 'app', version: '0.1.0' },
        { id: 'new-location', name: 'svc-a', version: '0.1.0' },
        { id: 'svc-b#0.1.0', name: 'svc-b', version: '0.1.0' },
      ],
      workspace_members: ['app#0.1.0', 'new-location', 'svc-b#0.1.0'],
      resolve: {
        nodes: [
          {
            id: 'app#0.1.0',
            deps: [{ pkg: 'new-location', name: 'backend', dep_kinds: [{ kind: 'normal' }] }],
          },
          { id: 'new-location', deps: [] },
          { id: 'svc-b#0.1.0', deps: [] },
        ],
      },
    });
    const identities = [
      makeIdentities()[0]!,
      { memberId: 'member:svc-a', basePackageId: 'svc-a#0.1.0', headPackageId: 'new-location' },
      makeIdentities()[2]!,
    ];
    for (const version of ['0.1.0', undefined, '0.2.0']) {
      const changed = {
        ...head,
        packages: head.packages.map((pkg) =>
          pkg.id === 'new-location'
            ? { id: pkg.id, name: pkg.name, ...(version === undefined ? {} : { version }) }
            : pkg,
        ),
      };
      const result = compareCargoRenamedEdgeTargets(
        makeInput({ head: changed, memberIdentities: identities }),
      );
      expect(result.summary.unchangedWorkspaceCount).toBe(1);
      expect(result.summary.versionBumpedWorkspaceCount).toBe(version === '0.2.0' ? 1 : 0);
    }
  });

  it('records ambiguity when an edge is added or removed', () => {
    const metadata = makeMetadata();
    const nodes = (ambiguous: boolean) => [
      {
        id: 'app#0.1.0',
        deps: ambiguous
          ? [
              { pkg: 'svc-a#0.1.0', name: 'backend', dep_kinds: [{ kind: 'normal' as const }] },
              { pkg: 'svc-b#0.1.0', name: 'backend', dep_kinds: [{ kind: 'normal' as const }] },
            ]
          : [],
      },
      { id: 'svc-a#0.1.0', deps: [] },
      { id: 'svc-b#0.1.0', deps: [] },
    ];
    for (const side of ['base', 'head'] as const) {
      const result = compareCargoRenamedEdgeTargets(
        makeInput({
          base: { ...metadata, resolve: { nodes: nodes(side === 'base') } },
          head: { ...metadata, resolve: { nodes: nodes(side === 'head') } },
        }),
      );
      expect(result.ambiguousEdges).toEqual([
        {
          fromMemberId: 'member:app',
          alias: 'backend',
          kind: 'normal',
          target: null,
          baseTargets: side === 'base' ? ['workspace:member:svc-a', 'workspace:member:svc-b'] : [],
          headTargets: side === 'head' ? ['workspace:member:svc-a', 'workspace:member:svc-b'] : [],
        },
      ]);
      expect(result.diagnostics).toContainEqual({
        code: 'ambiguous_edge_target',
        side,
        memberId: 'member:app',
        alias: 'backend',
      });
      expect(result.summary.ambiguousCount).toBe(1);
    }
  });

  it('throws a fixed error for malformed inputs without echoing input data', () => {
    expect(() =>
      compareCargoRenamedEdgeTargets(null as unknown as CargoRenamedEdgeComparisonInput),
    ).toThrow('invalid cargo renamed edge input');

    const sparse = new Array<CargoStableMemberIdentity>(1);
    expect(() => compareCargoRenamedEdgeTargets(makeInput({ memberIdentities: sparse }))).toThrow(
      'invalid cargo renamed edge input',
    );
  });
});
