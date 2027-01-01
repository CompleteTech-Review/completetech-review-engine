import { describe, expect, it } from 'vitest';
import {
  CARGO_FEATURE_EDGE_ACTIVATION_VERSION,
  compareCargoFeatureEdgeActivation,
  type CargoFeatureEdgeActivationInput,
  type CargoFeatureProfileObservation,
  type CargoFeatureProfileSelection,
} from '../src/cargo-feature-edge-activation.js';
import type { CargoDependencyKind, CargoFeatureMetadataInput } from '../src/cargo-feature-edges.js';

const LINUX_TARGET = 'x86_64-unknown-linux-gnu';

const selection = (
  overrides?: Partial<CargoFeatureProfileSelection>,
): CargoFeatureProfileSelection => ({
  target: overrides?.target ?? LINUX_TARGET,
  features: overrides?.features ?? [],
  noDefaultFeatures: overrides?.noDefaultFeatures ?? false,
  allFeatures: overrides?.allFeatures ?? false,
  ...(overrides?.dependencyKinds !== undefined
    ? { dependencyKinds: overrides.dependencyKinds }
    : {}),
});

const pkg = (
  id: string,
  name: string,
  version: string | undefined = '0.1.0',
  dependencies?: CargoFeatureMetadataInput['packages'][number]['dependencies'],
) => ({
  id,
  name,
  ...(version !== undefined ? { version } : {}),
  ...(dependencies !== undefined ? { dependencies } : {}),
});

const dep = (
  depPkg: string,
  options?: {
    name?: string;
    optional?: boolean;
    dep_kinds?: readonly { kind?: CargoDependencyKind | null; target?: string | null }[];
  },
) => ({
  pkg: depPkg,
  ...(options?.name !== undefined ? { name: options.name } : {}),
  ...(options?.optional !== undefined ? { optional: options.optional } : {}),
  dep_kinds: options?.dep_kinds ?? [{ kind: null, target: null }],
});

const profile = (
  metadata: CargoFeatureMetadataInput,
  sel: CargoFeatureProfileSelection = selection(),
  overrides?: {
    source?: 'tool' | 'synthetic' | 'model' | 'unknown';
    trusted?: boolean;
  },
): CargoFeatureProfileObservation => ({
  source: overrides?.source ?? 'tool',
  trusted: overrides?.trusted ?? true,
  selection: sel,
  metadata,
});

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

describe('cargo feature edge activation', () => {
  it('explains a transitive optional branch and marks the first newly active edge', () => {
    const baseline = profile(
      {
        packages: [
          pkg('ws#app@0.1.0', 'app', '0.1.0'),
          pkg('ws#core@0.1.0', 'core', '0.1.0'),
          pkg('ws#mid@0.1.0', 'mid', '0.1.0', [
            { name: 'bridge', kind: null, optional: true, target: null },
          ]),
          pkg('ws#bridge@0.1.0', 'bridge', '0.1.0'),
          pkg('reg#leaf@2.0.0', 'leaf', '2.0.0'),
        ],
        workspace_members: ['ws#app@0.1.0', 'ws#core@0.1.0', 'ws#mid@0.1.0', 'ws#bridge@0.1.0'],
        resolve: {
          nodes: [
            { id: 'ws#app@0.1.0', deps: [dep('ws#core@0.1.0', { name: 'core' })] },
            { id: 'ws#core@0.1.0', deps: [dep('ws#mid@0.1.0', { name: 'mid' })] },
            { id: 'ws#mid@0.1.0', deps: [] },
            {
              id: 'ws#bridge@0.1.0',
              deps: [dep('reg#leaf@2.0.0', { name: 'leaf' })],
            },
            { id: 'reg#leaf@2.0.0', deps: [] },
          ],
        },
      },
      selection({ features: [] }),
    );

    const activated = profile(
      {
        packages: [
          pkg('ws#app@0.1.0', 'app', '0.1.0'),
          pkg('ws#core@0.1.0', 'core', '0.1.0'),
          pkg('ws#mid@0.1.0', 'mid', '0.1.0', [
            { name: 'bridge', kind: null, optional: true, target: null },
          ]),
          pkg('ws#bridge@0.1.0', 'bridge', '0.1.0'),
          pkg('reg#leaf@2.0.0', 'leaf', '2.0.0'),
          pkg('reg#deep@0.5.0', 'deep', '0.5.0'),
        ],
        workspace_members: ['ws#app@0.1.0', 'ws#core@0.1.0', 'ws#mid@0.1.0', 'ws#bridge@0.1.0'],
        resolve: {
          nodes: [
            { id: 'ws#app@0.1.0', deps: [dep('ws#core@0.1.0', { name: 'core' })] },
            { id: 'ws#core@0.1.0', deps: [dep('ws#mid@0.1.0', { name: 'mid' })] },
            {
              id: 'ws#mid@0.1.0',
              deps: [dep('ws#bridge@0.1.0', { name: 'bridge' })],
              features: ['tls'],
            },
            {
              id: 'ws#bridge@0.1.0',
              deps: [dep('reg#leaf@2.0.0', { name: 'leaf' })],
            },
            {
              id: 'reg#leaf@2.0.0',
              deps: [dep('reg#deep@0.5.0', { name: 'deep', optional: true })],
            },
            { id: 'reg#deep@0.5.0', deps: [] },
          ],
        },
      },
      selection({ features: ['tls'] }),
    );

    const result = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app@0.1.0',
      baseline,
      activated,
    });

    expect(result).toEqual({
      adapterVersion: CARGO_FEATURE_EDGE_ACTIVATION_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      rootPackageId: 'ws#app@0.1.0',
      maxNewlyReachable: 200,
      maxPathEdges: 32,
      truncated: false,
      totalNewlyReachableCount: 3,
      sourceAttribution: {
        baseline: { source: 'tool', trusted: true },
        activated: { source: 'tool', trusted: true },
      },
      profiles: {
        baseline: { complete: true, incompleteReasons: [] },
        activated: { complete: true, incompleteReasons: [] },
      },
      featureDiff: {
        target: LINUX_TARGET,
        dependencyKinds: ['normal'],
        baseline: {
          target: LINUX_TARGET,
          dependencyKinds: ['normal'],
          features: [],
          noDefaultFeatures: false,
          allFeatures: false,
        },
        activated: {
          target: LINUX_TARGET,
          dependencyKinds: ['normal'],
          features: ['tls'],
          noDefaultFeatures: false,
          allFeatures: false,
        },
        addedFeatures: ['tls'],
        removedFeatures: [],
        changedFlags: [{ kind: 'feature_added', feature: 'tls' }],
        attributionStatus: 'single_changed_flag',
        attributedFlag: { kind: 'feature_added', feature: 'tls' },
      },
      diagnostics: [],
      newlyReachable: [
        {
          packageId: 'reg#deep@0.5.0',
          name: 'deep',
          version: '0.5.0',
          pathLength: 5,
          pathTruncated: false,
          firstNewlyActiveEdgeIndex: 2,
          firstNewlyActiveEdge: {
            fromPackageId: 'ws#mid@0.1.0',
            fromName: 'mid',
            fromVersion: '0.1.0',
            toPackageId: 'ws#bridge@0.1.0',
            toName: 'bridge',
            toVersion: '0.1.0',
            kind: 'normal',
            target: null,
            dependencyName: 'bridge',
            optional: true,
            newlyActive: true,
            isFirstNewlyActive: true,
          },
          path: [
            {
              fromPackageId: 'ws#app@0.1.0',
              fromName: 'app',
              fromVersion: '0.1.0',
              toPackageId: 'ws#core@0.1.0',
              toName: 'core',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'core',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
            {
              fromPackageId: 'ws#core@0.1.0',
              fromName: 'core',
              fromVersion: '0.1.0',
              toPackageId: 'ws#mid@0.1.0',
              toName: 'mid',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'mid',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
            {
              fromPackageId: 'ws#mid@0.1.0',
              fromName: 'mid',
              fromVersion: '0.1.0',
              toPackageId: 'ws#bridge@0.1.0',
              toName: 'bridge',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'bridge',
              optional: true,
              newlyActive: true,
              isFirstNewlyActive: true,
            },
            {
              fromPackageId: 'ws#bridge@0.1.0',
              fromName: 'bridge',
              fromVersion: '0.1.0',
              toPackageId: 'reg#leaf@2.0.0',
              toName: 'leaf',
              toVersion: '2.0.0',
              kind: 'normal',
              target: null,
              dependencyName: 'leaf',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
            {
              fromPackageId: 'reg#leaf@2.0.0',
              fromName: 'leaf',
              fromVersion: '2.0.0',
              toPackageId: 'reg#deep@0.5.0',
              toName: 'deep',
              toVersion: '0.5.0',
              kind: 'normal',
              target: null,
              dependencyName: 'deep',
              optional: true,
              newlyActive: true,
              isFirstNewlyActive: false,
            },
          ],
        },
        {
          packageId: 'reg#leaf@2.0.0',
          name: 'leaf',
          version: '2.0.0',
          pathLength: 4,
          pathTruncated: false,
          firstNewlyActiveEdgeIndex: 2,
          firstNewlyActiveEdge: {
            fromPackageId: 'ws#mid@0.1.0',
            fromName: 'mid',
            fromVersion: '0.1.0',
            toPackageId: 'ws#bridge@0.1.0',
            toName: 'bridge',
            toVersion: '0.1.0',
            kind: 'normal',
            target: null,
            dependencyName: 'bridge',
            optional: true,
            newlyActive: true,
            isFirstNewlyActive: true,
          },
          path: [
            {
              fromPackageId: 'ws#app@0.1.0',
              fromName: 'app',
              fromVersion: '0.1.0',
              toPackageId: 'ws#core@0.1.0',
              toName: 'core',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'core',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
            {
              fromPackageId: 'ws#core@0.1.0',
              fromName: 'core',
              fromVersion: '0.1.0',
              toPackageId: 'ws#mid@0.1.0',
              toName: 'mid',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'mid',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
            {
              fromPackageId: 'ws#mid@0.1.0',
              fromName: 'mid',
              fromVersion: '0.1.0',
              toPackageId: 'ws#bridge@0.1.0',
              toName: 'bridge',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'bridge',
              optional: true,
              newlyActive: true,
              isFirstNewlyActive: true,
            },
            {
              fromPackageId: 'ws#bridge@0.1.0',
              fromName: 'bridge',
              fromVersion: '0.1.0',
              toPackageId: 'reg#leaf@2.0.0',
              toName: 'leaf',
              toVersion: '2.0.0',
              kind: 'normal',
              target: null,
              dependencyName: 'leaf',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
          ],
        },
        {
          packageId: 'ws#bridge@0.1.0',
          name: 'bridge',
          version: '0.1.0',
          pathLength: 3,
          pathTruncated: false,
          firstNewlyActiveEdgeIndex: 2,
          firstNewlyActiveEdge: {
            fromPackageId: 'ws#mid@0.1.0',
            fromName: 'mid',
            fromVersion: '0.1.0',
            toPackageId: 'ws#bridge@0.1.0',
            toName: 'bridge',
            toVersion: '0.1.0',
            kind: 'normal',
            target: null,
            dependencyName: 'bridge',
            optional: true,
            newlyActive: true,
            isFirstNewlyActive: true,
          },
          path: [
            {
              fromPackageId: 'ws#app@0.1.0',
              fromName: 'app',
              fromVersion: '0.1.0',
              toPackageId: 'ws#core@0.1.0',
              toName: 'core',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'core',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
            {
              fromPackageId: 'ws#core@0.1.0',
              fromName: 'core',
              fromVersion: '0.1.0',
              toPackageId: 'ws#mid@0.1.0',
              toName: 'mid',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'mid',
              optional: false,
              newlyActive: false,
              isFirstNewlyActive: false,
            },
            {
              fromPackageId: 'ws#mid@0.1.0',
              fromName: 'mid',
              fromVersion: '0.1.0',
              toPackageId: 'ws#bridge@0.1.0',
              toName: 'bridge',
              toVersion: '0.1.0',
              kind: 'normal',
              target: null,
              dependencyName: 'bridge',
              optional: true,
              newlyActive: true,
              isFirstNewlyActive: true,
            },
          ],
        },
      ],
    });
  });

  it('excludes diamond targets already reachable via an unchanged route and breaks ties deterministically', () => {
    const baseline = profile(
      {
        packages: [
          pkg('ws#app', 'app'),
          pkg('ws#left', 'left'),
          pkg('ws#right', 'right'),
          pkg('reg#shared', 'shared', '1.0.0'),
          pkg('ws#arm-a', 'arm-a'),
          pkg('ws#arm-b', 'arm-b'),
        ],
        workspace_members: ['ws#app', 'ws#left', 'ws#right', 'ws#arm-a', 'ws#arm-b'],
        resolve: {
          nodes: [
            {
              id: 'ws#app',
              deps: [
                dep('ws#left', { name: 'left' }),
                dep('ws#arm-b', { name: 'arm_b' }),
                dep('ws#arm-a', { name: 'arm_a' }),
              ],
            },
            { id: 'ws#left', deps: [dep('reg#shared', { name: 'shared' })] },
            { id: 'ws#right', deps: [dep('reg#shared', { name: 'shared' })] },
            { id: 'reg#shared', deps: [] },
            { id: 'ws#arm-a', deps: [] },
            { id: 'ws#arm-b', deps: [] },
          ],
        },
      },
      selection({ features: [] }),
    );

    const activated = profile(
      {
        packages: [
          pkg('ws#app', 'app'),
          pkg('ws#left', 'left'),
          pkg('ws#right', 'right'),
          pkg('reg#shared', 'shared', '1.0.0'),
          pkg('ws#arm-a', 'arm-a'),
          pkg('ws#arm-b', 'arm-b'),
          pkg('reg#right-only', 'right-only', '0.2.0'),
          pkg('reg#tied-leaf', 'tied-leaf', '0.3.0'),
        ],
        workspace_members: ['ws#app', 'ws#left', 'ws#right', 'ws#arm-a', 'ws#arm-b'],
        resolve: {
          nodes: [
            {
              id: 'ws#app',
              deps: [
                dep('ws#left', { name: 'left' }),
                dep('ws#right', { name: 'right', optional: true }),
                dep('ws#arm-b', { name: 'arm_b' }),
                dep('ws#arm-a', { name: 'arm_a' }),
              ],
            },
            { id: 'ws#left', deps: [dep('reg#shared', { name: 'shared' })] },
            {
              id: 'ws#right',
              deps: [
                dep('reg#shared', { name: 'shared' }),
                dep('reg#right-only', { name: 'right_only', optional: true }),
              ],
            },
            { id: 'reg#shared', deps: [] },
            { id: 'ws#arm-b', deps: [dep('reg#tied-leaf', { name: 'tied_leaf', optional: true })] },
            { id: 'ws#arm-a', deps: [dep('reg#tied-leaf', { name: 'tied_leaf', optional: true })] },
            { id: 'reg#right-only', deps: [] },
            { id: 'reg#tied-leaf', deps: [] },
          ],
        },
      },
      selection({ features: ['extra'] }),
    );

    const result = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline,
      activated,
    });

    expect(result.status).toBe('compared');
    expect(result.newlyReachable.map((item) => item.packageId)).toEqual([
      'reg#right-only',
      'reg#tied-leaf',
      'ws#right',
    ]);

    const tiedLeaf = result.newlyReachable.find((item) => item.packageId === 'reg#tied-leaf')!;
    expect(tiedLeaf.path.map((edge) => edge.toPackageId)).toEqual(['ws#arm-a', 'reg#tied-leaf']);
    expect(tiedLeaf.firstNewlyActiveEdgeIndex).toBe(1);
    expect(tiedLeaf.firstNewlyActiveEdge.fromPackageId).toBe('ws#arm-a');
  });

  it('tracks renamed optional dependencies while preserving target package IDs', () => {
    const baseline = profile(
      {
        packages: [
          pkg('ws#app', 'app', '0.1.0', [
            {
              name: 'telemetry-sdk',
              rename: 'otel-client',
              kind: null,
              optional: true,
              target: null,
            },
          ]),
        ],
        workspace_members: ['ws#app'],
        resolve: {
          nodes: [{ id: 'ws#app', deps: [] }],
        },
      },
      selection({ features: [] }),
    );

    const activated = profile(
      {
        packages: [
          pkg('ws#app', 'app', '0.1.0', [
            {
              name: 'telemetry-sdk',
              rename: 'otel-client',
              kind: null,
              optional: true,
              target: null,
            },
          ]),
          pkg('reg#telemetry-sdk@0.4.0', 'telemetry-sdk', '0.4.0'),
        ],
        workspace_members: ['ws#app'],
        resolve: {
          nodes: [
            {
              id: 'ws#app',
              deps: [dep('reg#telemetry-sdk@0.4.0', { name: 'otel_client' })],
            },
            { id: 'reg#telemetry-sdk@0.4.0', deps: [] },
          ],
        },
      },
      selection({ features: ['otel'] }),
    );

    const result = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline,
      activated,
    });

    expect(result.status).toBe('compared');
    expect(result.newlyReachable).toHaveLength(1);
    const entry = result.newlyReachable[0]!;
    expect(entry.packageId).toBe('reg#telemetry-sdk@0.4.0');
    expect(entry.name).toBe('telemetry-sdk');
    expect(entry.version).toBe('0.4.0');
    expect(entry.firstNewlyActiveEdge).toEqual({
      fromPackageId: 'ws#app',
      fromName: 'app',
      fromVersion: '0.1.0',
      toPackageId: 'reg#telemetry-sdk@0.4.0',
      toName: 'telemetry-sdk',
      toVersion: '0.4.0',
      kind: 'normal',
      target: null,
      dependencyName: 'otel_client',
      optional: true,
      newlyActive: true,
      isFirstNewlyActive: true,
    });
  });

  it('preserves distinct package IDs across duplicate crate names and identical versions', () => {
    const baseline = profile(
      {
        packages: [
          pkg('ws#app', 'app', '0.1.0'),
          pkg('reg#shared@1.0.0', 'shared', '1.0.0'),
          pkg('reg#hashbrown@0.14.0', 'hashbrown', '0.14.0'),
        ],
        workspace_members: ['ws#app'],
        resolve: {
          nodes: [
            {
              id: 'ws#app',
              deps: [
                dep('reg#shared@1.0.0', { name: 'shared' }),
                dep('reg#hashbrown@0.14.0', { name: 'hashbrown' }),
              ],
            },
            { id: 'reg#shared@1.0.0', deps: [] },
            { id: 'reg#hashbrown@0.14.0', deps: [] },
          ],
        },
      },
      selection({ features: [] }),
    );

    const activated = profile(
      {
        packages: [
          pkg('ws#app', 'app', '0.1.0'),
          pkg('reg#app@0.1.0', 'app', '0.1.0'),
          pkg('reg#shared@1.0.0', 'shared', '1.0.0'),
          pkg('git+fork#shared@1.0.0', 'shared', '1.0.0'),
          pkg('reg#hashbrown@0.14.0', 'hashbrown', '0.14.0'),
          pkg('reg#hashbrown@0.15.0', 'hashbrown', '0.15.0'),
        ],
        workspace_members: ['ws#app'],
        resolve: {
          nodes: [
            {
              id: 'ws#app',
              deps: [
                dep('reg#app@0.1.0', { name: 'ext_app', optional: true }),
                dep('reg#shared@1.0.0', { name: 'shared' }),
                dep('git+fork#shared@1.0.0', { name: 'shared_fork', optional: true }),
                dep('reg#hashbrown@0.14.0', { name: 'hashbrown' }),
                dep('reg#hashbrown@0.15.0', { name: 'hashbrown_v15', optional: true }),
              ],
            },
            { id: 'reg#app@0.1.0', deps: [] },
            { id: 'reg#shared@1.0.0', deps: [] },
            { id: 'git+fork#shared@1.0.0', deps: [] },
            { id: 'reg#hashbrown@0.14.0', deps: [] },
            { id: 'reg#hashbrown@0.15.0', deps: [] },
          ],
        },
      },
      selection({ features: ['forked'] }),
    );

    const result = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline,
      activated,
    });

    expect(result.status).toBe('compared');
    expect(
      result.newlyReachable.map((item) => ({
        packageId: item.packageId,
        name: item.name,
        version: item.version,
      })),
    ).toEqual([
      { packageId: 'git+fork#shared@1.0.0', name: 'shared', version: '1.0.0' },
      { packageId: 'reg#app@0.1.0', name: 'app', version: '0.1.0' },
      { packageId: 'reg#hashbrown@0.15.0', name: 'hashbrown', version: '0.15.0' },
    ]);
  });

  it('handles cycles and self-loops deterministically without infinite loops', () => {
    const baseline = profile(
      {
        packages: [pkg('ws#app', 'app'), pkg('ws#core', 'core')],
        workspace_members: ['ws#app', 'ws#core'],
        resolve: {
          nodes: [
            { id: 'ws#app', deps: [dep('ws#core', { name: 'core' })] },
            { id: 'ws#core', deps: [dep('ws#app', { name: 'app' })] },
          ],
        },
      },
      selection({ features: [], dependencyKinds: ['normal', 'dev'] }),
    );

    const activated = profile(
      {
        packages: [
          pkg('ws#app', 'app'),
          pkg('ws#core', 'core'),
          pkg('reg#cyc-a', 'cyc-a', '1.0.0'),
          pkg('reg#cyc-b', 'cyc-b', '1.0.0'),
        ],
        workspace_members: ['ws#app', 'ws#core'],
        resolve: {
          nodes: [
            { id: 'ws#app', deps: [dep('ws#core', { name: 'core' })] },
            {
              id: 'ws#core',
              deps: [
                dep('ws#app', { name: 'app' }),
                dep('reg#cyc-a', { name: 'cyc_a', optional: true }),
              ],
            },
            {
              id: 'reg#cyc-a',
              deps: [dep('reg#cyc-b', { name: 'cyc_b' })],
            },
            {
              id: 'reg#cyc-b',
              deps: [
                dep('reg#cyc-a', { name: 'cyc_a', dep_kinds: [{ kind: 'dev', target: null }] }),
                dep('reg#cyc-b', { name: 'self_loop' }),
              ],
            },
          ],
        },
      },
      selection({ features: ['loop'], dependencyKinds: ['dev', 'normal'] }),
    );

    const result = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline,
      activated,
    });

    expect(result.status).toBe('compared');
    expect(
      result.newlyReachable.map((item) => ({
        packageId: item.packageId,
        hops: item.path.map((e) => e.toPackageId),
        firstIdx: item.firstNewlyActiveEdgeIndex,
      })),
    ).toEqual([
      { packageId: 'reg#cyc-a', hops: ['ws#core', 'reg#cyc-a'], firstIdx: 1 },
      { packageId: 'reg#cyc-b', hops: ['ws#core', 'reg#cyc-a', 'reg#cyc-b'], firstIdx: 1 },
    ]);
  });

  it('requires matched targets and matched dependency kinds and filters traversal by dependency kind', () => {
    const baseMeta: CargoFeatureMetadataInput = {
      packages: [pkg('ws#app', 'app'), pkg('reg#helper', 'helper', '1.0.0')],
      workspace_members: ['ws#app'],
      resolve: {
        nodes: [
          {
            id: 'ws#app',
            deps: [
              dep('reg#helper', {
                name: 'helper',
                dep_kinds: [{ kind: 'dev', target: null }],
              }),
            ],
          },
          { id: 'reg#helper', deps: [] },
        ],
      },
    };
    const actMeta: CargoFeatureMetadataInput = {
      packages: [pkg('ws#app', 'app'), pkg('reg#helper', 'helper', '1.0.0')],
      workspace_members: ['ws#app'],
      resolve: {
        nodes: [
          {
            id: 'ws#app',
            deps: [
              dep('reg#helper', {
                name: 'helper',
                optional: true,
                dep_kinds: [
                  { kind: 'dev', target: null },
                  { kind: 'normal', target: null },
                ],
              }),
            ],
          },
          { id: 'reg#helper', deps: [] },
        ],
      },
    };

    const targetMismatch = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(baseMeta, selection({ target: 'x86_64-unknown-linux-gnu' })),
      activated: profile(
        actMeta,
        selection({ target: 'aarch64-apple-darwin', features: ['runtime-helper'] }),
      ),
    });

    expect(targetMismatch.status).toBe('inconclusive');
    expect(targetMismatch.evidenceLevel).toBeNull();
    expect(targetMismatch.complete).toBe(true);
    expect(targetMismatch.diagnostics).toEqual([{ code: 'target_mismatch' }]);
    expect(targetMismatch.featureDiff.target).toBeNull();
    expect(targetMismatch.newlyReachable).toEqual([]);

    const kindsMismatch = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(baseMeta, selection({ dependencyKinds: ['normal'] })),
      activated: profile(
        actMeta,
        selection({ features: ['runtime-helper'], dependencyKinds: ['normal', 'dev'] }),
      ),
    });

    expect(kindsMismatch.status).toBe('inconclusive');
    expect(kindsMismatch.evidenceLevel).toBeNull();
    expect(kindsMismatch.diagnostics).toEqual([{ code: 'dependency_kinds_mismatch' }]);
    expect(kindsMismatch.featureDiff.dependencyKinds).toBeNull();
    expect(kindsMismatch.newlyReachable).toEqual([]);

    // Under ['normal'], dev edge in baseline does not make helper reachable; normal edge in activated does.
    const normalOnly = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(baseMeta, selection({ dependencyKinds: ['normal'] })),
      activated: profile(
        actMeta,
        selection({ features: ['runtime-helper'], dependencyKinds: ['normal'] }),
      ),
    });
    expect(normalOnly.status).toBe('compared');
    expect(normalOnly.newlyReachable.map((item) => item.packageId)).toEqual(['reg#helper']);

    // Under ['normal', 'dev'], helper was already reachable via dev in baseline.
    const normalAndDev = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(baseMeta, selection({ dependencyKinds: ['normal', 'dev'] })),
      activated: profile(
        actMeta,
        selection({ features: ['runtime-helper'], dependencyKinds: ['dev', 'normal'] }),
      ),
    });
    expect(normalAndDev.status).toBe('compared');
    expect(normalAndDev.newlyReachable).toEqual([]);
  });

  it('prefers an unchanged parallel edge over a newly active parallel edge on the same hop', () => {
    const baseline = profile(
      {
        packages: [pkg('ws#app', 'app'), pkg('ws#core', 'core')],
        workspace_members: ['ws#app', 'ws#core'],
        resolve: {
          nodes: [
            {
              id: 'ws#app',
              deps: [
                dep('ws#core', {
                  name: 'core',
                  dep_kinds: [{ kind: 'normal', target: null }],
                }),
              ],
            },
            { id: 'ws#core', deps: [] },
          ],
        },
      },
      selection({ features: [], dependencyKinds: ['normal', 'build'] }),
    );

    const activated = profile(
      {
        packages: [pkg('ws#app', 'app'), pkg('ws#core', 'core'), pkg('reg#opt', 'opt', '1.0.0')],
        workspace_members: ['ws#app', 'ws#core'],
        resolve: {
          nodes: [
            {
              id: 'ws#app',
              deps: [
                dep('ws#core', {
                  name: 'core',
                  dep_kinds: [
                    { kind: 'build', target: null },
                    { kind: 'normal', target: null },
                  ],
                }),
              ],
            },
            {
              id: 'ws#core',
              deps: [dep('reg#opt', { name: 'opt', optional: true })],
            },
            { id: 'reg#opt', deps: [] },
          ],
        },
      },
      selection({ features: ['opt'], dependencyKinds: ['normal', 'build'] }),
    );

    const result = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline,
      activated,
    });

    expect(result.status).toBe('compared');
    expect(result.newlyReachable).toHaveLength(1);
    const entry = result.newlyReachable[0]!;
    expect(entry.path[0]?.kind).toBe('normal');
    expect(entry.path[0]?.newlyActive).toBe(false);
    expect(entry.firstNewlyActiveEdgeIndex).toBe(1);
    expect(entry.firstNewlyActiveEdge.fromPackageId).toBe('ws#core');
    expect(entry.firstNewlyActiveEdge.toPackageId).toBe('reg#opt');
  });

  it('reports incomplete baseline and activated profiles separately', () => {
    const completeMeta: CargoFeatureMetadataInput = {
      packages: [pkg('ws#app', 'app')],
      workspace_members: ['ws#app'],
      resolve: { nodes: [{ id: 'ws#app', deps: [] }] },
    };

    const baselineResolveAbsent = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile({
        packages: [pkg('ws#app', 'app')],
        workspace_members: ['ws#app'],
        resolve: null,
      }),
      activated: profile(completeMeta, selection({ features: ['tls'] })),
    });

    expect(baselineResolveAbsent.status).toBe('inconclusive');
    expect(baselineResolveAbsent.evidenceLevel).toBeNull();
    expect(baselineResolveAbsent.complete).toBe(false);
    expect(baselineResolveAbsent.profiles).toEqual({
      baseline: { complete: false, incompleteReasons: ['resolve_absent'] },
      activated: { complete: true, incompleteReasons: [] },
    });
    expect(baselineResolveAbsent.diagnostics).toEqual([
      { code: 'resolve_absent', profile: 'baseline' },
    ]);

    const bothIncompleteDifferentReasons = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile({
        packages: [pkg('ws#app', 'app'), pkg('ws#member', 'member')],
        workspace_members: ['ws#app', 'ws#member'],
        resolve: {
          nodes: [{ id: 'ws#app', deps: [dep('reg#missing-pkg', { name: 'missing_pkg' })] }],
        },
      }),
      activated: profile(
        {
          packages: [pkg('ws#app', 'app'), pkg('ws#member', 'member'), pkg('reg#orphan', 'orphan')],
          workspace_members: ['ws#app', 'ws#member'],
          resolve: {
            nodes: [
              { id: 'ws#app', dependencies: ['reg#orphan'] },
              { id: 'ws#member', deps: [] },
            ],
          },
        },
        selection({ features: ['tls'] }),
      ),
    });

    expect(bothIncompleteDifferentReasons.status).toBe('inconclusive');
    expect(bothIncompleteDifferentReasons.complete).toBe(false);
    expect(bothIncompleteDifferentReasons.profiles).toEqual({
      baseline: {
        complete: false,
        incompleteReasons: [
          'missing_dependency_node',
          'missing_member_node',
          'unresolved_package_ref',
        ],
      },
      activated: {
        complete: false,
        incompleteReasons: ['missing_dep_kinds', 'missing_dependency_node'],
      },
    });
  });

  it('reports unknown root package and missing root node per profile', () => {
    const unknownRoot = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#missing',
      baseline: profile({
        packages: [pkg('ws#app', 'app')],
        workspace_members: ['ws#app'],
        resolve: { nodes: [{ id: 'ws#app', deps: [] }] },
      }),
      activated: profile(
        {
          packages: [pkg('ws#app', 'app'), pkg('ws#missing', 'missing')],
          workspace_members: ['ws#app'],
          resolve: { nodes: [{ id: 'ws#app', deps: [] }] },
        },
        selection({ features: ['x'] }),
      ),
    });

    expect(unknownRoot.status).toBe('inconclusive');
    expect(unknownRoot.profiles).toEqual({
      baseline: { complete: false, incompleteReasons: ['unknown_root_package'] },
      activated: { complete: false, incompleteReasons: ['missing_root_node'] },
    });
  });

  it('refuses to attribute causation to an individual flag when multiple feature flags changed', () => {
    const metaBase: CargoFeatureMetadataInput = {
      packages: [pkg('ws#app', 'app')],
      workspace_members: ['ws#app'],
      resolve: { nodes: [{ id: 'ws#app', deps: [] }] },
    };
    const metaAct: CargoFeatureMetadataInput = {
      packages: [pkg('ws#app', 'app'), pkg('reg#tls', 'tls', '1.0.0')],
      workspace_members: ['ws#app'],
      resolve: {
        nodes: [
          { id: 'ws#app', deps: [dep('reg#tls', { name: 'tls', optional: true })] },
          { id: 'reg#tls', deps: [] },
        ],
      },
    };

    const twoAdded = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(metaBase, selection({ features: [] })),
      activated: profile(metaAct, selection({ features: ['tls', 'metrics'] })),
    });
    expect(twoAdded.status).toBe('compared');
    expect(twoAdded.featureDiff.attributionStatus).toBe('ambiguous_multiple_flags');
    expect(twoAdded.featureDiff.attributedFlag).toBeNull();
    expect(twoAdded.featureDiff.changedFlags).toEqual([
      { kind: 'feature_added', feature: 'metrics' },
      { kind: 'feature_added', feature: 'tls' },
    ]);

    const defaultAndFeature = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(metaBase, selection({ features: [], noDefaultFeatures: false })),
      activated: profile(metaAct, selection({ features: ['tls'], noDefaultFeatures: true })),
    });
    expect(defaultAndFeature.featureDiff.attributionStatus).toBe('ambiguous_multiple_flags');
    expect(defaultAndFeature.featureDiff.attributedFlag).toBeNull();
    expect(defaultAndFeature.featureDiff.changedFlags).toEqual([
      { kind: 'feature_added', feature: 'tls' },
      { kind: 'no_default_features', baseline: false, activated: true },
    ]);

    const removedAndAdded = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(metaBase, selection({ features: ['alpha'] })),
      activated: profile(metaAct, selection({ features: ['beta'] })),
    });
    expect(removedAndAdded.featureDiff.attributionStatus).toBe('ambiguous_multiple_flags');
    expect(removedAndAdded.featureDiff.attributedFlag).toBeNull();
    expect(removedAndAdded.featureDiff.addedFeatures).toEqual(['beta']);
    expect(removedAndAdded.featureDiff.removedFeatures).toEqual(['alpha']);

    const allAndFeature = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(metaBase, selection({ features: [], allFeatures: false })),
      activated: profile(metaAct, selection({ features: ['tls'], allFeatures: true })),
    });
    expect(allAndFeature.featureDiff.attributionStatus).toBe('ambiguous_multiple_flags');
    expect(allAndFeature.featureDiff.attributedFlag).toBeNull();

    const duplicateSingleFlag = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(metaBase, selection({ features: [] })),
      activated: profile(metaAct, selection({ features: ['tls', 'tls'] })),
    });
    expect(duplicateSingleFlag.featureDiff.attributionStatus).toBe('single_changed_flag');
    expect(duplicateSingleFlag.featureDiff.attributedFlag).toEqual({
      kind: 'feature_added',
      feature: 'tls',
    });

    const noFlagChange = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(metaBase, selection({ features: ['alpha'] })),
      activated: profile(metaBase, selection({ features: ['alpha'] })),
    });
    expect(noFlagChange.status).toBe('compared');
    expect(noFlagChange.featureDiff.attributionStatus).toBe('none');
    expect(noFlagChange.featureDiff.attributedFlag).toBeNull();
    expect(noFlagChange.newlyReachable).toEqual([]);
  });

  it('rejects workspace revision mismatches, package identity drift, and non-tool or untrusted provenance', () => {
    const baseMeta: CargoFeatureMetadataInput = {
      packages: [pkg('ws#app', 'app', '0.1.0'), pkg('ws#lib', 'lib', '0.1.0')],
      workspace_members: ['ws#app', 'ws#lib'],
      resolve: {
        nodes: [
          { id: 'ws#app', deps: [dep('ws#lib', { name: 'lib' })] },
          { id: 'ws#lib', deps: [] },
        ],
      },
    };

    const memberMismatch = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(baseMeta),
      activated: profile(
        {
          packages: [pkg('ws#app', 'app', '0.1.0')],
          workspace_members: ['ws#app'],
          resolve: { nodes: [{ id: 'ws#app', deps: [] }] },
        },
        selection({ features: ['x'] }),
      ),
    });
    expect(memberMismatch.status).toBe('inconclusive');
    expect(memberMismatch.evidenceLevel).toBeNull();
    expect(memberMismatch.diagnostics).toEqual([
      { code: 'workspace_revision_mismatch', profile: 'baseline', packageId: 'ws#lib' },
    ]);

    const identityDrift = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(baseMeta),
      activated: profile(
        {
          packages: [pkg('ws#app', 'app', '0.1.0'), pkg('ws#lib', 'lib', '0.2.0')],
          workspace_members: ['ws#app', 'ws#lib'],
          resolve: {
            nodes: [
              { id: 'ws#app', deps: [dep('ws#lib', { name: 'lib' })] },
              { id: 'ws#lib', deps: [] },
            ],
          },
        },
        selection({ features: ['x'] }),
      ),
    });
    expect(identityDrift.status).toBe('inconclusive');
    expect(identityDrift.diagnostics).toEqual([
      { code: 'package_identity_mismatch', packageId: 'ws#lib' },
    ]);

    const untrusted = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline: profile(baseMeta, selection(), { source: 'model', trusted: true }),
      activated: profile(baseMeta, selection({ features: ['x'] }), {
        source: 'tool',
        trusted: false,
      }),
    });
    expect(untrusted.status).toBe('inconclusive');
    expect(untrusted.evidenceLevel).toBeNull();
    expect(untrusted.sourceAttribution).toEqual({
      baseline: { source: 'model', trusted: true },
      activated: { source: 'tool', trusted: false },
    });
    expect(untrusted.diagnostics).toEqual([
      { code: 'non_tool_observation', profile: 'baseline' },
      { code: 'untrusted_observation', profile: 'activated' },
    ]);
  });

  it('bounds newly reachable output and path length while preserving the first newly active edge', () => {
    const baseline = profile(
      {
        packages: [pkg('ws#app', 'app'), pkg('ws#a', 'a'), pkg('ws#b', 'b')],
        workspace_members: ['ws#app', 'ws#a', 'ws#b'],
        resolve: {
          nodes: [
            { id: 'ws#app', deps: [dep('ws#a', { name: 'a' })] },
            { id: 'ws#a', deps: [dep('ws#b', { name: 'b' })] },
            { id: 'ws#b', deps: [] },
          ],
        },
      },
      selection({ features: [] }),
    );

    const activated = profile(
      {
        packages: [
          pkg('ws#app', 'app'),
          pkg('ws#a', 'a'),
          pkg('ws#b', 'b'),
          pkg('reg#c', 'c', '1.0.0'),
          pkg('reg#d', 'd', '1.0.0'),
          pkg('reg#e', 'e', '1.0.0'),
        ],
        workspace_members: ['ws#app', 'ws#a', 'ws#b'],
        resolve: {
          nodes: [
            { id: 'ws#app', deps: [dep('ws#a', { name: 'a' })] },
            { id: 'ws#a', deps: [dep('ws#b', { name: 'b' })] },
            { id: 'ws#b', deps: [dep('reg#c', { name: 'c', optional: true })] },
            { id: 'reg#c', deps: [dep('reg#d', { name: 'd' })] },
            { id: 'reg#d', deps: [dep('reg#e', { name: 'e' })] },
            { id: 'reg#e', deps: [] },
          ],
        },
      },
      selection({ features: ['deep'] }),
    );

    const bounded = compareCargoFeatureEdgeActivation({
      rootPackageId: 'ws#app',
      baseline,
      activated,
      maxNewlyReachable: 2,
      maxPathEdges: 2,
    });

    expect(bounded.status).toBe('compared');
    expect(bounded.truncated).toBe(true);
    expect(bounded.totalNewlyReachableCount).toBe(3);
    expect(bounded.newlyReachable).toHaveLength(2);
    expect(bounded.newlyReachable.map((item) => item.packageId)).toEqual(['reg#c', 'reg#d']);

    const pkgD = bounded.newlyReachable[1]!;
    expect(pkgD.pathLength).toBe(4);
    expect(pkgD.pathTruncated).toBe(true);
    expect(pkgD.path).toHaveLength(2);
    expect(pkgD.firstNewlyActiveEdgeIndex).toBe(2);
    expect(pkgD.firstNewlyActiveEdge.fromPackageId).toBe('ws#b');
    expect(pkgD.firstNewlyActiveEdge.toPackageId).toBe('reg#c');
    expect(pkgD.firstNewlyActiveEdge.isFirstNewlyActive).toBe(true);
  });

  it('produces identical results for reordered inventories and never mutates frozen inputs', () => {
    const inputA: CargoFeatureEdgeActivationInput = deepFreeze({
      rootPackageId: 'ws#app',
      baseline: profile(
        {
          packages: [
            pkg('ws#app', 'app', '0.1.0', [
              { name: 'opt-b', kind: null, optional: true, target: null },
              { name: 'opt-a', kind: null, optional: true, target: null },
            ]),
            pkg('ws#left', 'left', '0.1.0'),
            pkg('ws#right', 'right', '0.1.0'),
          ],
          workspace_members: ['ws#app', 'ws#left', 'ws#right'],
          resolve: {
            nodes: [
              {
                id: 'ws#app',
                deps: [dep('ws#left', { name: 'left' }), dep('ws#right', { name: 'right' })],
                features: ['default'],
              },
              { id: 'ws#left', deps: [], features: [] },
              { id: 'ws#right', deps: [], features: [] },
            ],
          },
        },
        selection({ features: ['base-a', 'base-b'], dependencyKinds: ['normal', 'build'] }),
      ),
      activated: profile(
        {
          packages: [
            pkg('ws#app', 'app', '0.1.0', [
              { name: 'opt-b', kind: null, optional: true, target: null },
              { name: 'opt-a', kind: null, optional: true, target: null },
            ]),
            pkg('ws#left', 'left', '0.1.0'),
            pkg('ws#right', 'right', '0.1.0'),
            pkg('reg#opt-a', 'opt-a', '1.0.0'),
            pkg('reg#opt-b', 'opt-b', '1.0.0'),
            pkg('reg#shared-new', 'shared-new', '0.9.0'),
          ],
          workspace_members: ['ws#app', 'ws#left', 'ws#right'],
          resolve: {
            nodes: [
              {
                id: 'ws#app',
                deps: [
                  dep('ws#left', { name: 'left' }),
                  dep('ws#right', { name: 'right' }),
                  dep('reg#opt-a', { name: 'opt_a' }),
                  dep('reg#opt-b', { name: 'opt_b' }),
                ],
                features: ['default', 'f1', 'f2'],
              },
              {
                id: 'ws#left',
                deps: [dep('reg#shared-new', { name: 'shared_new', optional: true })],
              },
              {
                id: 'ws#right',
                deps: [dep('reg#shared-new', { name: 'shared_new', optional: true })],
              },
              { id: 'reg#opt-a', deps: [] },
              { id: 'reg#opt-b', deps: [] },
              { id: 'reg#shared-new', deps: [] },
            ],
          },
        },
        selection({
          features: ['base-a', 'base-b', 'f1', 'f2'],
          dependencyKinds: ['normal', 'build'],
        }),
      ),
    });

    const inputB: CargoFeatureEdgeActivationInput = deepFreeze({
      rootPackageId: 'ws#app',
      baseline: profile(
        {
          packages: [
            pkg('ws#right', 'right', '0.1.0'),
            pkg('ws#left', 'left', '0.1.0'),
            pkg('ws#app', 'app', '0.1.0', [
              { name: 'opt-a', kind: null, optional: true, target: null },
              { name: 'opt-b', kind: null, optional: true, target: null },
            ]),
          ],
          workspace_members: ['ws#right', 'ws#app', 'ws#left'],
          resolve: {
            nodes: [
              { id: 'ws#right', deps: [], features: [] },
              { id: 'ws#left', deps: [], features: [] },
              {
                id: 'ws#app',
                deps: [dep('ws#right', { name: 'right' }), dep('ws#left', { name: 'left' })],
                features: ['default'],
              },
            ],
          },
        },
        selection({ features: ['base-b', 'base-a'], dependencyKinds: ['build', 'normal'] }),
      ),
      activated: profile(
        {
          packages: [
            pkg('reg#shared-new', 'shared-new', '0.9.0'),
            pkg('reg#opt-b', 'opt-b', '1.0.0'),
            pkg('reg#opt-a', 'opt-a', '1.0.0'),
            pkg('ws#right', 'right', '0.1.0'),
            pkg('ws#left', 'left', '0.1.0'),
            pkg('ws#app', 'app', '0.1.0', [
              { name: 'opt-a', kind: null, optional: true, target: null },
              { name: 'opt-b', kind: null, optional: true, target: null },
            ]),
          ],
          workspace_members: ['ws#left', 'ws#right', 'ws#app'],
          resolve: {
            nodes: [
              { id: 'reg#shared-new', deps: [] },
              { id: 'reg#opt-b', deps: [] },
              { id: 'reg#opt-a', deps: [] },
              {
                id: 'ws#right',
                deps: [dep('reg#shared-new', { name: 'shared_new', optional: true })],
              },
              {
                id: 'ws#left',
                deps: [dep('reg#shared-new', { name: 'shared_new', optional: true })],
              },
              {
                id: 'ws#app',
                deps: [
                  dep('reg#opt-b', { name: 'opt_b' }),
                  dep('reg#opt-a', { name: 'opt_a' }),
                  dep('ws#right', { name: 'right' }),
                  dep('ws#left', { name: 'left' }),
                ],
                features: ['f2', 'default', 'f1'],
              },
            ],
          },
        },
        selection({
          features: ['f2', 'base-b', 'f1', 'base-a'],
          dependencyKinds: ['build', 'normal'],
        }),
      ),
    });

    const resultA = compareCargoFeatureEdgeActivation(inputA);
    const resultB = compareCargoFeatureEdgeActivation(inputB);

    expect(resultA).toEqual(resultB);
  });

  it('rejects malformed data and violated input bounds', () => {
    const validMeta: CargoFeatureMetadataInput = {
      packages: [pkg('ws#app', 'app')],
      workspace_members: ['ws#app'],
      resolve: { nodes: [{ id: 'ws#app', deps: [] }] },
    };

    const validInput: CargoFeatureEdgeActivationInput = {
      rootPackageId: 'ws#app',
      baseline: profile(validMeta),
      activated: profile(validMeta, selection({ features: ['tls'] })),
    };

    expect(() =>
      compareCargoFeatureEdgeActivation(null as unknown as CargoFeatureEdgeActivationInput),
    ).toThrow('invalid cargo feature edge activation input');

    expect(() => compareCargoFeatureEdgeActivation({ ...validInput, rootPackageId: '' })).toThrow(
      'invalid cargo feature edge activation input',
    );

    expect(() =>
      compareCargoFeatureEdgeActivation({ ...validInput, rootPackageId: 'ws#app\n' }),
    ).toThrow('invalid cargo feature edge activation input');

    expect(() =>
      compareCargoFeatureEdgeActivation({ ...validInput, maxNewlyReachable: 0 }),
    ).toThrow('invalid cargo feature edge activation input');

    expect(() =>
      compareCargoFeatureEdgeActivation({ ...validInput, maxNewlyReachable: 1001 }),
    ).toThrow('invalid cargo feature edge activation input');

    expect(() => compareCargoFeatureEdgeActivation({ ...validInput, maxPathEdges: 0 })).toThrow(
      'invalid cargo feature edge activation input',
    );

    expect(() => compareCargoFeatureEdgeActivation({ ...validInput, maxPathEdges: 257 })).toThrow(
      'invalid cargo feature edge activation input',
    );

    expect(() =>
      compareCargoFeatureEdgeActivation({
        ...validInput,
        baseline: profile(validMeta, selection({ dependencyKinds: [] })),
      }),
    ).toThrow('invalid cargo feature edge activation input');

    expect(() =>
      compareCargoFeatureEdgeActivation({
        ...validInput,
        baseline: profile(
          validMeta,
          selection({ dependencyKinds: ['runtime' as CargoDependencyKind] }),
        ),
      }),
    ).toThrow('invalid cargo feature edge activation input');

    // Sparse array rejection
    const sparsePackages = new Array(2);
    sparsePackages[0] = pkg('ws#app', 'app');
    expect(() =>
      compareCargoFeatureEdgeActivation({
        ...validInput,
        baseline: profile({
          ...validMeta,
          packages: sparsePackages as unknown as CargoFeatureMetadataInput['packages'],
        }),
      }),
    ).toThrow('invalid cargo feature edge activation input');

    // Oversized package inventory (> 1000)
    const tooManyPackages = Array.from({ length: 1001 }, (_, i) => pkg(`reg#p${i}`, `p${i}`));
    expect(() =>
      compareCargoFeatureEdgeActivation({
        ...validInput,
        activated: profile({
          packages: tooManyPackages,
          workspace_members: ['reg#p0'],
          resolve: null,
        }),
      }),
    ).toThrow('invalid cargo feature edge activation input');

    // Oversized feature list (> 256)
    const tooManyFeatures = Array.from({ length: 257 }, (_, i) => `f${i}`);
    expect(() =>
      compareCargoFeatureEdgeActivation({
        ...validInput,
        activated: profile(validMeta, selection({ features: tooManyFeatures })),
      }),
    ).toThrow('invalid cargo feature edge activation input');

    // Invalid dependency kind inside dep_kinds
    expect(() =>
      compareCargoFeatureEdgeActivation({
        ...validInput,
        activated: profile({
          packages: [pkg('ws#app', 'app'), pkg('reg#x', 'x')],
          workspace_members: ['ws#app'],
          resolve: {
            nodes: [
              {
                id: 'ws#app',
                deps: [
                  {
                    pkg: 'reg#x',
                    name: 'x',
                    dep_kinds: [{ kind: 'bogus' as CargoDependencyKind, target: null }],
                  },
                ],
              },
              { id: 'reg#x', deps: [] },
            ],
          },
        }),
      }),
    ).toThrow('invalid cargo feature edge activation input');

    // Oversized edge count (> 10,000 expanded dep_kinds)
    const densePackages = Array.from({ length: 400 }, (_, i) => pkg(`reg#p${i}`, `p${i}`));
    const denseKinds = Array.from({ length: 30 }, (_, k) => ({
      kind: 'normal' as const,
      target: `cfg(t${k})`,
    }));
    expect(() =>
      compareCargoFeatureEdgeActivation({
        rootPackageId: 'reg#p0',
        baseline: profile({
          packages: densePackages,
          workspace_members: ['reg#p0'],
          resolve: {
            nodes: densePackages.map((entry, idx) => ({
              id: entry.id,
              deps:
                idx === 0
                  ? densePackages.slice(1, 350).map((targetPkg) => ({
                      pkg: targetPkg.id,
                      name: targetPkg.name,
                      dep_kinds: denseKinds,
                    }))
                  : [],
            })),
          },
        }),
        activated: profile({
          packages: densePackages,
          workspace_members: ['reg#p0'],
          resolve: {
            nodes: densePackages.map((entry) => ({ id: entry.id, deps: [] })),
          },
        }),
      }),
    ).toThrow('invalid cargo feature edge activation input');

    // Malformed activated profile still throws even when baseline is incomplete
    expect(() =>
      compareCargoFeatureEdgeActivation({
        rootPackageId: 'ws#app',
        baseline: profile({
          packages: [pkg('ws#app', 'app')],
          workspace_members: ['ws#app'],
          resolve: null,
        }),
        activated: {
          ...profile(validMeta),
          source: 'invalid-source' as 'tool',
        },
      }),
    ).toThrow('invalid cargo feature edge activation input');
  });
});
