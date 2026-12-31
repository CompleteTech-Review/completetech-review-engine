import { describe, expect, it } from 'vitest';
import {
  CARGO_FEATURE_IMPACT_VERSION,
  compareCargoFeatureImpact,
  type CargoFeatureImpactInput,
} from '../src/cargo-feature-impact.js';
import type {
  CargoFeatureEdgeObservation,
  CargoFeatureMetadataInput,
  CargoFeatureSelection,
} from '../src/cargo-feature-edges.js';

const DEFAULT_SELECTION: CargoFeatureSelection = {
  target: 'x86_64-unknown-linux-gnu',
  features: [],
  noDefaultFeatures: false,
  allFeatures: false,
};

const pkg = (
  id: string,
  name: string,
  version = '0.1.0',
  dependencies?: CargoFeatureMetadataInput['packages'][number]['dependencies'],
) => ({
  id,
  name,
  version,
  ...(dependencies ? { dependencies } : {}),
});

const toolObs = (
  metadata: CargoFeatureMetadataInput,
  selection: CargoFeatureSelection = DEFAULT_SELECTION,
  overrides?: { source?: 'tool' | 'synthetic' | 'model' | 'unknown'; trusted?: boolean },
): CargoFeatureEdgeObservation => ({
  source: overrides?.source ?? 'tool',
  trusted: overrides?.trusted ?? true,
  selection,
  metadata,
});

const normalDep = (name: string, depPkg: string, optional?: boolean) => ({
  name,
  pkg: depPkg,
  ...(optional !== undefined ? { optional } : {}),
  dep_kinds: [{ kind: null as null, target: null as null }],
});

describe('cargo feature impact analysis', () => {
  it('explains newly reachable workspace roots through a diamond with deterministic tie breaking and ignores disconnected members', () => {
    const base = toolObs({
      packages: [
        pkg('b-app', 'app'),
        pkg('b-left', 'left'),
        pkg('b-right', 'right'),
        pkg('b-mid', 'mid', '0.1.0', [
          { name: 'opt-leaf', kind: null, optional: true, target: null },
        ]),
        pkg('b-leaf', 'opt-leaf', '0.2.0'),
        pkg('b-isolated', 'isolated'),
      ],
      workspace_members: ['b-app', 'b-left', 'b-right', 'b-mid', 'b-isolated'],
      resolve: {
        nodes: [
          { id: 'b-app', deps: [normalDep('right', 'b-right'), normalDep('left', 'b-left')] },
          { id: 'b-left', deps: [normalDep('mid', 'b-mid')] },
          { id: 'b-right', deps: [normalDep('mid', 'b-mid')] },
          { id: 'b-mid', deps: [] },
          { id: 'b-leaf', deps: [] },
          { id: 'b-isolated', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [
        pkg('h-app', 'app'),
        pkg('h-left', 'left'),
        pkg('h-right', 'right'),
        pkg('h-mid', 'mid', '0.1.0', [
          { name: 'opt-leaf', kind: null, optional: true, target: null },
        ]),
        pkg('h-leaf', 'opt-leaf', '0.2.0'),
        pkg('h-isolated', 'isolated'),
        pkg('h-newcomer', 'newcomer'),
      ],
      workspace_members: ['h-app', 'h-left', 'h-right', 'h-mid', 'h-isolated', 'h-newcomer'],
      resolve: {
        nodes: [
          { id: 'h-app', deps: [normalDep('right', 'h-right'), normalDep('left', 'h-left')] },
          { id: 'h-left', deps: [normalDep('mid', 'h-mid')] },
          { id: 'h-right', deps: [normalDep('mid', 'h-mid')] },
          { id: 'h-mid', deps: [normalDep('opt_leaf', 'h-leaf', true)] },
          { id: 'h-leaf', deps: [] },
          { id: 'h-isolated', deps: [] },
          { id: 'h-newcomer', deps: [normalDep('mid', 'h-mid')] },
        ],
      },
    });

    const result = compareCargoFeatureImpact({
      base,
      head,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'b-app', headPackageId: 'h-app' },
        { canonicalId: 'left', basePackageId: 'b-left', headPackageId: 'h-left' },
        { canonicalId: 'right', basePackageId: 'b-right', headPackageId: 'h-right' },
        { canonicalId: 'mid', basePackageId: 'b-mid', headPackageId: 'h-mid' },
        { canonicalId: 'opt-leaf@0.2.0', basePackageId: 'b-leaf', headPackageId: 'h-leaf' },
        { canonicalId: 'isolated', basePackageId: 'b-isolated', headPackageId: 'h-isolated' },
        { canonicalId: 'newcomer', headPackageId: 'h-newcomer' },
      ],
    });

    expect(result).toEqual({
      adapterVersion: CARGO_FEATURE_IMPACT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      maxWitnessLength: 32,
      retainedMemberCount: 5,
      diagnostics: [],
      impacts: [
        {
          edge: {
            from: 'mid',
            to: 'opt-leaf@0.2.0',
            kind: 'normal',
            target: null,
            optional: true,
            headPackageIds: { from: 'h-mid', to: 'h-leaf' },
          },
          affectedRoots: [
            {
              root: 'app',
              rootPackageIds: { base: 'b-app', head: 'h-app' },
              reachability: 'first_time_transitive',
              newlyReachable: true,
              witness: ['app', 'left', 'mid', 'opt-leaf@0.2.0'],
              witnessLength: 4,
              witnessTruncated: false,
            },
            {
              root: 'left',
              rootPackageIds: { base: 'b-left', head: 'h-left' },
              reachability: 'first_time_transitive',
              newlyReachable: true,
              witness: ['left', 'mid', 'opt-leaf@0.2.0'],
              witnessLength: 3,
              witnessTruncated: false,
            },
            {
              root: 'mid',
              rootPackageIds: { base: 'b-mid', head: 'h-mid' },
              reachability: 'first_time_direct',
              newlyReachable: true,
              witness: ['mid', 'opt-leaf@0.2.0'],
              witnessLength: 2,
              witnessTruncated: false,
            },
            {
              root: 'right',
              rootPackageIds: { base: 'b-right', head: 'h-right' },
              reachability: 'first_time_transitive',
              newlyReachable: true,
              witness: ['right', 'mid', 'opt-leaf@0.2.0'],
              witnessLength: 3,
              witnessTruncated: false,
            },
          ],
        },
      ],
    });
  });

  it('distinguishes a new direct optional edge when a pre-existing alternative path already exists', () => {
    const base = toolObs({
      packages: [
        pkg('app', 'app', '0.1.0', [{ name: 'opt', kind: null, optional: true, target: null }]),
        pkg('helper', 'helper'),
        pkg('opt', 'opt', '1.0.0'),
      ],
      workspace_members: ['app', 'helper'],
      resolve: {
        nodes: [
          { id: 'app', deps: [normalDep('helper', 'helper')] },
          { id: 'helper', deps: [normalDep('opt', 'opt')] },
          { id: 'opt', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [
        pkg('app', 'app', '0.1.0', [{ name: 'opt', kind: null, optional: true, target: null }]),
        pkg('helper', 'helper'),
        pkg('opt', 'opt', '1.0.0'),
      ],
      workspace_members: ['app', 'helper'],
      resolve: {
        nodes: [
          { id: 'app', deps: [normalDep('helper', 'helper'), normalDep('opt', 'opt', true)] },
          { id: 'helper', deps: [normalDep('opt', 'opt')] },
          { id: 'opt', deps: [] },
        ],
      },
    });

    const result = compareCargoFeatureImpact({
      base,
      head,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app', headPackageId: 'app' },
        { canonicalId: 'helper', basePackageId: 'helper', headPackageId: 'helper' },
        { canonicalId: 'opt@1.0.0', basePackageId: 'opt', headPackageId: 'opt' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.impacts).toHaveLength(1);
    expect(result.impacts[0]!.affectedRoots).toEqual([
      {
        root: 'app',
        rootPackageIds: { base: 'app', head: 'app' },
        reachability: 'already_reachable_new_direct_edge',
        newlyReachable: false,
        witness: ['app', 'opt@1.0.0'],
        witnessLength: 2,
        witnessTruncated: false,
        existingBasePath: ['app', 'helper', 'opt@1.0.0'],
        existingBasePathLength: 3,
        existingBasePathTruncated: false,
      },
    ]);
  });

  it('handles cycles without looping and keeps shortest simple witnesses through the activated edge', () => {
    const base = toolObs({
      packages: [pkg('a', 'alpha'), pkg('b', 'beta'), pkg('t', 'target')],
      workspace_members: ['a', 'b'],
      resolve: {
        nodes: [
          { id: 'a', deps: [normalDep('beta', 'b')] },
          { id: 'b', deps: [normalDep('alpha', 'a')] },
          { id: 't', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [pkg('a', 'alpha'), pkg('b', 'beta'), pkg('t', 'target')],
      workspace_members: ['a', 'b'],
      resolve: {
        nodes: [
          { id: 'a', deps: [normalDep('beta', 'b')] },
          { id: 'b', deps: [normalDep('alpha', 'a'), normalDep('target', 't', true)] },
          { id: 't', deps: [normalDep('alpha', 'a')] },
        ],
      },
    });

    const result = compareCargoFeatureImpact({
      base,
      head,
      correspondence: [
        { canonicalId: 'alpha', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'beta', basePackageId: 'b', headPackageId: 'b' },
        { canonicalId: 'target', basePackageId: 't', headPackageId: 't' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.impacts[0]!.affectedRoots).toEqual([
      {
        root: 'alpha',
        rootPackageIds: { base: 'a', head: 'a' },
        reachability: 'first_time_transitive',
        newlyReachable: true,
        witness: ['alpha', 'beta', 'target'],
        witnessLength: 3,
        witnessTruncated: false,
      },
      {
        root: 'beta',
        rootPackageIds: { base: 'b', head: 'b' },
        reachability: 'first_time_direct',
        newlyReachable: true,
        witness: ['beta', 'target'],
        witnessLength: 2,
        witnessTruncated: false,
      },
    ]);
  });

  it('keeps two versions sharing a name distinct when evaluating reachability', () => {
    const base = toolObs({
      packages: [
        pkg('app', 'app'),
        pkg('rand-08', 'rand', '0.8.5'),
        pkg('rand-09', 'rand', '0.9.0'),
      ],
      workspace_members: ['app'],
      resolve: {
        nodes: [
          { id: 'app', deps: [normalDep('rand', 'rand-08')] },
          { id: 'rand-08', deps: [] },
          { id: 'rand-09', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [
        pkg('app', 'app'),
        pkg('rand-08', 'rand', '0.8.5'),
        pkg('rand-09', 'rand', '0.9.0'),
      ],
      workspace_members: ['app'],
      resolve: {
        nodes: [
          {
            id: 'app',
            deps: [normalDep('rand', 'rand-08'), normalDep('rand9', 'rand-09', true)],
          },
          { id: 'rand-08', deps: [] },
          { id: 'rand-09', deps: [] },
        ],
      },
    });

    const result = compareCargoFeatureImpact({
      base,
      head,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app', headPackageId: 'app' },
        { canonicalId: 'rand@0.8.5', basePackageId: 'rand-08', headPackageId: 'rand-08' },
        { canonicalId: 'rand@0.9.0', basePackageId: 'rand-09', headPackageId: 'rand-09' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.impacts).toEqual([
      {
        edge: {
          from: 'app',
          to: 'rand@0.9.0',
          kind: 'normal',
          target: null,
          optional: true,
          headPackageIds: { from: 'app', to: 'rand-09' },
        },
        affectedRoots: [
          {
            root: 'app',
            rootPackageIds: { base: 'app', head: 'app' },
            reachability: 'first_time_direct',
            newlyReachable: true,
            witness: ['app', 'rand@0.9.0'],
            witnessLength: 2,
            witnessTruncated: false,
          },
        ],
      },
    ]);
  });

  it('bounds long witnesses according to maxWitnessLength', () => {
    const chain = ['n0', 'n1', 'n2', 'n3', 'n4'];
    const base = toolObs({
      packages: chain.map((id) => pkg(id, id)),
      workspace_members: ['n0'],
      resolve: {
        nodes: [
          { id: 'n0', deps: [normalDep('n1', 'n1')] },
          { id: 'n1', deps: [normalDep('n2', 'n2')] },
          { id: 'n2', deps: [normalDep('n3', 'n3')] },
          { id: 'n3', deps: [] },
          { id: 'n4', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: chain.map((id) => pkg(id, id)),
      workspace_members: ['n0'],
      resolve: {
        nodes: [
          { id: 'n0', deps: [normalDep('n1', 'n1')] },
          { id: 'n1', deps: [normalDep('n2', 'n2')] },
          { id: 'n2', deps: [normalDep('n3', 'n3')] },
          { id: 'n3', deps: [normalDep('n4', 'n4', true)] },
          { id: 'n4', deps: [] },
        ],
      },
    });

    const result = compareCargoFeatureImpact({
      base,
      head,
      maxWitnessLength: 3,
      correspondence: chain.map((id) => ({
        canonicalId: id,
        basePackageId: id,
        headPackageId: id,
      })),
    });

    expect(result.impacts[0]!.affectedRoots[0]).toEqual({
      root: 'n0',
      rootPackageIds: { base: 'n0', head: 'n0' },
      reachability: 'first_time_transitive',
      newlyReachable: true,
      witness: ['n0', 'n1', 'n2'],
      witnessLength: 5,
      witnessTruncated: true,
    });
  });

  it('produces identical output for reordered input without mutating input', () => {
    const base = toolObs({
      packages: [pkg('c', 'gamma'), pkg('b', 'beta'), pkg('a', 'alpha')],
      workspace_members: ['b', 'a'],
      resolve: {
        nodes: [
          { id: 'c', deps: [] },
          { id: 'b', deps: [] },
          { id: 'a', deps: [normalDep('beta', 'b')] },
        ],
      },
    });

    const head = toolObs({
      packages: [pkg('a', 'alpha'), pkg('c', 'gamma'), pkg('b', 'beta')],
      workspace_members: ['a', 'b'],
      resolve: {
        nodes: [
          { id: 'a', deps: [normalDep('beta', 'b')] },
          { id: 'b', deps: [normalDep('gamma', 'c', true)] },
          { id: 'c', deps: [] },
        ],
      },
    });

    const input: CargoFeatureImpactInput = {
      base,
      head,
      correspondence: [
        { canonicalId: 'gamma', basePackageId: 'c', headPackageId: 'c' },
        { canonicalId: 'beta', basePackageId: 'b', headPackageId: 'b' },
        { canonicalId: 'alpha', basePackageId: 'a', headPackageId: 'a' },
      ],
    };
    const snapshot = structuredClone(input);

    const first = compareCargoFeatureImpact(input);
    const second = compareCargoFeatureImpact({
      base: {
        ...base,
        metadata: {
          packages: [...base.metadata.packages].reverse(),
          workspace_members: [...base.metadata.workspace_members].reverse(),
          resolve: { nodes: [...base.metadata.resolve!.nodes].reverse() },
        },
      },
      head: {
        ...head,
        metadata: {
          packages: [...head.metadata.packages].reverse(),
          workspace_members: [...head.metadata.workspace_members].reverse(),
          resolve: { nodes: [...head.metadata.resolve!.nodes].reverse() },
        },
      },
      correspondence: [...input.correspondence].reverse(),
    });

    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
  });

  it('returns inconclusive diagnostics for missing resolve data, ambiguous identity, and unmapped workspace members', () => {
    const missingResolve = compareCargoFeatureImpact({
      base: toolObs({
        packages: [pkg('a', 'alpha')],
        workspace_members: ['a'],
        resolve: null,
      }),
      head: toolObs({
        packages: [pkg('a', 'alpha'), pkg('t', 'target')],
        workspace_members: ['a'],
        resolve: {
          nodes: [
            { id: 'a', deps: [normalDep('target', 't', true)] },
            { id: 't', deps: [] },
          ],
        },
      }),
      correspondence: [
        { canonicalId: 'alpha', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'target', headPackageId: 't' },
      ],
    });

    expect(missingResolve.status).toBe('inconclusive');
    expect(missingResolve.complete).toBe(false);
    expect(missingResolve.evidenceLevel).toBeNull();
    expect(missingResolve.impacts).toEqual([]);
    expect(missingResolve.diagnostics).toEqual([{ code: 'resolve_absent', side: 'base' }]);

    const ambiguous = compareCargoFeatureImpact({
      base: toolObs({
        packages: [pkg('a', 'alpha'), pkg('r1', 'rand', '0.8.0'), pkg('r2', 'rand', '0.9.0')],
        workspace_members: ['a'],
        resolve: {
          nodes: [
            { id: 'a', deps: [normalDep('rand', 'r1')] },
            { id: 'r1', deps: [] },
            { id: 'r2', deps: [] },
          ],
        },
      }),
      head: toolObs({
        packages: [pkg('a', 'alpha'), pkg('r1', 'rand', '0.8.0'), pkg('r2', 'rand', '0.9.0')],
        workspace_members: ['a'],
        resolve: {
          nodes: [
            { id: 'a', deps: [normalDep('rand', 'r1'), normalDep('rand2', 'r2', true)] },
            { id: 'r1', deps: [] },
            { id: 'r2', deps: [] },
          ],
        },
      }),
      correspondence: [
        { canonicalId: 'alpha', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'rand', basePackageId: 'r1', headPackageId: 'r1' },
        { canonicalId: 'rand', basePackageId: 'r2', headPackageId: 'r2' },
      ],
    });

    expect(ambiguous.status).toBe('inconclusive');
    expect(ambiguous.evidenceLevel).toBeNull();
    expect(ambiguous.impacts).toEqual([]);
    expect(ambiguous.diagnostics).toEqual([
      { code: 'ambiguous_correspondence', side: 'base', canonicalId: 'rand' },
      { code: 'ambiguous_correspondence', side: 'head', canonicalId: 'rand' },
    ]);

    const unmappedMember = compareCargoFeatureImpact({
      base: toolObs({
        packages: [pkg('a', 'alpha'), pkg('iso', 'isolated')],
        workspace_members: ['a', 'iso'],
        resolve: {
          nodes: [
            { id: 'a', deps: [] },
            { id: 'iso', deps: [] },
          ],
        },
      }),
      head: toolObs({
        packages: [pkg('a', 'alpha'), pkg('iso', 'isolated')],
        workspace_members: ['a', 'iso'],
        resolve: {
          nodes: [
            { id: 'a', deps: [] },
            { id: 'iso', deps: [] },
          ],
        },
      }),
      correspondence: [{ canonicalId: 'alpha', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(unmappedMember.status).toBe('inconclusive');
    expect(unmappedMember.evidenceLevel).toBeNull();
    expect(unmappedMember.diagnostics).toEqual([
      { code: 'unmapped_package_ref', side: 'base', packageId: 'iso' },
      { code: 'unmapped_package_ref', side: 'head', packageId: 'iso' },
    ]);
  });

  it('rejects missing non-member dependency nodes on either side', () => {
    const packages = [pkg('app', 'app'), pkg('lib', 'lib'), pkg('opt', 'opt')];
    const base = toolObs({
      packages,
      workspace_members: ['app'],
      resolve: {
        nodes: [
          { id: 'app', deps: [normalDep('lib', 'lib')] },
          { id: 'lib', deps: [normalDep('opt', 'opt')] },
          { id: 'opt', deps: [] },
        ],
      },
    });
    const head = toolObs({
      packages,
      workspace_members: ['app'],
      resolve: {
        nodes: [
          { id: 'app', deps: [normalDep('lib', 'lib'), normalDep('opt', 'opt', true)] },
          { id: 'lib', deps: [normalDep('opt', 'opt')] },
          { id: 'opt', deps: [] },
        ],
      },
    });
    const correspondence = packages.map(({ id }) => ({
      canonicalId: id,
      basePackageId: id,
      headPackageId: id,
    }));
    const complete = compareCargoFeatureImpact({ base, head, correspondence });
    expect(complete.impacts[0]!.affectedRoots[0]!.reachability).toBe(
      'already_reachable_new_direct_edge',
    );
    for (const side of ['base', 'head'] as const) {
      const observation = side === 'base' ? base : head;
      const incomplete = {
        ...observation,
        metadata: {
          ...observation.metadata,
          resolve: {
            nodes: observation.metadata.resolve!.nodes.filter((node) => node.id !== 'lib'),
          },
        },
      };
      const result = compareCargoFeatureImpact({ base, head, [side]: incomplete, correspondence });
      expect(result).toMatchObject({
        status: 'inconclusive',
        complete: false,
        evidenceLevel: null,
        impacts: [],
      });
      expect(result.diagnostics).toContainEqual({
        code: 'missing_dependency_node',
        side,
        packageId: 'lib',
      });
    }
  });

  it('bounds total impact records and drops partial results on overflow', () => {
    const packages = [pkg('a', 'a'), pkg('b', 'b'), pkg('t', 't')];
    const base = toolObs({
      packages,
      workspace_members: ['a', 'b'],
      resolve: {
        nodes: [
          { id: 'a', deps: [normalDep('b', 'b')] },
          { id: 'b', deps: [] },
          { id: 't', deps: [] },
        ],
      },
    });
    const head = toolObs({
      packages,
      workspace_members: ['a', 'b'],
      resolve: {
        nodes: [
          { id: 'a', deps: [normalDep('b', 'b')] },
          { id: 'b', deps: [normalDep('t', 't', true)] },
          { id: 't', deps: [] },
        ],
      },
    });
    const correspondence = packages.map(({ id }) => ({
      canonicalId: id,
      basePackageId: id,
      headPackageId: id,
    }));
    expect(
      compareCargoFeatureImpact({ base, head, correspondence, maxImpactRecords: 2 }).impacts[0]!
        .affectedRoots,
    ).toHaveLength(2);
    expect(
      compareCargoFeatureImpact({ base, head, correspondence, maxImpactRecords: 1 }),
    ).toMatchObject({
      status: 'inconclusive',
      complete: false,
      evidenceLevel: null,
      impacts: [],
      diagnostics: [{ code: 'impact_limit_exceeded' }],
    });
  });

  it('reports the full existing path length while returning only its prefix', () => {
    const packages = ['a', 'b', 'c', 't'].map((id) => pkg(id, id));
    const base = toolObs({
      packages,
      workspace_members: ['a'],
      resolve: {
        nodes: [
          { id: 'a', deps: [normalDep('b', 'b')] },
          { id: 'b', deps: [normalDep('c', 'c')] },
          { id: 'c', deps: [normalDep('t', 't')] },
          { id: 't', deps: [] },
        ],
      },
    });
    const head = toolObs({
      packages,
      workspace_members: ['a'],
      resolve: {
        nodes: [
          { id: 'a', deps: [normalDep('b', 'b'), normalDep('t', 't', true)] },
          { id: 'b', deps: [normalDep('c', 'c')] },
          { id: 'c', deps: [normalDep('t', 't')] },
          { id: 't', deps: [] },
        ],
      },
    });
    const correspondence = packages.map(({ id }) => ({
      canonicalId: id,
      basePackageId: id,
      headPackageId: id,
    }));
    expect(
      compareCargoFeatureImpact({ base, head, correspondence, maxWitnessLength: 2 }).impacts[0]!
        .affectedRoots[0],
    ).toMatchObject({
      existingBasePath: ['a', 'b'],
      existingBasePathLength: 4,
      existingBasePathTruncated: true,
      witness: ['a', 't'],
      witnessLength: 2,
      witnessTruncated: false,
    });
  });

  it('rejects invalid maxWitnessLength and oversized inputs with a fixed error message', () => {
    const valid = toolObs({
      packages: [pkg('a', 'alpha')],
      workspace_members: ['a'],
      resolve: { nodes: [{ id: 'a', deps: [] }] },
    });

    const badInputs: unknown[] = [
      null,
      'invalid',
      ...[null, 0, 10001, 1.5].map((maxImpactRecords) => ({
        base: valid,
        head: valid,
        correspondence: [],
        maxImpactRecords,
      })),
      {
        base: valid,
        head: valid,
        correspondence: [],
        maxWitnessLength: 1,
      },
      {
        base: valid,
        head: valid,
        correspondence: [],
        maxWitnessLength: 257,
      },
      {
        base: valid,
        head: valid,
        correspondence: [],
        maxWitnessLength: 3.5,
      },
      {
        base: {
          ...valid,
          metadata: {
            packages: Array.from({ length: 1001 }, (_, i) => pkg(`p-${i}`, `crate-${i}`)),
            workspace_members: [],
            resolve: { nodes: [] },
          },
        },
        head: valid,
        correspondence: [],
      },
    ];

    for (const candidate of badInputs) {
      expect(() => compareCargoFeatureImpact(candidate as CargoFeatureImpactInput)).toThrow(
        'invalid cargo feature impact input',
      );
    }
  });
});
