import { describe, expect, it } from 'vitest';
import {
  CARGO_FEATURE_EDGES_VERSION,
  compareCargoFeatureEdges,
  type CargoFeatureEdgeComparisonInput,
  type CargoFeatureMetadataInput,
  type CargoFeatureSelection,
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
) => ({
  source: overrides?.source ?? 'tool',
  trusted: overrides?.trusted ?? true,
  selection,
  metadata,
});

describe('cargo feature edges comparison', () => {
  it('distinguishes a newly enabled optional dependency from an edge present in both graphs', () => {
    const base = toolObs({
      packages: [
        pkg('base-app', 'app', '0.1.0', [
          { name: 'core', kind: null, optional: false, target: null },
          { name: 'metrics-opt', kind: null, optional: true, target: null },
        ]),
        pkg('base-core', 'core', '0.1.0'),
        pkg('base-metrics', 'metrics-opt', '0.3.0'),
      ],
      workspace_members: ['base-app', 'base-core'],
      resolve: {
        nodes: [
          {
            id: 'base-app',
            deps: [
              {
                name: 'core',
                pkg: 'base-core',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
            features: ['default'],
          },
          { id: 'base-core', deps: [], features: [] },
          { id: 'base-metrics', deps: [], features: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [
        pkg('head-app', 'app', '0.1.0', [
          { name: 'core', kind: null, optional: false, target: null },
          { name: 'metrics-opt', kind: null, optional: true, target: null },
        ]),
        pkg('head-core', 'core', '0.1.0'),
        pkg('head-metrics', 'metrics-opt', '0.3.0'),
      ],
      workspace_members: ['head-app', 'head-core'],
      resolve: {
        nodes: [
          {
            id: 'head-app',
            deps: [
              {
                name: 'core',
                pkg: 'head-core',
                dep_kinds: [{ kind: null, target: null }],
              },
              {
                name: 'metrics_opt',
                pkg: 'head-metrics',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
            features: ['default', 'metrics'],
          },
          { id: 'head-core', deps: [], features: [] },
          { id: 'head-metrics', deps: [], features: [] },
        ],
      },
    });

    const result = compareCargoFeatureEdges({
      base,
      head,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'base-app', headPackageId: 'head-app' },
        { canonicalId: 'core', basePackageId: 'base-core', headPackageId: 'head-core' },
        {
          canonicalId: 'metrics-opt-0.3',
          basePackageId: 'base-metrics',
          headPackageId: 'head-metrics',
        },
      ],
    });

    expect(result).toEqual({
      adapterVersion: CARGO_FEATURE_EDGES_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      diagnostics: [],
      edges: [
        {
          status: 'newly_enabled_optional',
          from: 'app',
          to: 'metrics-opt-0.3',
          kind: 'normal',
          target: null,
          optional: true,
          headPackageIds: { from: 'head-app', to: 'head-metrics' },
        },
        {
          status: 'present_in_both',
          from: 'app',
          to: 'core',
          kind: 'normal',
          target: null,
          optional: false,
          basePackageIds: { from: 'base-app', to: 'base-core' },
          headPackageIds: { from: 'head-app', to: 'head-core' },
        },
      ],
    });
  });

  it('keeps renamed imports unified by resolved package ID and preserves two versions of one crate', () => {
    const base = toolObs({
      packages: [
        pkg('app-1', 'app'),
        pkg('lib-shared', 'shared'),
        pkg('rand-08', 'rand', '0.8.5'),
        pkg('rand-09', 'rand', '0.9.0'),
      ],
      workspace_members: ['app-1', 'lib-shared'],
      resolve: {
        nodes: [
          {
            id: 'app-1',
            deps: [
              {
                name: 'shared_old_alias',
                pkg: 'lib-shared',
                dep_kinds: [{ kind: null, target: null }],
              },
              {
                name: 'rand',
                pkg: 'rand-08',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          {
            id: 'lib-shared',
            deps: [
              {
                name: 'rand',
                pkg: 'rand-09',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          { id: 'rand-08', deps: [] },
          { id: 'rand-09', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [
        pkg('app-2', 'app'),
        pkg('lib-shared-2', 'shared'),
        pkg('rand-08-h', 'rand', '0.8.5'),
        pkg('rand-09-h', 'rand', '0.9.0'),
      ],
      workspace_members: ['app-2', 'lib-shared-2'],
      resolve: {
        nodes: [
          {
            id: 'app-2',
            deps: [
              {
                name: 'shared_new_alias',
                pkg: 'lib-shared-2',
                dep_kinds: [{ kind: null, target: null }],
              },
              {
                name: 'rand',
                pkg: 'rand-08-h',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          {
            id: 'lib-shared-2',
            deps: [
              {
                name: 'rand',
                pkg: 'rand-09-h',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          { id: 'rand-08-h', deps: [] },
          { id: 'rand-09-h', deps: [] },
        ],
      },
    });

    const result = compareCargoFeatureEdges({
      base,
      head,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app-1', headPackageId: 'app-2' },
        { canonicalId: 'shared', basePackageId: 'lib-shared', headPackageId: 'lib-shared-2' },
        { canonicalId: 'rand@0.8.5', basePackageId: 'rand-08', headPackageId: 'rand-08-h' },
        { canonicalId: 'rand@0.9.0', basePackageId: 'rand-09', headPackageId: 'rand-09-h' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.edges).toEqual([
      {
        status: 'present_in_both',
        from: 'app',
        to: 'rand@0.8.5',
        kind: 'normal',
        target: null,
        optional: false,
        basePackageIds: { from: 'app-1', to: 'rand-08' },
        headPackageIds: { from: 'app-2', to: 'rand-08-h' },
      },
      {
        status: 'present_in_both',
        from: 'app',
        to: 'shared',
        kind: 'normal',
        target: null,
        optional: false,
        basePackageIds: { from: 'app-1', to: 'lib-shared' },
        headPackageIds: { from: 'app-2', to: 'lib-shared-2' },
      },
      {
        status: 'present_in_both',
        from: 'shared',
        to: 'rand@0.9.0',
        kind: 'normal',
        target: null,
        optional: false,
        basePackageIds: { from: 'lib-shared', to: 'rand-09' },
        headPackageIds: { from: 'lib-shared-2', to: 'rand-09-h' },
      },
    ]);
  });

  it('preserves dev-only edges, build edges, and target conditions distinctly', () => {
    const base = toolObs({
      packages: [pkg('a', 'app'), pkg('t', 'test-util'), pkg('u', 'unix-sys')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              {
                name: 'test_util',
                pkg: 't',
                dep_kinds: [{ kind: 'dev', target: null }],
              },
              {
                name: 'unix_sys',
                pkg: 'u',
                dep_kinds: [{ kind: 'build', target: 'cfg(unix)' }],
              },
            ],
          },
          { id: 't', deps: [] },
          { id: 'u', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [pkg('a', 'app'), pkg('t', 'test-util'), pkg('u', 'unix-sys')],
      workspace_members: ['a'],
      resolve: {
        nodes: [
          {
            id: 'a',
            deps: [
              {
                name: 'test_util',
                pkg: 't',
                dep_kinds: [{ kind: 'dev', target: null }],
              },
              {
                name: 'unix_sys',
                pkg: 'u',
                dep_kinds: [
                  { kind: 'build', target: 'cfg(unix)' },
                  { kind: null, target: 'cfg(target_os = "linux")' },
                ],
              },
            ],
          },
          { id: 't', deps: [] },
          { id: 'u', deps: [] },
        ],
      },
    });

    const result = compareCargoFeatureEdges({
      base,
      head,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'a', headPackageId: 'a' },
        { canonicalId: 'test-util', basePackageId: 't', headPackageId: 't' },
        { canonicalId: 'unix-sys', basePackageId: 'u', headPackageId: 'u' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.edges).toEqual([
      {
        status: 'added',
        from: 'app',
        to: 'unix-sys',
        kind: 'normal',
        target: 'cfg(target_os = "linux")',
        optional: false,
        headPackageIds: { from: 'a', to: 'u' },
      },
      {
        status: 'present_in_both',
        from: 'app',
        to: 'test-util',
        kind: 'dev',
        target: null,
        optional: false,
        basePackageIds: { from: 'a', to: 't' },
        headPackageIds: { from: 'a', to: 't' },
      },
      {
        status: 'present_in_both',
        from: 'app',
        to: 'unix-sys',
        kind: 'build',
        target: 'cfg(unix)',
        optional: false,
        basePackageIds: { from: 'a', to: 'u' },
        headPackageIds: { from: 'a', to: 'u' },
      },
    ]);
  });

  it('reports a version replacement as removed and added when canonical IDs remain distinct', () => {
    const base = toolObs({
      packages: [pkg('app-b', 'app'), pkg('serde-100', 'serde', '1.0.100')],
      workspace_members: ['app-b'],
      resolve: {
        nodes: [
          {
            id: 'app-b',
            deps: [
              {
                name: 'serde',
                pkg: 'serde-100',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          { id: 'serde-100', deps: [] },
        ],
      },
    });

    const head = toolObs({
      packages: [pkg('app-h', 'app'), pkg('serde-210', 'serde', '1.0.210')],
      workspace_members: ['app-h'],
      resolve: {
        nodes: [
          {
            id: 'app-h',
            deps: [
              {
                name: 'serde',
                pkg: 'serde-210',
                dep_kinds: [{ kind: null, target: null }],
              },
            ],
          },
          { id: 'serde-210', deps: [] },
        ],
      },
    });

    const result = compareCargoFeatureEdges({
      base,
      head,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app-b', headPackageId: 'app-h' },
        { canonicalId: 'serde@1.0.100', basePackageId: 'serde-100' },
        { canonicalId: 'serde@1.0.210', headPackageId: 'serde-210' },
      ],
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.edges).toEqual([
      {
        status: 'added',
        from: 'app',
        to: 'serde@1.0.210',
        kind: 'normal',
        target: null,
        optional: false,
        headPackageIds: { from: 'app-h', to: 'serde-210' },
      },
      {
        status: 'removed',
        from: 'app',
        to: 'serde@1.0.100',
        kind: 'normal',
        target: null,
        optional: false,
        basePackageIds: { from: 'app-b', to: 'serde-100' },
      },
    ]);
  });

  it('refuses static_tool evidence when default versus explicit features or targets mismatch', () => {
    const metadata: CargoFeatureMetadataInput = {
      packages: [pkg('app', 'app')],
      workspace_members: ['app'],
      resolve: { nodes: [{ id: 'app', deps: [] }] },
    };

    const result = compareCargoFeatureEdges({
      base: toolObs(metadata, {
        target: 'x86_64-unknown-linux-gnu',
        features: [],
        noDefaultFeatures: false,
        allFeatures: false,
      }),
      head: toolObs(metadata, {
        target: 'x86_64-unknown-linux-gnu',
        features: ['extra'],
        noDefaultFeatures: true,
        allFeatures: false,
      }),
      correspondence: [{ canonicalId: 'app', basePackageId: 'app', headPackageId: 'app' }],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.complete).toBe(true);
    expect(result.edges).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'selection_mismatch', field: 'features' },
      { code: 'selection_mismatch', field: 'noDefaultFeatures' },
    ]);
  });

  it('flags ambiguous correspondence without emitting static_tool evidence', () => {
    const base = toolObs({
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
            deps: [
              { name: 'rand', pkg: 'rand-08', dep_kinds: [{ kind: null, target: null }] },
              { name: 'rand9', pkg: 'rand-09', dep_kinds: [{ kind: null, target: null }] },
            ],
          },
          { id: 'rand-08', deps: [] },
          { id: 'rand-09', deps: [] },
        ],
      },
    });

    const result = compareCargoFeatureEdges({
      base,
      head: base,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app', headPackageId: 'app' },
        { canonicalId: 'rand', basePackageId: 'rand-08', headPackageId: 'rand-08' },
        { canonicalId: 'rand', basePackageId: 'rand-09', headPackageId: 'rand-09' },
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.edges).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'ambiguous_correspondence', side: 'base', canonicalId: 'rand' },
      { code: 'ambiguous_correspondence', side: 'head', canonicalId: 'rand' },
    ]);
  });

  it('flags incomplete graphs and missing dep_kinds without emitting static_tool evidence', () => {
    const incomplete = compareCargoFeatureEdges({
      base: toolObs({
        packages: [pkg('app', 'app')],
        workspace_members: ['app'],
        resolve: null,
      }),
      head: toolObs({
        packages: [pkg('app', 'app'), pkg('dep', 'dep')],
        workspace_members: ['app'],
        resolve: {
          nodes: [
            {
              id: 'app',
              deps: [{ name: 'dep', pkg: 'dep' }],
            },
            { id: 'dep', deps: [] },
          ],
        },
      }),
      correspondence: [
        { canonicalId: 'app', basePackageId: 'app', headPackageId: 'app' },
        { canonicalId: 'dep', headPackageId: 'dep' },
      ],
    });

    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.evidenceLevel).toBeNull();
    expect(incomplete.complete).toBe(false);
    expect(incomplete.edges).toEqual([]);
    expect(incomplete.diagnostics).toEqual([
      { code: 'missing_dep_kinds', side: 'head', packageId: 'app' },
      { code: 'resolve_absent', side: 'base' },
    ]);
  });

  it('never emits static_tool evidence for untrusted or non-tool observations', () => {
    const metadata: CargoFeatureMetadataInput = {
      packages: [pkg('app', 'app')],
      workspace_members: ['app'],
      resolve: { nodes: [{ id: 'app', deps: [] }] },
    };

    const result = compareCargoFeatureEdges({
      base: toolObs(metadata, DEFAULT_SELECTION, { source: 'model', trusted: true }),
      head: toolObs(metadata, DEFAULT_SELECTION, { source: 'tool', trusted: false }),
      correspondence: [{ canonicalId: 'app', basePackageId: 'app', headPackageId: 'app' }],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBeNull();
    expect(result.edges).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'non_tool_observation', side: 'base' },
      { code: 'untrusted_observation', side: 'head' },
    ]);
  });

  it('produces identical output regardless of input ordering and never mutates input', () => {
    const base = toolObs(
      {
        packages: [pkg('b', 'beta'), pkg('a', 'alpha')],
        workspace_members: ['b', 'a'],
        resolve: {
          nodes: [
            { id: 'b', deps: [] },
            {
              id: 'a',
              deps: [{ name: 'beta', pkg: 'b', dep_kinds: [{ kind: null, target: null }] }],
            },
          ],
        },
      },
      { ...DEFAULT_SELECTION, features: ['z', 'a', 'z'] },
    );

    const head = toolObs(
      {
        packages: [pkg('a', 'alpha'), pkg('b', 'beta')],
        workspace_members: ['a', 'b'],
        resolve: {
          nodes: [
            {
              id: 'a',
              deps: [{ name: 'beta', pkg: 'b', dep_kinds: [{ kind: null, target: null }] }],
            },
            { id: 'b', deps: [] },
          ],
        },
      },
      { ...DEFAULT_SELECTION, features: ['a', 'z'] },
    );

    const input: CargoFeatureEdgeComparisonInput = {
      base,
      head,
      correspondence: [
        { canonicalId: 'beta', basePackageId: 'b', headPackageId: 'b' },
        { canonicalId: 'alpha', basePackageId: 'a', headPackageId: 'a' },
      ],
    };
    const snapshot = structuredClone(input);

    const first = compareCargoFeatureEdges(input);
    const second = compareCargoFeatureEdges({
      base: input.base,
      head: input.head,
      correspondence: [...input.correspondence].reverse(),
    });

    expect(first.status).toBe('compared');
    expect(first.evidenceLevel).toBe('static_tool');
    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
  });

  it('rejects malformed, sparse, or oversized inputs with a fixed error message', () => {
    const valid = toolObs({
      packages: [pkg('a', 'alpha')],
      workspace_members: ['a'],
      resolve: { nodes: [{ id: 'a', deps: [] }] },
    });

    const invalidInputs: unknown[] = [
      null,
      'invalid',
      { base: valid, head: valid, correspondence: new Array(1) },
      {
        base: { ...valid, selection: { ...DEFAULT_SELECTION, target: '' } },
        head: valid,
        correspondence: [],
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
      {
        base: {
          ...valid,
          metadata: {
            packages: [pkg('a', 'alpha')],
            workspace_members: ['a'],
            resolve: {
              nodes: [
                {
                  id: 'a',
                  deps: [
                    {
                      name: 'bad',
                      pkg: 'a',
                      dep_kinds: [{ kind: 'unknown' as unknown as null, target: null }],
                    },
                  ],
                },
              ],
            },
          },
        },
        head: valid,
        correspondence: [{ canonicalId: 'alpha', basePackageId: 'a', headPackageId: 'a' }],
      },
    ];

    for (const candidate of invalidInputs) {
      expect(() => compareCargoFeatureEdges(candidate as CargoFeatureEdgeComparisonInput)).toThrow(
        'invalid cargo feature edge input',
      );
    }
  });
});
