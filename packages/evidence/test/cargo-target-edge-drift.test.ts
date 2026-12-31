import { describe, expect, it } from 'vitest';
import type {
  CargoFeatureEdgeObservation,
  CargoFeatureMetadataInput,
  CargoFeatureSelection,
} from '../src/cargo-feature-edges.js';
import {
  CARGO_TARGET_EDGE_DRIFT_VERSION,
  detectCargoTargetEdgeDrift,
  type CargoTargetEdgeDriftInput,
} from '../src/cargo-target-edge-drift.js';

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
  depKind: 'normal' | 'dev' | 'build' | null = null,
  depTarget: string | null = null,
  importName = depName,
): CargoFeatureMetadataInput => ({
  packages: [pkg(appId, 'app'), pkg(depId, depName)],
  workspace_members: [appId],
  resolve: {
    nodes: [
      {
        id: appId,
        deps: [
          {
            name: importName,
            pkg: depId,
            dep_kinds: [{ kind: depKind, target: depTarget }],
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

describe('cargo target edge drift', () => {
  it('reports a Linux-only loss while keeping a globally removed edge separate', () => {
    const baseLinux = obs(LINUX, {
      packages: [pkg('a-b', 'app'), pkg('s-b', 'sys-net'), pkg('l-b', 'legacy')],
      workspace_members: ['a-b'],
      resolve: {
        nodes: [
          {
            id: 'a-b',
            deps: [
              {
                name: 'sys_net',
                pkg: 's-b',
                dep_kinds: [{ kind: null, target: 'cfg(unix)' }],
              },
              {
                name: 'legacy',
                pkg: 'l-b',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          { id: 's-b', deps: [] },
          { id: 'l-b', deps: [] },
        ],
      },
    });

    const baseMacos = obs(MACOS, {
      packages: [pkg('a-b', 'app'), pkg('s-b', 'sys-net'), pkg('l-b', 'legacy')],
      workspace_members: ['a-b'],
      resolve: {
        nodes: [
          {
            id: 'a-b',
            deps: [
              {
                name: 'sys_net',
                pkg: 's-b',
                dep_kinds: [{ kind: null, target: 'cfg(unix)' }],
              },
              {
                name: 'legacy',
                pkg: 'l-b',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          { id: 's-b', deps: [] },
          { id: 'l-b', deps: [] },
        ],
      },
    });

    const headLinux = obs(LINUX, emptyMetadata('a-h', 's-h', 'sys-net'));
    const headMacos = obs(
      MACOS,
      singleEdgeMetadata('a-h', 's-h', 'sys-net', null, 'cfg(target_os = "macos")'),
    );

    const result = detectCargoTargetEdgeDrift({
      targets: [LINUX, MACOS],
      base: [baseLinux, baseMacos],
      head: [headLinux, headMacos],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a-b', headPackageId: 'a-h' },
        { canonicalId: 'sys-net', basePackageId: 's-b', headPackageId: 's-h' },
        { canonicalId: 'legacy', basePackageId: 'l-b' },
      ],
    });

    expect(result).toEqual({
      adapterVersion: CARGO_TARGET_EDGE_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      targets: [MACOS, LINUX],
      diagnostics: [],
      shrunk: [
        {
          from: 'app',
          to: 'sys-net',
          kind: 'normal',
          baseTargets: [MACOS, LINUX],
          headTargets: [MACOS],
          retainedTargets: [MACOS],
          lostTargets: [LINUX],
          gainedTargets: [],
          basePackageIds: { from: 'a-b', to: 's-b' },
          headPackageIds: { from: 'a-h', to: 's-h' },
        },
      ],
      removed: [
        {
          from: 'app',
          to: 'legacy',
          kind: 'normal',
          baseTargets: [MACOS, LINUX],
          headTargets: [],
          retainedTargets: [],
          lostTargets: [MACOS, LINUX],
          gainedTargets: [],
          basePackageIds: { from: 'a-b', to: 'l-b' },
        },
      ],
    });
  });

  it('groups dev and build edges separately for the same dependency', () => {
    const baseCommon: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('h', 'helper')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              {
                name: 'helper',
                pkg: 'h',
                dep_kinds: [
                  { kind: 'dev', target: null },
                  { kind: 'build', target: null },
                ],
              },
            ],
          },
          { id: 'h', deps: [] },
        ],
      },
    };

    const headLinux: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('h', 'helper')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              {
                name: 'helper',
                pkg: 'h',
                dep_kinds: [{ kind: 'build', target: null }],
              },
            ],
          },
          { id: 'h', deps: [] },
        ],
      },
    };

    const headMacos: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('h', 'helper')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              {
                name: 'helper',
                pkg: 'h',
                dep_kinds: [{ kind: 'dev', target: null }],
              },
            ],
          },
          { id: 'h', deps: [] },
        ],
      },
    };

    const result = detectCargoTargetEdgeDrift({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseCommon), obs(MACOS, baseCommon)],
      head: [obs(LINUX, headLinux), obs(MACOS, headMacos)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'helper', basePackageId: 'h', headPackageId: 'h' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.removed).toEqual([]);
    expect(result.shrunk).toEqual([
      {
        from: 'app',
        to: 'helper',
        kind: 'build',
        baseTargets: [MACOS, LINUX],
        headTargets: [LINUX],
        retainedTargets: [LINUX],
        lostTargets: [MACOS],
        gainedTargets: [],
        basePackageIds: { from: 'a', to: 'h' },
        headPackageIds: { from: 'a', to: 'h' },
      },
      {
        from: 'app',
        to: 'helper',
        kind: 'dev',
        baseTargets: [MACOS, LINUX],
        headTargets: [MACOS],
        retainedTargets: [MACOS],
        lostTargets: [LINUX],
        gainedTargets: [],
        basePackageIds: { from: 'a', to: 'h' },
        headPackageIds: { from: 'a', to: 'h' },
      },
    ]);
  });

  it('unifies renamed imports by resolved package ID and reports no drift when targets match', () => {
    const baseLinux = obs(
      LINUX,
      singleEdgeMetadata('app-1', 'shared-1', 'shared', null, null, 'old_alias'),
    );
    const baseMacos = obs(
      MACOS,
      singleEdgeMetadata('app-1', 'shared-1', 'shared', null, null, 'old_alias'),
    );
    const headLinux = obs(
      LINUX,
      singleEdgeMetadata('app-2', 'shared-2', 'shared', null, null, 'new_alias'),
    );
    const headMacos = obs(
      MACOS,
      singleEdgeMetadata('app-2', 'shared-2', 'shared', null, null, 'new_alias'),
    );

    const result = detectCargoTargetEdgeDrift({
      targets: [LINUX, MACOS],
      base: [baseLinux, baseMacos],
      head: [headLinux, headMacos],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app-1', headPackageId: 'app-2' },
        { canonicalId: 'shared', basePackageId: 'shared-1', headPackageId: 'shared-2' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.shrunk).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it('keeps parallel versions of the same crate distinct', () => {
    const baseMeta: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('r08', 'rand', '0.8.5'), pkg('r09', 'rand', '0.9.0')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              { name: 'rand_old', pkg: 'r08', dep_kinds: [{ kind: null, target: null }] },
              { name: 'rand_new', pkg: 'r09', dep_kinds: [{ kind: null, target: null }] },
            ],
          },
          { id: 'r08', deps: [] },
          { id: 'r09', deps: [] },
        ],
      },
    };

    const headLinux: CargoFeatureMetadataInput = {
      packages: [pkg('a', 'app'), pkg('r08', 'rand', '0.8.5'), pkg('r09', 'rand', '0.9.0')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [{ name: 'rand_new', pkg: 'r09', dep_kinds: [{ kind: null, target: null }] }],
          },
          { id: 'r08', deps: [] },
          { id: 'r09', deps: [] },
        ],
      },
    };

    const result = detectCargoTargetEdgeDrift({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, baseMeta), obs(MACOS, baseMeta)],
      head: [obs(LINUX, headLinux), obs(MACOS, baseMeta)],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'rand@0.8.5', basePackageId: 'r08', headPackageId: 'r08' },
        { canonicalId: 'rand@0.9.0', basePackageId: 'r09', headPackageId: 'r09' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.removed).toEqual([]);
    expect(result.shrunk).toEqual([
      {
        from: 'app',
        to: 'rand@0.8.5',
        kind: 'normal',
        baseTargets: [MACOS, LINUX],
        headTargets: [MACOS],
        retainedTargets: [MACOS],
        lostTargets: [LINUX],
        gainedTargets: [],
        basePackageIds: { from: 'a', to: 'r08' },
        headPackageIds: { from: 'a', to: 'r08' },
      },
    ]);
  });

  it('refuses static_tool evidence on a feature selection mismatch within or across targets', () => {
    const meta = emptyMetadata('a');

    const withinTarget = detectCargoTargetEdgeDrift({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, meta, { features: [] }), obs(MACOS, meta, { features: [] })],
      head: [
        obs(LINUX, meta, { features: ['extra'], noDefaultFeatures: true }),
        obs(MACOS, meta, { features: [] }),
      ],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(withinTarget.status).toBe('inconclusive');
    expect(withinTarget.evidenceLevel).toBeNull();
    expect(withinTarget.complete).toBe(true);
    expect(withinTarget.shrunk).toEqual([]);
    expect(withinTarget.removed).toEqual([]);
    expect(withinTarget.diagnostics).toEqual([
      { code: 'selection_mismatch', field: 'features', target: LINUX },
      { code: 'selection_mismatch', field: 'noDefaultFeatures', target: LINUX },
    ]);

    const acrossTargets = detectCargoTargetEdgeDrift({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, meta, { features: ['alpha'] }), obs(MACOS, meta, { features: ['beta'] })],
      head: [obs(LINUX, meta, { features: ['alpha'] }), obs(MACOS, meta, { features: ['beta'] })],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(acrossTargets.status).toBe('inconclusive');
    expect(acrossTargets.evidenceLevel).toBeNull();
    expect(acrossTargets.complete).toBe(true);
    expect(acrossTargets.diagnostics).toEqual([
      { code: 'selection_mismatch', side: 'base', field: 'features', target: LINUX },
      { code: 'selection_mismatch', side: 'head', field: 'features', target: LINUX },
    ]);
  });

  it('refuses static_tool evidence when target snapshots are missing, duplicated, or unexpected', () => {
    const meta = emptyMetadata('a');

    const missing = detectCargoTargetEdgeDrift({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, meta), obs(MACOS, meta)],
      head: [obs(MACOS, meta)],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(missing.status).toBe('inconclusive');
    expect(missing.evidenceLevel).toBeNull();
    expect(missing.complete).toBe(false);
    expect(missing.shrunk).toEqual([]);
    expect(missing.removed).toEqual([]);
    expect(missing.diagnostics).toEqual([
      { code: 'missing_target_snapshot', side: 'head', target: LINUX },
    ]);

    const dupAndUnexpected = detectCargoTargetEdgeDrift({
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

  it('never emits static_tool evidence for untrusted or non-tool observations', () => {
    const meta = emptyMetadata('a');

    const result = detectCargoTargetEdgeDrift({
      targets: [LINUX],
      base: [obs(LINUX, meta, { source: 'synthetic', trusted: true })],
      head: [obs(LINUX, meta, { source: 'tool', trusted: false })],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.shrunk).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'non_tool_observation', side: 'base', target: LINUX },
      { code: 'untrusted_observation', side: 'head', target: LINUX },
    ]);
  });

  it('produces identical deterministic output for reordered graphs and never mutates input', () => {
    const baseLinux = obs(LINUX, singleEdgeMetadata('a', 's', 'sys-net', null, 'cfg(unix)'));
    const baseMacos = obs(MACOS, singleEdgeMetadata('a', 's', 'sys-net', null, 'cfg(unix)'));
    const headLinux = obs(LINUX, emptyMetadata('a', 's', 'sys-net'));
    const headMacos = obs(MACOS, singleEdgeMetadata('a', 's', 'sys-net', null, 'cfg(unix)'));

    const input: CargoTargetEdgeDriftInput = {
      targets: [LINUX, MACOS],
      base: [baseLinux, baseMacos],
      head: [headLinux, headMacos],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'sys-net', basePackageId: 's', headPackageId: 's' },
      ],
    };
    const snapshot = structuredClone(input);

    const first = detectCargoTargetEdgeDrift(input);
    const second = detectCargoTargetEdgeDrift({
      targets: [...input.targets].reverse(),
      base: [...input.base].reverse(),
      head: [...input.head].reverse(),
      correspondence: [...input.correspondence].reverse(),
    });

    expect(first.status).toBe('compared');
    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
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
      expect(() => detectCargoTargetEdgeDrift(candidate as CargoTargetEdgeDriftInput)).toThrow(
        'invalid cargo target edge drift input',
      );
    }
  });
});
