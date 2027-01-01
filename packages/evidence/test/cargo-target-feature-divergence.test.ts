import { describe, expect, it } from 'vitest';
import type {
  CargoFeatureEdgeObservation,
  CargoFeatureMetadataInput,
  CargoFeatureSelection,
} from '../src/cargo-feature-edges.js';
import {
  CARGO_TARGET_FEATURE_DIVERGENCE_VERSION,
  detectCargoTargetFeatureDivergence,
  type CargoTargetFeatureDivergenceInput,
} from '../src/cargo-target-feature-divergence.js';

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

const singleDepMetadata = (options: {
  appId: string;
  depId: string;
  depName: string;
  depFeatures?: readonly string[];
  appFeatures?: readonly string[];
  importName?: string;
  depKind?: 'normal' | 'dev' | 'build' | null;
  depTarget?: string | null;
  includeDepFeatures?: boolean;
}): CargoFeatureMetadataInput => ({
  packages: [pkg(options.appId, 'app'), pkg(options.depId, options.depName)],
  workspace_members: [options.appId],
  resolve: {
    nodes: [
      {
        id: options.appId,
        deps: [
          {
            name: options.importName ?? options.depName,
            pkg: options.depId,
            dep_kinds: [{ kind: options.depKind ?? null, target: options.depTarget ?? null }],
          },
        ],
        features: options.appFeatures ?? ['default'],
      },
      {
        id: options.depId,
        deps: [],
        ...(options.includeDepFeatures === false ? {} : { features: options.depFeatures ?? [] }),
      },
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
    nodes: [
      { id: appId, deps: [], features: ['default'] },
      ...(depId ? [{ id: depId, deps: [], features: [] }] : []),
    ],
  },
});

describe('cargo target feature divergence', () => {
  it('detects equal feature counts with different names and keeps edge removal separate', () => {
    const makeBaseMeta = (appId: string, depId: string, legacyId: string) => ({
      packages: [pkg(appId, 'app'), pkg(depId, 'tls'), pkg(legacyId, 'legacy')],
      workspace_members: [appId],
      resolve: {
        nodes: [
          {
            id: appId,
            deps: [
              { name: 'tls', pkg: depId, dep_kinds: [{ kind: null, target: null }] },
              { name: 'legacy', pkg: legacyId, dep_kinds: [{ kind: null, target: null }] },
            ],
            features: ['default'],
          },
          { id: depId, deps: [], features: ['shared', 'std'] },
          { id: legacyId, deps: [], features: ['old'] },
        ],
      },
    });

    const baseLinux = obs(LINUX, makeBaseMeta('a-b', 't-b', 'l-b'));
    const baseMacos = obs(MACOS, makeBaseMeta('a-b', 't-b', 'l-b'));

    const headLinux = obs(
      LINUX,
      singleDepMetadata({
        appId: 'a-h',
        depId: 't-h',
        depName: 'tls',
        depFeatures: ['shared', 'openssl'],
      }),
    );
    const headMacos = obs(
      MACOS,
      singleDepMetadata({
        appId: 'a-h',
        depId: 't-h',
        depName: 'tls',
        depFeatures: ['shared', 'native-tls'],
      }),
    );

    const result = detectCargoTargetFeatureDivergence({
      targets: [LINUX, MACOS],
      base: [baseLinux, baseMacos],
      head: [headLinux, headMacos],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a-b', headPackageId: 'a-h' },
        { canonicalId: 'tls', basePackageId: 't-b', headPackageId: 't-h' },
        { canonicalId: 'legacy', basePackageId: 'l-b' },
      ],
    });

    expect(result).toEqual({
      adapterVersion: CARGO_TARGET_FEATURE_DIVERGENCE_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      targets: [MACOS, LINUX],
      diagnostics: [],
      diverged: [
        {
          from: 'app',
          to: 'tls',
          kind: 'normal',
          retainedTargets: [MACOS, LINUX],
          basePackageIds: { from: 'a-b', to: 't-b' },
          headPackageIds: { from: 'a-h', to: 't-h' },
          pairs: [
            {
              leftTarget: MACOS,
              rightTarget: LINUX,
              baseSharedFeatures: ['shared', 'std'],
              headLeftFeatures: ['native-tls', 'shared'],
              headRightFeatures: ['openssl', 'shared'],
              headLeftOnlyFeatures: ['native-tls'],
              headRightOnlyFeatures: ['openssl'],
            },
          ],
        },
      ],
      removed: [
        {
          from: 'app',
          to: 'legacy',
          kind: 'normal',
          baseTargets: [MACOS, LINUX],
          basePackageIds: { from: 'a-b', to: 'l-b' },
        },
      ],
    });
  });

  it('ignores an unchanged pre-existing split across targets', () => {
    const baseLinux = obs(
      LINUX,
      singleDepMetadata({
        appId: 'a',
        depId: 's',
        depName: 'sys',
        depFeatures: ['epoll'],
      }),
    );
    const baseMacos = obs(
      MACOS,
      singleDepMetadata({
        appId: 'a',
        depId: 's',
        depName: 'sys',
        depFeatures: ['kqueue'],
      }),
    );
    const headLinux = obs(
      LINUX,
      singleDepMetadata({
        appId: 'a',
        depId: 's',
        depName: 'sys',
        depFeatures: ['epoll'],
      }),
    );
    const headMacos = obs(
      MACOS,
      singleDepMetadata({
        appId: 'a',
        depId: 's',
        depName: 'sys',
        depFeatures: ['kqueue'],
      }),
    );

    const result = detectCargoTargetFeatureDivergence({
      targets: [LINUX, MACOS],
      base: [baseLinux, baseMacos],
      head: [headLinux, headMacos],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'sys', basePackageId: 's', headPackageId: 's' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diverged).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it('matches renamed package IDs and renamed import aliases via correspondence', () => {
    const baseLinux = obs(
      LINUX,
      singleDepMetadata({
        appId: 'app-v1',
        depId: 'http-v1',
        depName: 'http-client',
        importName: 'old_http',
        depFeatures: ['json'],
      }),
    );
    const baseMacos = obs(
      MACOS,
      singleDepMetadata({
        appId: 'app-v1',
        depId: 'http-v1',
        depName: 'http-client',
        importName: 'old_http',
        depFeatures: ['json'],
      }),
    );
    const headLinux = obs(
      LINUX,
      singleDepMetadata({
        appId: 'app-v2',
        depId: 'http-v2',
        depName: 'http-client',
        importName: 'new_http',
        depFeatures: ['json', 'gzip'],
      }),
    );
    const headMacos = obs(
      MACOS,
      singleDepMetadata({
        appId: 'app-v2',
        depId: 'http-v2',
        depName: 'http-client',
        importName: 'new_http',
        depFeatures: ['json'],
      }),
    );

    const result = detectCargoTargetFeatureDivergence({
      targets: [LINUX, MACOS],
      base: [baseLinux, baseMacos],
      head: [headLinux, headMacos],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app-v1', headPackageId: 'app-v2' },
        { canonicalId: 'http-client', basePackageId: 'http-v1', headPackageId: 'http-v2' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.removed).toEqual([]);
    expect(result.diverged).toEqual([
      {
        from: 'app',
        to: 'http-client',
        kind: 'normal',
        retainedTargets: [MACOS, LINUX],
        basePackageIds: { from: 'app-v1', to: 'http-v1' },
        headPackageIds: { from: 'app-v2', to: 'http-v2' },
        pairs: [
          {
            leftTarget: MACOS,
            rightTarget: LINUX,
            baseSharedFeatures: ['json'],
            headLeftFeatures: ['json'],
            headRightFeatures: ['gzip', 'json'],
            headLeftOnlyFeatures: [],
            headRightOnlyFeatures: ['gzip'],
          },
        ],
      },
    ]);
  });

  it('produces identical deterministic output across target order permutations without mutating input', () => {
    const baseCommon = (target: string) =>
      obs(
        target,
        singleDepMetadata({
          appId: 'a',
          depId: 'd',
          depName: 'driver',
          depFeatures: ['core'],
        }),
      );

    const input: CargoTargetFeatureDivergenceInput = {
      targets: [WINDOWS, LINUX, MACOS],
      base: [baseCommon(WINDOWS), baseCommon(LINUX), baseCommon(MACOS)],
      head: [
        obs(
          WINDOWS,
          singleDepMetadata({
            appId: 'a',
            depId: 'd',
            depName: 'driver',
            depFeatures: ['core', 'win'],
          }),
        ),
        obs(
          LINUX,
          singleDepMetadata({
            appId: 'a',
            depId: 'd',
            depName: 'driver',
            depFeatures: ['core', 'linux'],
          }),
        ),
        obs(
          MACOS,
          singleDepMetadata({
            appId: 'a',
            depId: 'd',
            depName: 'driver',
            depFeatures: ['core'],
          }),
        ),
      ],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'driver', basePackageId: 'd', headPackageId: 'd' },
      ],
    };
    const snapshot = structuredClone(input);

    const first = detectCargoTargetFeatureDivergence(input);
    const second = detectCargoTargetFeatureDivergence({
      targets: [...input.targets].reverse(),
      base: [...input.base].reverse(),
      head: [...input.head].reverse(),
      correspondence: [...input.correspondence].reverse(),
    });

    expect(first.status).toBe('compared');
    expect(first.diverged).toHaveLength(1);
    expect(first.diverged[0]?.pairs).toHaveLength(3);
    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
  });

  it('refuses conclusions on mismatched root selections within or across targets', () => {
    const meta = emptyMetadata('a');

    const withinTarget = detectCargoTargetFeatureDivergence({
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
    expect(withinTarget.diverged).toEqual([]);
    expect(withinTarget.removed).toEqual([]);
    expect(withinTarget.diagnostics).toEqual([
      { code: 'selection_mismatch', field: 'features', target: LINUX },
      { code: 'selection_mismatch', field: 'noDefaultFeatures', target: LINUX },
    ]);

    const acrossTargets = detectCargoTargetFeatureDivergence({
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

  it('refuses conclusions when target snapshots are missing, duplicated, or unexpected', () => {
    const meta = emptyMetadata('a');

    const missing = detectCargoTargetFeatureDivergence({
      targets: [LINUX, MACOS],
      base: [obs(LINUX, meta), obs(MACOS, meta)],
      head: [obs(MACOS, meta)],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(missing.status).toBe('inconclusive');
    expect(missing.evidenceLevel).toBeNull();
    expect(missing.complete).toBe(false);
    expect(missing.diverged).toEqual([]);
    expect(missing.removed).toEqual([]);
    expect(missing.diagnostics).toEqual([
      { code: 'missing_target_snapshot', side: 'head', target: LINUX },
    ]);

    const dupAndUnexpected = detectCargoTargetFeatureDivergence({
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

  it('refuses static_tool evidence when a retained dependency node omits features', () => {
    const baseLinux = obs(
      LINUX,
      singleDepMetadata({
        appId: 'a',
        depId: 'd',
        depName: 'dep',
        includeDepFeatures: false,
      }),
    );
    const baseMacos = obs(
      MACOS,
      singleDepMetadata({
        appId: 'a',
        depId: 'd',
        depName: 'dep',
        depFeatures: [],
      }),
    );
    const headLinux = obs(
      LINUX,
      singleDepMetadata({
        appId: 'a',
        depId: 'd',
        depName: 'dep',
        depFeatures: ['x'],
      }),
    );
    const headMacos = obs(
      MACOS,
      singleDepMetadata({
        appId: 'a',
        depId: 'd',
        depName: 'dep',
        depFeatures: [],
      }),
    );

    const result = detectCargoTargetFeatureDivergence({
      targets: [LINUX, MACOS],
      base: [baseLinux, baseMacos],
      head: [headLinux, headMacos],
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'dep', basePackageId: 'd', headPackageId: 'd' },
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.complete).toBe(false);
    expect(result.diverged).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'missing_node_features', side: 'base', target: LINUX, packageId: 'd' },
    ]);
  });

  it('never emits static_tool evidence for untrusted or non-tool observations', () => {
    const meta = emptyMetadata('a');

    const result = detectCargoTargetFeatureDivergence({
      targets: [LINUX],
      base: [obs(LINUX, meta, { source: 'synthetic', trusted: true })],
      head: [obs(LINUX, meta, { source: 'tool', trusted: false })],
      correspondence: [{ canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' }],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.diverged).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'non_tool_observation', side: 'base', target: LINUX },
      { code: 'untrusted_observation', side: 'head', target: LINUX },
    ]);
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
      {
        targets: [LINUX],
        base: [
          obs(LINUX, {
            packages: [pkg('a', 'app'), pkg('d', 'dep')],
            workspace_members: ['a'],
            resolve: {
              nodes: [
                {
                  id: 'a',
                  deps: [{ name: 'dep', pkg: 'd', dep_kinds: [{ kind: null, target: null }] }],
                },
                { id: 'd', deps: [], features: [''] },
              ],
            },
          }),
        ],
        head: [valid],
        correspondence: [
          { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
          { canonicalId: 'dep', basePackageId: 'd', headPackageId: 'a' },
        ],
      },
    ];

    for (const candidate of invalidInputs) {
      expect(() =>
        detectCargoTargetFeatureDivergence(candidate as CargoTargetFeatureDivergenceInput),
      ).toThrow('invalid cargo target feature divergence input');
    }
  });
});
