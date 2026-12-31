import { describe, expect, it } from 'vitest';
import {
  buildDependencyManifestFanout,
  type DependencyManifestFanoutGroup,
} from '../src/dependency-manifest-fanout.js';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};
const change = (overrides: Partial<DependencyReviewChange> = {}): DependencyReviewChange => ({
  ...binding,
  packageName: 'left-pad',
  ecosystem: 'npm',
  manifest: 'packages/app/package-lock.json',
  action: 'added',
  version: '2.0.0',
  source: 'dependency-review',
  ...overrides,
});
const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({ binding, complete, changes });

describe('dependency manifest fanout', () => {
  it('groups the clean fixture with hand-checked exact membership', () => {
    const result = buildDependencyManifestFanout(
      binding,
      input([
        change(),
        change({ manifest: 'apps/web/package-lock.json' }),
        change({ packageName: 'left-pad', ecosystem: 'Cargo', manifest: 'Cargo.lock' }),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.groups).toEqual([
      {
        ecosystem: 'Cargo',
        packageName: 'left-pad',
        version: '2.0.0',
        action: 'added',
        source: 'dependency-review',
        manifests: ['Cargo.lock'],
      },
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        version: '2.0.0',
        action: 'added',
        source: 'dependency-review',
        manifests: ['apps/web/package-lock.json', 'packages/app/package-lock.json'],
      },
    ] satisfies DependencyManifestFanoutGroup[]);
  });

  it('keeps source, ecosystem, action, and version in the group identity', () => {
    const result = buildDependencyManifestFanout(
      binding,
      input([
        change({ source: 'lockfile', manifest: 'a/package-lock.json' }),
        change({ source: 'manifest', manifest: 'b/package-lock.json' }),
        change({ ecosystem: 'PyPI', manifest: 'requirements.txt' }),
        change({ action: 'removed', version: '1.0.0', manifest: 'old/package-lock.json' }),
        change({ action: 'added', version: '2.0.0', manifest: 'new/package-lock.json' }),
      ]),
    );

    expect(result.groups).toHaveLength(5);
    expect(result.groups.find((group) => group.source === 'lockfile')?.manifests).toEqual([
      'a/package-lock.json',
    ]);
    expect(result.groups.find((group) => group.source === 'manifest')?.manifests).toEqual([
      'b/package-lock.json',
    ]);
    expect(result.groups.map(({ action, version }) => [action, version])).toContainEqual([
      'removed',
      '1.0.0',
    ]);
    expect(result.groups.map(({ action, version }) => [action, version])).toContainEqual([
      'added',
      '2.0.0',
    ]);
  });

  it('deduplicates observations and sorts groups and manifest paths deterministically', () => {
    const observations = [
      change({ manifest: 'z/package.json' }),
      change({ manifest: 'a/package.json' }),
      change({ manifest: 'z/package.json' }),
      change({ packageName: 'alpha', manifest: 'root/package.json' }),
    ];
    const result = buildDependencyManifestFanout(binding, input(observations));
    expect(result.groups).toEqual(
      buildDependencyManifestFanout(binding, input([...observations].reverse())).groups,
    );
    expect(result.groups[1]?.manifests).toEqual(['a/package.json', 'z/package.json']);
  });

  it('reports incomplete empty coverage as inconclusive and complete empty coverage as complete', () => {
    expect(buildDependencyManifestFanout(binding, input([], false))).toMatchObject({
      completeness: 'incomplete',
      status: 'inconclusive',
      groups: [],
    });
    expect(buildDependencyManifestFanout(binding, input([], true))).toMatchObject({
      completeness: 'complete',
      status: 'complete',
      groups: [],
    });
  });

  it('rejects foreign repository and head bindings before producing groups', () => {
    expect(() =>
      buildDependencyManifestFanout(binding, {
        ...input([change()]),
        binding: { ...binding, headSha: 'c'.repeat(40) },
      }),
    ).toThrow('invalid dependency review input');
    expect(() =>
      buildDependencyManifestFanout(binding, input([change({ headSha: 'c'.repeat(40) })])),
    ).toThrow('invalid dependency review input');
  });

  it('retains groups from incomplete evidence while marking the result inconclusive', () => {
    const result = buildDependencyManifestFanout(binding, input([change()], false));
    expect(result.status).toBe('inconclusive');
    expect(result.groups[0]?.manifests).toEqual(['packages/app/package-lock.json']);
  });
});
