import { describe, expect, it } from 'vitest';
import {
  CARGO_WORKSPACE_DEPENDENCY_PROMOTION_VERSION,
  detectCargoWorkspaceDependencyPromotions,
  type CargoDependencyPromotionDep,
  type CargoDependencyPromotionMetadata,
  type CargoDependencyPromotionNode,
  type CargoDependencyPromotionObservation,
  type CargoDependencyPromotionPackage,
  type CargoDependencyPromotionSelection,
  type CargoWorkspaceDependencyPromotionInput,
} from '../src/cargo-workspace-dependency-promotion.js';

const DEFAULT_SELECTION: CargoDependencyPromotionSelection = {
  target: 'x86_64-unknown-linux-gnu',
  features: ['default'],
  noDefaultFeatures: false,
  allFeatures: false,
};

function dep(
  pkg: string,
  kinds: readonly ('normal' | 'dev' | 'build' | null | undefined)[],
  name?: string,
): CargoDependencyPromotionDep {
  return {
    pkg,
    ...(name !== undefined ? { name } : {}),
    dep_kinds: kinds.map((kind) => (kind === undefined ? {} : { kind })),
  };
}

function pkg(id: string, name: string, version?: string): CargoDependencyPromotionPackage {
  return version === undefined ? { id, name } : { id, name, version };
}

function node(
  id: string,
  deps: readonly CargoDependencyPromotionDep[],
): CargoDependencyPromotionNode {
  return { id, deps };
}

function obs(
  metadata: CargoDependencyPromotionMetadata,
  overrides: Partial<Omit<CargoDependencyPromotionObservation, 'metadata'>> = {},
): CargoDependencyPromotionObservation {
  return {
    source: 'tool',
    trusted: true,
    selection: DEFAULT_SELECTION,
    metadata,
    ...overrides,
  };
}

function makeInput(
  base: CargoDependencyPromotionMetadata,
  head: CargoDependencyPromotionMetadata,
  overrides: Partial<CargoWorkspaceDependencyPromotionInput> = {},
): CargoWorkspaceDependencyPromotionInput {
  return {
    base: obs(base),
    head: obs(head),
    ...overrides,
  };
}

describe('detectCargoWorkspaceDependencyPromotions', () => {
  it('detects a direct dev-to-normal dependency promotion with shortest paths and static_tool ceiling', () => {
    const packages = [pkg('app#1', 'app', '1.0.0'), pkg('helper#1', 'helper', '1.0.0')];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('helper#1', ['dev'])]), node('helper#1', [])],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('helper#1', ['normal'])]), node('helper#1', [])],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.adapterVersion).toBe(CARGO_WORKSPACE_DEPENDENCY_PROMOTION_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('compared');
    expect(result.complete).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.retainedMemberIds).toEqual(['app#1']);
    expect(result.promotions).toEqual([
      {
        memberId: 'app#1',
        memberName: 'app',
        packageId: 'helper#1',
        packageName: 'helper',
        packageVersion: '1.0.0',
        shortestNormalPathPackageIds: ['app#1', 'helper#1'],
        shortestNormalPath: [
          {
            fromPackageId: 'app#1',
            toPackageId: 'helper#1',
            edgeName: null,
            kind: 'normal',
          },
        ],
        earlierDevWitnessPackageIds: ['app#1', 'helper#1'],
        earlierDevWitness: [
          {
            fromPackageId: 'app#1',
            toPackageId: 'helper#1',
            edgeName: null,
            kind: 'dev',
          },
        ],
      },
    ]);
    expect(result.buildOnly).toEqual([]);
  });

  it('treats Cargo metadata kind: null as normal', () => {
    const packages = [pkg('app#1', 'app', '1.0.0'), pkg('core#1', 'core', '0.2.0')];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('core#1', [null])]), node('core#1', [])],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('core#1', ['normal'])]), node('core#1', [])],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.promotions).toEqual([]);
  });

  it('treats a mixed normal and development edge as already admitting a normal path', () => {
    const packages = [pkg('app#1', 'app', '1.0.0'), pkg('util#1', 'util', '1.0.0')];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('util#1', ['dev', 'normal'])]), node('util#1', [])],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('util#1', ['normal'])]), node('util#1', [])],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.promotions).toEqual([]);
  });

  it('keeps build-only routes separate and never reports them as dev-to-normal promotions', () => {
    const packages = [
      pkg('app#1', 'app', '1.0.0'),
      pkg('codegen#1', 'codegen', '1.0.0'),
      pkg('dev_to_build#1', 'dev_to_build', '1.0.0'),
      pkg('build_only#1', 'build_only', '1.0.0'),
    ];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [
            dep('codegen#1', ['build']),
            dep('dev_to_build#1', ['dev']),
            dep('build_only#1', ['build']),
          ]),
          node('codegen#1', []),
          node('dev_to_build#1', []),
          node('build_only#1', []),
        ],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [
            dep('codegen#1', ['normal']),
            dep('dev_to_build#1', ['build']),
            dep('build_only#1', ['build']),
          ]),
          node('codegen#1', []),
          node('dev_to_build#1', []),
          node('build_only#1', []),
        ],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.promotions).toEqual([]);
    expect(result.buildOnly.map((entry) => [entry.side, entry.packageId])).toEqual([
      ['base', 'build_only#1'],
      ['base', 'codegen#1'],
      ['head', 'build_only#1'],
      ['head', 'dev_to_build#1'],
    ]);
  });

  it('handles renamed dependencies by resolving through package IDs and preserving edgeName', () => {
    const packages = [pkg('app#1', 'app', '1.0.0'), pkg('serde#1', 'serde', '1.0.200')];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('serde#1', ['dev'], 'test_serde')]), node('serde#1', [])],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('serde#1', ['normal'], 'wire_serde')]), node('serde#1', [])],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.promotions).toHaveLength(1);
    expect(result.promotions[0]?.packageId).toBe('serde#1');
    expect(result.promotions[0]?.packageName).toBe('serde');
    expect(result.promotions[0]?.shortestNormalPath[0]?.edgeName).toBe('wire_serde');
    expect(result.promotions[0]?.earlierDevWitness[0]?.edgeName).toBe('test_serde');
  });

  it('distinguishes two versions of the same crate by resolved package ID', () => {
    const packages = [
      pkg('app#1', 'app', '1.0.0'),
      pkg('mid#1', 'mid', '1.0.0'),
      pkg('syn#1', 'syn', '1.0.109'),
      pkg('syn#2', 'syn', '2.0.50'),
    ];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('mid#1', ['normal']), dep('syn#2', ['dev'])]),
          node('mid#1', [dep('syn#1', ['normal'])]),
          node('syn#1', []),
          node('syn#2', []),
        ],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('mid#1', ['normal']), dep('syn#2', ['normal'])]),
          node('mid#1', [dep('syn#1', ['normal'])]),
          node('syn#1', []),
          node('syn#2', []),
        ],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.promotions).toHaveLength(1);
    expect(result.promotions[0]?.packageId).toBe('syn#2');
    expect(result.promotions[0]?.packageVersion).toBe('2.0.50');
  });

  it('detects transitive promotions and chooses a shortest new normal path', () => {
    const packages = [
      pkg('app#1', 'app', '1.0.0'),
      pkg('a#1', 'a', '1.0.0'),
      pkg('b#1', 'b', '1.0.0'),
      pkg('leaf#1', 'leaf', '1.0.0'),
    ];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('a#1', ['dev'])]),
          node('a#1', [dep('leaf#1', ['normal'])]),
          node('b#1', [dep('leaf#1', ['normal'])]),
          node('leaf#1', []),
        ],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('a#1', ['normal']), dep('b#1', ['normal'])]),
          node('a#1', [dep('b#1', ['normal'])]),
          node('b#1', [dep('leaf#1', ['normal'])]),
          node('leaf#1', []),
        ],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.promotions.map((entry) => entry.packageId)).toEqual(['a#1', 'leaf#1']);
    const leafPromo = result.promotions.find((entry) => entry.packageId === 'leaf#1')!;
    expect(leafPromo.shortestNormalPathPackageIds).toEqual(['app#1', 'b#1', 'leaf#1']);
    expect(leafPromo.earlierDevWitnessPackageIds).toEqual(['app#1', 'a#1', 'leaf#1']);
    expect(leafPromo.earlierDevWitness.map((step) => step.kind)).toEqual(['dev', 'normal']);
  });

  it('terminates on cycles in both base and head graphs', () => {
    const packages = [
      pkg('app#1', 'app', '1.0.0'),
      pkg('c1#1', 'c1', '1.0.0'),
      pkg('c2#1', 'c2', '1.0.0'),
    ];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('c1#1', ['dev'])]),
          node('c1#1', [dep('c2#1', ['dev'])]),
          node('c2#1', [dep('c1#1', ['normal']), dep('app#1', ['normal'])]),
        ],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('c1#1', ['normal'])]),
          node('c1#1', [dep('c2#1', ['normal'])]),
          node('c2#1', [dep('c1#1', ['normal']), dep('app#1', ['normal'])]),
        ],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.promotions.map((entry) => entry.packageId)).toEqual(['c1#1', 'c2#1']);
  });

  it('evaluates reachability per retained workspace member and ignores unrelated members', () => {
    const packages = [
      pkg('app#1', 'app', '1.0.0'),
      pkg('cli#1', 'cli', '1.0.0'),
      pkg('removed#1', 'removed', '1.0.0'),
      pkg('added#1', 'added', '1.0.0'),
      pkg('helper#1', 'helper', '1.0.0'),
    ];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1', 'cli#1', 'removed#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('helper#1', ['dev'])]),
          node('cli#1', [dep('helper#1', ['dev'])]),
          node('removed#1', [dep('helper#1', ['normal'])]),
          node('helper#1', []),
        ],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1', 'cli#1', 'added#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('helper#1', ['normal'])]),
          node('cli#1', [dep('helper#1', ['dev'])]),
          node('added#1', [dep('helper#1', ['normal'])]),
          node('helper#1', []),
        ],
      },
    };

    const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));

    expect(result.status).toBe('compared');
    expect(result.retainedMemberIds).toEqual(['app#1', 'cli#1']);
    expect(result.promotions).toHaveLength(1);
    expect(result.promotions[0]?.memberId).toBe('app#1');
    expect(result.promotions[0]?.packageId).toBe('helper#1');
  });

  it('returns inconclusive when dependency kind information is incomplete', () => {
    const packages = [pkg('app#1', 'app', '1.0.0'), pkg('helper#1', 'helper', '1.0.0')];
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('helper#1', ['normal'])]), node('helper#1', [])],
      },
    };

    const missingDepKinds: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [{ id: 'app#1', deps: [{ pkg: 'helper#1' }] }, node('helper#1', [])],
      },
    };
    const emptyDepKinds: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [{ id: 'app#1', deps: [{ pkg: 'helper#1', dep_kinds: [] }] }, node('helper#1', [])],
      },
    };
    const omittedKindField: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [node('app#1', [dep('helper#1', [undefined])]), node('helper#1', [])],
      },
    };
    const dependenciesOnly: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [{ id: 'app#1', dependencies: ['helper#1'] }, node('helper#1', [])],
      },
    };

    for (const base of [missingDepKinds, emptyDepKinds, omittedKindField, dependenciesOnly]) {
      const result = detectCargoWorkspaceDependencyPromotions(makeInput(base, head));
      expect(result.status).toBe('inconclusive');
      expect(result.complete).toBe(false);
      expect(result.evidenceCeiling).toBe('static_tool');
      expect(result.evidenceLevel).toBeNull();
      expect(result.promotions).toEqual([]);
      expect(result.diagnostics).toContainEqual({
        code: 'missing_dep_kinds',
        side: 'base',
        packageId: 'app#1',
      });
    }
  });

  it('returns inconclusive on selection mismatch, non-tool source, or untrusted observation', () => {
    const packages = [pkg('app#1', 'app', '1.0.0'), pkg('helper#1', 'helper', '1.0.0')];
    const base: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: { nodes: [node('app#1', [dep('helper#1', ['dev'])]), node('helper#1', [])] },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: { nodes: [node('app#1', [dep('helper#1', ['normal'])]), node('helper#1', [])] },
    };

    const mismatch = detectCargoWorkspaceDependencyPromotions({
      base: obs(base, {
        selection: { ...DEFAULT_SELECTION, features: ['alpha'] },
      }),
      head: obs(head, {
        selection: { ...DEFAULT_SELECTION, target: 'aarch64-apple-darwin', features: ['beta'] },
      }),
    });
    expect(mismatch.status).toBe('inconclusive');
    expect(mismatch.promotions).toEqual([]);
    expect(mismatch.diagnostics).toEqual([
      { code: 'selection_mismatch', field: 'features' },
      { code: 'selection_mismatch', field: 'target' },
    ]);

    const untrusted = detectCargoWorkspaceDependencyPromotions({
      base: obs(base, { source: 'model', trusted: false }),
      head: obs(head),
    });
    expect(untrusted.status).toBe('inconclusive');
    expect(untrusted.diagnostics).toEqual([
      { code: 'non_tool_observation', side: 'base' },
      { code: 'untrusted_observation', side: 'base' },
    ]);
  });

  it('produces deterministic output regardless of input ordering and does not mutate input', () => {
    const packages = [
      pkg('app#1', 'app', '1.0.0'),
      pkg('z#1', 'z', '1.0.0'),
      pkg('a#1', 'a', '1.0.0'),
    ];
    const baseA: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('z#1', []),
          node('a#1', []),
          node('app#1', [dep('z#1', ['dev']), dep('a#1', ['dev'])]),
        ],
      },
    };
    const baseB: CargoDependencyPromotionMetadata = {
      packages: [...packages].reverse(),
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('a#1', ['dev']), dep('z#1', ['dev'])]),
          node('a#1', []),
          node('z#1', []),
        ],
      },
    };
    const head: CargoDependencyPromotionMetadata = {
      packages,
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          node('app#1', [dep('a#1', ['normal']), dep('z#1', ['normal'])]),
          node('a#1', []),
          node('z#1', []),
        ],
      },
    };

    const snapshot = JSON.stringify(baseA);
    const resultA = detectCargoWorkspaceDependencyPromotions(makeInput(baseA, head));
    const resultB = detectCargoWorkspaceDependencyPromotions(makeInput(baseB, head));

    expect(resultA).toEqual(resultB);
    expect(JSON.stringify(baseA)).toBe(snapshot);
  });

  it('rejects malformed input with a fixed error message without echoing input data', () => {
    expect(() =>
      detectCargoWorkspaceDependencyPromotions(
        null as unknown as CargoWorkspaceDependencyPromotionInput,
      ),
    ).toThrow('invalid cargo workspace dependency promotion input');

    const badKind = {
      packages: [pkg('app#1', 'app'), pkg('secret-crate#1', 'secret-crate')],
      workspace_members: ['app#1'],
      resolve: {
        nodes: [
          {
            id: 'app#1',
            deps: [{ pkg: 'secret-crate#1', dep_kinds: [{ kind: 'super-secret' }] }],
          },
        ],
      },
    } as unknown as CargoDependencyPromotionMetadata;

    expect(() => detectCargoWorkspaceDependencyPromotions(makeInput(badKind, badKind))).toThrow(
      /^invalid cargo workspace dependency promotion input$/,
    );
  });
});
