import { describe, expect, it } from 'vitest';
import {
  compareCargoFeatureForwardingLoss,
  type CargoFeatureForwardingSnapshot,
} from '../src/cargo-feature-forwarding-loss.js';

function snapshot(
  side: 'base' | 'head',
  featureEdges: CargoFeatureForwardingSnapshot['featureEdges'],
  roots: CargoFeatureForwardingSnapshot['roots'] = [
    { packageId: `${side}-root`, feature: 'default' },
  ],
  complete = true,
): CargoFeatureForwardingSnapshot {
  const root = `${side}-root`;
  const dep = `${side}-dep`;
  return {
    observation: {
      source: 'tool',
      trusted: true,
      selection: { target: 'x86_64-unknown-linux-gnu', features: [], noDefaultFeatures: false },
      metadata: {
        packages: [
          {
            id: root,
            name: 'app',
            dependencies: [
              { name: 'lib', ...(side === 'head' ? { rename: 'renamed' } : {}), optional: false },
            ],
          },
          { id: dep, name: 'lib', dependencies: [] },
        ],
        workspace_members: [root],
        resolve: {
          nodes: [
            {
              id: root,
              deps: [
                {
                  pkg: dep,
                  name: side === 'head' ? 'renamed' : 'lib',
                  dep_kinds: [{ kind: 'normal' }],
                },
              ],
            },
            { id: dep, deps: [] },
          ],
        },
      },
    },
    featureEdges,
    roots,
    featureInventoryComplete: complete,
  };
}
const ref = (side: 'base' | 'head', packageId: 'root' | 'dep', feature: string) => ({
  packageId: `${side}-${packageId}`,
  feature,
});
function compare(
  baseEdges: CargoFeatureForwardingSnapshot['featureEdges'],
  headEdges: CargoFeatureForwardingSnapshot['featureEdges'],
  complete = true,
) {
  return compareCargoFeatureForwardingLoss({
    base: snapshot('base', baseEdges),
    head: snapshot('head', headEdges, [{ packageId: 'head-root', feature: 'default' }], complete),
    correspondence: [
      { canonicalId: 'app', basePackageId: 'base-root', headPackageId: 'head-root' },
      { canonicalId: 'lib', basePackageId: 'base-dep', headPackageId: 'head-dep' },
    ],
  });
}

describe('Cargo feature forwarding loss', () => {
  it('preserves a downstream feature when one of two activation paths is removed', () => {
    const a = ref('base', 'root', 'default');
    const b = ref('base', 'root', 'extra');
    const dest = ref('base', 'dep', 'tls');
    const ha = ref('head', 'root', 'default');
    const hd = ref('head', 'dep', 'tls');
    const result = compare(
      [
        { from: a, to: dest },
        { from: a, to: b },
        { from: b, to: dest },
      ],
      [{ from: ha, to: hd }],
    );
    expect(result.losses).toEqual([]);
  });
  it('reports loss of the last path while the dependency package remains reachable, including renamed aliases', () => {
    const result = compare(
      [{ from: ref('base', 'root', 'default'), to: ref('base', 'dep', 'tls') }],
      [],
    );
    expect(result.losses).toEqual([
      expect.objectContaining({
        lost: { canonicalPackageId: 'lib', feature: 'tls' },
        packageIds: { base: 'base-dep', head: 'head-dep' },
        sourceAttribution: { base: 'tool', head: 'tool' },
      }),
    ]);
  });
  it('handles feature cycles without looping and reports a lost cycle-reachable feature', () => {
    const result = compare(
      [
        { from: ref('base', 'root', 'default'), to: ref('base', 'dep', 'a') },
        { from: ref('base', 'dep', 'a'), to: ref('base', 'dep', 'b') },
        { from: ref('base', 'dep', 'b'), to: ref('base', 'dep', 'a') },
      ],
      [],
    );
    expect(result.losses.map((loss) => loss.lost.feature)).toEqual(['a', 'b']);
  });
  it('does not report weak forwarding as a lost activation when the optional dependency is absent', () => {
    const base = snapshot('base', [
      { from: ref('base', 'root', 'default'), to: ref('base', 'dep', 'tls') },
    ]);
    const head = snapshot('head', []);
    const rootNode = head.observation.metadata.resolve!.nodes[0]!;
    const absentHead: CargoFeatureForwardingSnapshot = {
      ...head,
      observation: {
        ...head.observation,
        metadata: {
          ...head.observation.metadata,
          resolve: {
            nodes: [{ ...rootNode, deps: [] }, head.observation.metadata.resolve!.nodes[1]!],
          },
        },
      },
    };
    const result = compareCargoFeatureForwardingLoss({
      base,
      head: absentHead,
      correspondence: [
        { canonicalId: 'app', basePackageId: 'base-root', headPackageId: 'head-root' },
        { canonicalId: 'lib', basePackageId: 'base-dep', headPackageId: 'head-dep' },
      ],
    });
    expect(result.losses).toEqual([]);
  });
  it('returns inconclusive when either feature inventory is incomplete', () => {
    const result = compare(
      [{ from: ref('base', 'root', 'default'), to: ref('base', 'dep', 'tls') }],
      [],
      false,
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      complete: false,
      evidenceLevel: null,
      diagnostics: ['incomplete_feature_inventory'],
      losses: [],
    });
  });
  it('rejects unresolved feature package references', () => {
    expect(() =>
      compareCargoFeatureForwardingLoss({
        base: snapshot('base', [
          { from: ref('base', 'root', 'default'), to: { packageId: 'missing', feature: 'x' } },
        ]),
        head: snapshot('head', []),
        correspondence: [
          { canonicalId: 'app', basePackageId: 'base-root', headPackageId: 'head-root' },
          { canonicalId: 'lib', basePackageId: 'base-dep', headPackageId: 'head-dep' },
        ],
      }),
    ).toThrow('invalid cargo feature forwarding loss input');
  });
});
