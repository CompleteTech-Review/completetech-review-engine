import { describe, expect, it } from 'vitest';
import {
  compareCargoWorkspaceDefaultFeatureDrift,
  type CargoDefaultFeatureSnapshot,
} from '../src/cargo-workspace-default-feature-drift.js';

const snap = (
  side: 'base' | 'head',
  opts: {
    defaultFeatures?: boolean;
    features?: string[];
    profile?: string;
    packageId?: string;
    edge?: boolean;
    resolved?: boolean;
  } = {},
): CargoDefaultFeatureSnapshot => {
  const app = side === 'base' ? 'app@1' : 'app@2';
  const lib = opts.packageId ?? (side === 'base' ? 'lib@1' : 'lib@2');
  return {
    profile: opts.profile ?? 'target-x/dev',
    consumerPackageId: app,
    packages: [
      { id: app, name: 'app' },
      { id: lib, name: 'lib' },
      { id: side === 'base' ? 'lib@2' : 'lib@1', name: 'lib' },
    ],
    workspaceMembers: [app],
    resolvedPackageIds: opts.resolved === false ? [app] : [app, lib],
    dependencies: [
      {
        alias: 'renamed_lib',
        packageId: lib,
        defaultFeatures: opts.defaultFeatures ?? side === 'base',
        features: opts.features ?? [],
      },
    ],
    featureEdges:
      opts.edge === false
        ? []
        : [
            {
              from: { packageId: lib, feature: 'default' },
              to: { packageId: lib, feature: 'fast' },
            },
            {
              from: { packageId: lib, feature: 'fast' },
              to: { packageId: lib, feature: 'shared' },
            },
          ],
  };
};
const input = (base: CargoDefaultFeatureSnapshot, head: CargoDefaultFeatureSnapshot) => ({
  consumerId: 'workspace:app',
  base,
  head,
  correspondence: [
    { canonicalId: 'workspace:app', basePackageId: 'app@1', headPackageId: 'app@2' },
    { canonicalId: 'crate:lib:1', basePackageId: 'lib@1', headPackageId: 'lib@2' },
    { canonicalId: 'crate:lib:2', basePackageId: 'lib@2', headPackageId: 'lib@1' },
  ],
});

describe('Cargo workspace default feature drift', () => {
  it('finds features lost through a renamed dependency and reports a deterministic former path', () => {
    const result = compareCargoWorkspaceDefaultFeatureDrift(input(snap('base'), snap('head')));
    expect(result.status).toBe('compared');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(
      result.lostFeatures.map(({ feature, canonicalPackageId }) => [canonicalPackageId, feature]),
    ).toEqual([
      ['crate:lib:1', 'default'],
      ['crate:lib:1', 'fast'],
      ['crate:lib:1', 'shared'],
    ]);
    expect(result.lostFeatures[2]?.formerActivationPath).toEqual([
      { packageId: 'lib@1', feature: 'default' },
      { packageId: 'lib@1', feature: 'fast' },
      { packageId: 'lib@1', feature: 'shared' },
    ]);
  });

  it('keeps a feature enabled by another active request and by explicit reactivation', () => {
    const base = snap('base');
    const original = snap('head', { features: ['shared'] });
    const head = {
      ...original,
      dependencies: [
        ...original.dependencies,
        {
          alias: 'second_alias',
          packageId: 'lib@2',
          defaultFeatures: false,
          features: ['fast'],
        },
      ],
    };
    const result = compareCargoWorkspaceDefaultFeatureDrift(input(base, head));
    expect(result.lostFeatures.map((x) => x.feature)).toEqual(['default']);
  });

  it('distinguishes parallel versions even when package names and feature names match', () => {
    const result = compareCargoWorkspaceDefaultFeatureDrift(input(snap('base'), snap('head')));
    expect(result.lostFeatures.every((x) => x.canonicalPackageId === 'crate:lib:1')).toBe(true);
    expect(result.lostFeatures.every((x) => x.packageId === 'lib@1')).toBe(true);
  });

  it('handles cyclic feature references with bounded graph traversal', () => {
    const base = snap('base');
    const head = {
      ...snap('head'),
      featureEdges: [
        {
          from: { packageId: 'lib@2', feature: 'left' },
          to: { packageId: 'lib@2', feature: 'right' },
        },
        {
          from: { packageId: 'lib@2', feature: 'right' },
          to: { packageId: 'lib@2', feature: 'left' },
        },
      ],
    };
    expect(compareCargoWorkspaceDefaultFeatureDrift(input(base, head)).status).toBe('compared');
    expect(() =>
      compareCargoWorkspaceDefaultFeatureDrift(
        input(base, { ...head, featureEdges: Array(10001).fill(head.featureEdges[0]) }),
      ),
    ).toThrow('invalid cargo default feature drift input');
  });

  it('declines unrelated profiles, incomplete resolution, and ambiguous package mappings', () => {
    expect(
      compareCargoWorkspaceDefaultFeatureDrift(
        input(snap('base'), snap('head', { profile: 'target-y/release' })),
      ).status,
    ).toBe('inconclusive');
    expect(
      compareCargoWorkspaceDefaultFeatureDrift(
        input(snap('base'), snap('head', { resolved: false })),
      ).diagnostics,
    ).toContain('incomplete_resolution');
    const ambiguous = input(snap('base'), snap('head'));
    const result = compareCargoWorkspaceDefaultFeatureDrift({
      ...ambiguous,
      correspondence: [
        ...ambiguous.correspondence,
        { canonicalId: 'other', basePackageId: 'lib@1', headPackageId: 'lib@2' },
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.lostFeatures).toEqual([]);
  });
});
