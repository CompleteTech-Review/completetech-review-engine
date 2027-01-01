import { describe, expect, it } from 'vitest';
import type {
  CargoDependencyKind,
  CargoFeatureEdgeObservation,
  CargoFeatureMetadataInput,
  CargoFeatureSelection,
  CargoPackageCorrespondence,
} from '../src/cargo-feature-edges.js';
import {
  CARGO_TARGET_KIND_PROMOTION_VERSION,
  detectCargoTargetKindPromotion,
  type CargoTargetKindPromotionInput,
} from '../src/cargo-target-kind-promotion.js';

const LINUX = 'x86_64-unknown-linux-gnu';
const MACOS = 'aarch64-apple-darwin';
const WINDOWS = 'x86_64-pc-windows-msvc';

const selectionFor = (
  target: string,
  overrides?: Partial<Omit<CargoFeatureSelection, 'target'>>,
): CargoFeatureSelection => ({
  target,
  features: overrides?.features ?? [],
  noDefaultFeatures: overrides?.noDefaultFeatures ?? false,
  allFeatures: overrides?.allFeatures ?? false,
});

const pkg = (id: string, name: string, version = '0.1.0') => ({
  id,
  name,
  version,
});

const obs = (
  target: string,
  metadata: CargoFeatureMetadataInput,
  overrides?: {
    source?: 'tool' | 'synthetic' | 'model' | 'unknown';
    trusted?: boolean;
    features?: readonly string[];
    noDefaultFeatures?: boolean;
    allFeatures?: boolean;
  },
): CargoFeatureEdgeObservation => ({
  source: overrides?.source ?? 'tool',
  trusted: overrides?.trusted ?? true,
  selection: selectionFor(target, {
    ...(overrides?.features !== undefined ? { features: overrides.features } : {}),
    ...(overrides?.noDefaultFeatures !== undefined
      ? { noDefaultFeatures: overrides.noDefaultFeatures }
      : {}),
    ...(overrides?.allFeatures !== undefined ? { allFeatures: overrides.allFeatures } : {}),
  }),
  metadata,
});

const singleEdgeMetadata = (
  appId: string,
  depId: string,
  depName: string,
  kinds: readonly (CargoDependencyKind | null)[],
  depTarget: string | null = null,
  importName = depName,
  depVersion = '0.1.0',
): CargoFeatureMetadataInput => ({
  packages: [pkg(appId, 'app'), pkg(depId, depName, depVersion)],
  workspace_members: [appId],
  resolve: {
    nodes: [
      {
        id: appId,
        deps: [
          {
            name: importName,
            pkg: depId,
            dep_kinds: kinds.map((kind) => ({ kind, target: depTarget })),
          },
        ],
      },
      { id: depId, deps: [] },
    ],
  },
});

const emptyMetadata = (
  appId: string,
  depId?: string,
  depName?: string,
): CargoFeatureMetadataInput => ({
  packages: depId && depName ? [pkg(appId, 'app'), pkg(depId, depName)] : [pkg(appId, 'app')],
  workspace_members: [appId],
  resolve: {
    nodes: [{ id: appId, deps: [] }, ...(depId ? [{ id: depId, deps: [] }] : [])],
  },
});

describe('cargo target kind promotion', () => {
  it('detects dev and build dependencies promoted to normal on a subset of targets', () => {
    const baseCommon: CargoFeatureMetadataInput = {
      packages: [pkg('a-b', 'app'), pkg('h-b', 'helper'), pkg('c-b', 'codegen')],
      workspace_members: ['a-b'],
      resolve: {
        nodes: [
          {
            id: 'a-b',
            deps: [
              {
                name: 'helper',
                pkg: 'h-b',
                dep_kinds: [{ kind: 'dev', target: 'cfg(unix)' }],
              },
              {
                name: 'codegen',
                pkg: 'c-b',
                dep_kinds: [{ kind: 'build', target: null }],
              },
            ],
          },
          { id: 'h-b', deps: [] },
          { id: 'c-b', deps: [] },
        ],
      },
    };

    const headLinux: CargoFeatureMetadataInput = {
      packages: [pkg('a-h', 'app'), pkg('h-h', 'helper'), pkg('c-h', 'codegen')],
      workspace_members: ['a-h'],
      resolve: {
        nodes: [
          {
            id: 'a-h',
            deps: [
              {
                name: 'helper',
                pkg: 'h-h',
                dep_kinds: [{ kind: null, target: 'cfg(target_os = "linux")' }],
              },
              {
                name: 'codegen',
                pkg: 'c-h',
                dep_kinds: [
                  { kind: 'build', target: null },
                  { kind: 'normal', target: 'cfg(target_os = "linux")' },
                ],
              },
            ],
          },
          { id: 'h-h', deps: [] },
          { id: 'c-h', deps: [] },
        ],
      },
    };

    const headMacos: CargoFeatureMetadataInput = {
      packages: [pkg('a-h', 'app'), pkg('h-h', 'helper'), pkg('c-h', 'codegen')],
      workspace_members: ['a-h'],
      resolve: {
        nodes: [
          {
            id: 'a-h',
            deps: [
              {
                name: 'helper',
                pkg: 'h-h',
                dep_kinds: [{ kind: 'dev', target: 'cfg(unix)' }],
              },
              {
                name: 'codegen',
                pkg: 'c-h',
                dep_kinds: [{ kind: 'build', target: null }],
              },
            ],
          },
          { id: 'h-h', deps: [] },
          { id: 'c-h', deps: [] },
        ],
      },
    };

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseCommon), obs(MACOS, baseCommon)],
      head: [obs(LINUX, headLinux), obs(MACOS, headMacos)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a-b', headPackageId: 'a-h' },
        { canonicalId: 'helper', basePackageId: 'h-b', headPackageId: 'h-h' },
        { canonicalId: 'codegen', basePackageId: 'c-b', headPackageId: 'c-h' },
      ],
    });

    expect(result).toEqual({
      adapterVersion: CARGO_TARGET_KIND_PROMOTION_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      targets: [MACOS, LINUX],
      diagnostics: [],
      promoted: [
        {
          from: 'app',
          to: 'codegen',
          affectedTargets: [LINUX],
          unchangedTargets: [MACOS],
          removedTargets: [],
          alreadyNormalTargets: [],
          baseTargets: [MACOS, LINUX],
          targetDetails: [
            { target: MACOS, baseKinds: ['build'], headKinds: ['build'] },
            { target: LINUX, baseKinds: ['build'], headKinds: ['build', 'normal'] },
          ],
          basePackageIds: { from: 'a-b', to: 'c-b' },
          headPackageIds: { from: 'a-h', to: 'c-h' },
        },
        {
          from: 'app',
          to: 'helper',
          affectedTargets: [LINUX],
          unchangedTargets: [MACOS],
          removedTargets: [],
          alreadyNormalTargets: [],
          baseTargets: [MACOS, LINUX],
          targetDetails: [
            { target: MACOS, baseKinds: ['dev'], headKinds: ['dev'] },
            { target: LINUX, baseKinds: ['dev'], headKinds: ['normal'] },
          ],
          basePackageIds: { from: 'a-b', to: 'h-b' },
          headPackageIds: { from: 'a-h', to: 'h-h' },
        },
      ],
    });
  });

  it('ignores genuinely new normal edges and edges already normal alongside dev', () => {
    const baseCommon: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('d', 'dual'), pkg('n', 'newdep')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              {
                name: 'dual',
                pkg: 'd',
                dep_kinds: [
                  { kind: 'dev', target: null },
                  { kind: 'normal', target: null },
                ],
              },
            ],
          },
          { id: 'd', deps: [] },
          { id: 'n', deps: [] },
        ],
      },
    };

    const headLinux: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('d', 'dual'), pkg('n', 'newdep')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              { name: 'dual', pkg: 'd', dep_kinds: [{ kind: 'normal', target: null }] },
              { name: 'newdep', pkg: 'n', dep_kinds: [{ kind: 'normal', target: null }] },
            ],
          },
          { id: 'd', deps: [] },
          { id: 'n', deps: [] },
        ],
      },
    };

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseCommon), obs(MACOS, baseCommon)],
      head: [obs(LINUX, headLinux), obs(MACOS, baseCommon)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'dual', basePackageId: 'd', headPackageId: 'd' },
        { canonicalId: 'newdep', basePackageId: 'n', headPackageId: 'n' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.promoted).toEqual([]);
  });

  it('ignores promotion that happens on every previously observed non-normal target', () => {
    const baseCommon = singleEdgeMetadata('a', 'h', 'helper', ['dev']);
    const headCommon = singleEdgeMetadata('a', 'h', 'helper', ['normal']);

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseCommon), obs(MACOS, baseCommon)],
      head: [obs(LINUX, headCommon), obs(MACOS, headCommon)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'helper', basePackageId: 'h', headPackageId: 'h' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.promoted).toEqual([]);
  });

  it('tracks alreadyNormalTargets when mixed across targets', () => {
    const baseLinux = singleEdgeMetadata('a', 'h', 'helper', ['dev']);
    const baseMacos = singleEdgeMetadata('a', 'h', 'helper', ['dev']);
    const baseWindows = singleEdgeMetadata('a', 'h', 'helper', ['dev', 'normal']);

    const headLinux = singleEdgeMetadata('a', 'h', 'helper', ['normal']);
    const headMacos = singleEdgeMetadata('a', 'h', 'helper', ['dev']);
    const headWindows = singleEdgeMetadata('a', 'h', 'helper', ['dev', 'normal']);

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS, WINDOWS],
      base: [obs(LINUX, baseLinux), obs(MACOS, baseMacos), obs(WINDOWS, baseWindows)],
      head: [obs(LINUX, headLinux), obs(MACOS, headMacos), obs(WINDOWS, headWindows)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'helper', basePackageId: 'h', headPackageId: 'h' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.promoted).toEqual([
      {
        from: 'app',
        to: 'helper',
        affectedTargets: [LINUX],
        unchangedTargets: [MACOS],
        removedTargets: [],
        alreadyNormalTargets: [WINDOWS],
        baseTargets: [MACOS, WINDOWS, LINUX],
        targetDetails: [
          { target: MACOS, baseKinds: ['dev'], headKinds: ['dev'] },
          { target: WINDOWS, baseKinds: ['dev', 'normal'], headKinds: ['dev', 'normal'] },
          { target: LINUX, baseKinds: ['dev'], headKinds: ['normal'] },
        ],
        basePackageIds: { from: 'a', to: 'h' },
        headPackageIds: { from: 'a', to: 'h' },
      },
    ]);
  });

  it('unifies renamed import aliases by canonical resolved package ID', () => {
    const baseLinux = singleEdgeMetadata('a-1', 'h-1', 'helper', ['dev'], null, 'old_alias');
    const baseMacos = singleEdgeMetadata('a-1', 'h-1', 'helper', ['dev'], null, 'old_alias');
    const headLinux = singleEdgeMetadata('a-2', 'h-2', 'helper', ['normal'], null, 'new_alias');
    const headMacos = singleEdgeMetadata('a-2', 'h-2', 'helper', ['dev'], null, 'new_alias');

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseLinux), obs(MACOS, baseMacos)],
      head: [obs(LINUX, headLinux), obs(MACOS, headMacos)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a-1', headPackageId: 'a-2' },
        { canonicalId: 'helper', basePackageId: 'h-1', headPackageId: 'h-2' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.promoted).toHaveLength(1);
    expect(result.promoted[0]?.from).toBe('app');
    expect(result.promoted[0]?.to).toBe('helper');
    expect(result.promoted[0]?.affectedTargets).toEqual([LINUX]);
    expect(result.promoted[0]?.unchangedTargets).toEqual([MACOS]);
  });

  it('tracks package version changes as unified when mapped and distinct when parallel', () => {
    // Version bump mapped to same canonical ID is unified
    const bumped = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [
        obs(LINUX, singleEdgeMetadata('a-b', 'h-01', 'helper', ['build'], null, 'helper', '0.1.0')),
        obs(MACOS, singleEdgeMetadata('a-b', 'h-01', 'helper', ['build'], null, 'helper', '0.1.0')),
      ],
      head: [
        obs(
          LINUX,
          singleEdgeMetadata('a-h', 'h-02', 'helper', ['normal'], null, 'helper', '0.2.0'),
        ),
        obs(MACOS, singleEdgeMetadata('a-h', 'h-02', 'helper', ['build'], null, 'helper', '0.2.0')),
      ],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a-b', headPackageId: 'a-h' },
        { canonicalId: 'helper', basePackageId: 'h-01', headPackageId: 'h-02' },
      ],
    });

    expect(bumped.status).toBe('compared');
    expect(bumped.promoted).toHaveLength(1);
    expect(bumped.promoted[0]?.to).toBe('helper');
    expect(bumped.promoted[0]?.basePackageIds).toEqual({ from: 'a-b', to: 'h-01' });
    expect(bumped.promoted[0]?.headPackageIds).toEqual({ from: 'a-h', to: 'h-02' });

    // Parallel versions mapped to distinct canonical IDs stay separate
    const baseParallel: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('r08', 'rand', '0.8.5'), pkg('r09', 'rand', '0.9.0')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              { name: 'rand_old', pkg: 'r08', dep_kinds: [{ kind: 'dev', target: null }] },
              { name: 'rand_new', pkg: 'r09', dep_kinds: [{ kind: 'dev', target: null }] },
            ],
          },
          { id: 'r08', deps: [] },
          { id: 'r09', deps: [] },
        ],
      },
    };
    const headLinuxParallel: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('r08', 'rand', '0.8.5'), pkg('r09', 'rand', '0.9.0')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              { name: 'rand_old', pkg: 'r08', dep_kinds: [{ kind: 'normal', target: null }] },
              { name: 'rand_new', pkg: 'r09', dep_kinds: [{ kind: 'dev', target: null }] },
            ],
          },
          { id: 'r08', deps: [] },
          { id: 'r09', deps: [] },
        ],
      },
    };

    const parallel = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseParallel), obs(MACOS, baseParallel)],
      head: [obs(LINUX, headLinuxParallel), obs(MACOS, baseParallel)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'rand@0.8.5', basePackageId: 'r08', headPackageId: 'r08' },
        { canonicalId: 'rand@0.9.0', basePackageId: 'r09', headPackageId: 'r09' },
      ],
    });

    expect(parallel.status).toBe('compared');
    expect(parallel.promoted).toHaveLength(1);
    expect(parallel.promoted[0]?.to).toBe('rand@0.8.5');
    expect(parallel.promoted[0]?.affectedTargets).toEqual([LINUX]);
    expect(parallel.promoted[0]?.unchangedTargets).toEqual([MACOS]);
  });

  it('produces identical deterministic output for reordered triples and never mutates input', () => {
    const baseCommon = singleEdgeMetadata('a', 'h', 'helper', ['dev']);
    const headLinux = singleEdgeMetadata('a', 'h', 'helper', ['normal']);
    const headMacos = singleEdgeMetadata('a', 'h', 'helper', ['dev']);

    const input: CargoTargetKindPromotionInput = {
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseCommon), obs(MACOS, baseCommon)],
      head: [obs(LINUX, headLinux), obs(MACOS, headMacos)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'helper', basePackageId: 'h', headPackageId: 'h' },
      ],
    };
    const snapshot = structuredClone(input);

    const first = detectCargoTargetKindPromotion(input);
    const second = detectCargoTargetKindPromotion({
      targets: [...input.targets].reverse(),
      base: [...input.base].reverse(),
      head: [...input.head].reverse(),
      correspondence: [...input.correspondence].reverse(),
    });

    expect(first.status).toBe('compared');
    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
  });

  it('reports explicit uncertainty for missing metadata and missing dep_kinds', () => {
    const resolveAbsentMeta: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app')],
      workspace_members: ['a'],
      resolve: null,
    };

    const absentResult = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, resolveAbsentMeta), obs(MACOS, emptyMetadata('a'))],
      head: [obs(LINUX, emptyMetadata('a')), obs(MACOS, emptyMetadata('a'))],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(absentResult.status).toBe('inconclusive');
    expect(absentResult.evidenceLevel).toBeNull();
    expect(absentResult.complete).toBe(false);
    expect(absentResult.promoted).toEqual([]);
    expect(absentResult.diagnostics).toEqual([
      { code: 'resolve_absent', side: 'base', target: LINUX },
    ]);

    const missingKindsMeta: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('h', 'helper')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [{ name: 'helper', pkg: 'h' }],
          },
          { id: 'h', deps: [] },
        ],
      },
    };

    const kindsResult = detectCargoTargetKindPromotion({
      targets: [LINUX],
      base: [obs(LINUX, missingKindsMeta)],
      head: [obs(LINUX, emptyMetadata('a', 'h', 'helper'))],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'helper', basePackageId: 'h', headPackageId: 'h' },
      ],
    });

    expect(kindsResult.status).toBe('inconclusive');
    expect(kindsResult.evidenceLevel).toBeNull();
    expect(kindsResult.complete).toBe(false);
    expect(kindsResult.diagnostics).toEqual([
      { code: 'missing_dep_kinds', side: 'base', target: LINUX, packageId: 'a' },
    ]);
  });

  it('refuses static_tool evidence on mismatched feature selections within or across targets', () => {
    const meta = emptyMetadata('a');

    const within = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, meta, { features: ['foo'] }), obs(MACOS, meta, { features: ['foo'] })],
      head: [
        obs(LINUX, meta, { features: ['bar'], noDefaultFeatures: true }),
        obs(MACOS, meta, { features: ['foo'] }),
      ],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(within.status).toBe('inconclusive');
    expect(within.evidenceLevel).toBeNull();
    expect(within.promoted).toEqual([]);
    expect(within.diagnostics).toEqual([
      { code: 'selection_mismatch', field: 'features', target: LINUX },
      { code: 'selection_mismatch', field: 'noDefaultFeatures', target: LINUX },
    ]);

    const across = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, meta, { features: ['a'] }), obs(MACOS, meta, { features: ['b'] })],
      head: [obs(LINUX, meta, { features: ['a'] }), obs(MACOS, meta, { features: ['b'] })],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(across.status).toBe('inconclusive');
    expect(across.evidenceLevel).toBeNull();
    expect(across.promoted).toEqual([]);
    expect(across.diagnostics).toEqual([
      { code: 'selection_mismatch', side: 'base', field: 'features', target: LINUX },
      { code: 'selection_mismatch', side: 'head', field: 'features', target: LINUX },
    ]);
  });

  it('reports unmatched observations with explicit uncertainty diagnostics', () => {
    const meta = emptyMetadata('a');

    const missing = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, meta), obs(MACOS, meta)],
      head: [obs(MACOS, meta)],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(missing.status).toBe('inconclusive');
    expect(missing.evidenceLevel).toBeNull();
    expect(missing.complete).toBe(false);
    expect(missing.diagnostics).toEqual([
      { code: 'missing_target_snapshot', side: 'head', target: LINUX },
    ]);

    const dupAndUnexpected = detectCargoTargetKindPromotion({
      targets: [LINUX],
      base: [obs(LINUX, meta), obs(LINUX, meta)],
      head: [obs(LINUX, meta), obs(WINDOWS, meta)],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(dupAndUnexpected.status).toBe('inconclusive');
    expect(dupAndUnexpected.evidenceLevel).toBeNull();
    expect(dupAndUnexpected.complete).toBe(false);
    expect(dupAndUnexpected.diagnostics).toEqual([
      { code: 'duplicate_target_snapshot', side: 'base', target: LINUX },
      { code: 'unexpected_target_snapshot', side: 'head', target: WINDOWS },
    ]);
  });

  it('preserves source provenance and never promotes synthetic or untrusted observations', () => {
    const baseCommon = singleEdgeMetadata('a', 'h', 'helper', ['dev']);
    const headLinux = singleEdgeMetadata('a', 'h', 'helper', ['normal']);
    const headMacos = singleEdgeMetadata('a', 'h', 'helper', ['dev']);

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [
        obs(LINUX, baseCommon, { source: 'synthetic', trusted: true }),
        obs(MACOS, baseCommon),
      ],
      head: [obs(LINUX, headLinux, { source: 'tool', trusted: false }), obs(MACOS, headMacos)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'helper', basePackageId: 'h', headPackageId: 'h' },
      ],
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evidenceLevel).toBeNull();
    expect(result.status).toBe('inconclusive');
    expect(result.promoted).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'non_tool_observation', side: 'base', target: LINUX },
      { code: 'untrusted_observation', side: 'head', target: LINUX },
    ]);
  });

  it('rejects ambiguous correspondence identities', () => {
    const meta = singleEdgeMetadata('a', 'h', 'helper', ['dev']);
    const correspondence: CargoPackageCorrespondence[] = [
      { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
      { canonicalId: 'helper-one', basePackageId: 'h', headPackageId: 'h' },
      { canonicalId: 'helper-two', basePackageId: 'h', headPackageId: 'h' },
    ];

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX],
      base: [obs(LINUX, meta)],
      head: [obs(LINUX, meta)],
      correspondence,
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.promoted).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'ambiguous_correspondence', side: 'base', target: LINUX, packageId: 'h' },
      { code: 'ambiguous_correspondence', side: 'head', target: LINUX, packageId: 'h' },
    ]);
  });

  it('returns output_limit_exceeded when promoted edges exceed the output bound', () => {
    const fromCount = 32;
    const toCount = 32; // 32 * 32 = 1024 > 1000
    const packages = [
      ...Array.from({ length: fromCount }, (_, i) => pkg(`f-${i}`, `from-${i}`)),
      ...Array.from({ length: toCount }, (_, i) => pkg(`t-${i}`, `to-${i}`)),
    ];
    const workspaceMembers = Array.from({ length: fromCount }, (_, i) => `f-${i}`);
    const buildNodes = (kind: CargoDependencyKind) => [
      ...Array.from({ length: fromCount }, (_, i) => ({
        id: `f-${i}`,
        deps: Array.from({ length: toCount }, (_, j) => ({
          name: `to_${j}`,
          pkg: `t-${j}`,
          dep_kinds: [{ kind, target: null }],
        })),
      })),
      ...Array.from({ length: toCount }, (_, j) => ({ id: `t-${j}`, deps: [] })),
    ];

    const devMeta: CargoFeatureMetadataInput = {
      packages,
      workspace_members: workspaceMembers,
      resolve: { nodes: buildNodes('dev') },
    };
    const normalMeta: CargoFeatureMetadataInput = {
      packages,
      workspace_members: workspaceMembers,
      resolve: { nodes: buildNodes('normal') },
    };
    const correspondence: CargoPackageCorrespondence[] = [
      ...Array.from({ length: fromCount }, (_, i) => ({
        canonicalId: `from-${i}`,
        basePackageId: `f-${i}`,
        headPackageId: `f-${i}`,
      })),
      ...Array.from({ length: toCount }, (_, j) => ({
        canonicalId: `to-${j}`,
        basePackageId: `t-${j}`,
        headPackageId: `t-${j}`,
      })),
    ];

    const result = detectCargoTargetKindPromotion({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, devMeta), obs(MACOS, devMeta)],
      head: [obs(LINUX, normalMeta), obs(MACOS, devMeta)],
      correspondence,
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.promoted).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'output_limit_exceeded' }]);
  });

  it('rejects malformed, sparse, empty-target, or oversized inputs with a fixed error', () => {
    const valid = obs(LINUX, emptyMetadata('a'));
    const invalidInputs: unknown[] = [
      null,
      'invalid',
      { targets: [], base: [valid], head: [valid], correspondence: [] },
      { targets: [''], base: [valid], head: [valid], correspondence: [] },
      { targets: new Array(1), base: [valid], head: [valid], correspondence: [] },
      {
        targets: Array.from({ length: 33 }, (_, i) => `target-${i}`),
        base: [],
        head: [],
        correspondence: [],
      },
      { targets: [LINUX], base: new Array(1), head: [valid], correspondence: [] },
      {
        targets: [LINUX],
        base: Array.from({ length: 33 }, () => valid),
        head: [valid],
        correspondence: [],
      },
    ];

    for (const candidate of invalidInputs) {
      expect(() =>
        detectCargoTargetKindPromotion(candidate as CargoTargetKindPromotionInput),
      ).toThrow('invalid cargo target kind promotion input');
    }
  });
});
