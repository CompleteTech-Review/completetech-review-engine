import { describe, expect, it } from 'vitest';
import { assessDependencyManifestMoves } from '../src/dependency-manifest-moves.js';
import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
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
  manifest: 'packages/old/package-lock.json',
  action: 'removed',
  version: '2.0.0',
  source: 'dependency-review',
  ...overrides,
});
const assess = (changes: readonly DependencyReviewChange[], complete = true) =>
  assessDependencyManifestMoves(
    normalizeDependencyReviewDelta(binding, { binding, complete, changes }),
  );

describe('dependency manifest moves', () => {
  it('pairs exact package, ecosystem, version and source across distinct manifests', () => {
    expect(
      assess([
        change(),
        change({ manifest: 'apps/new/package-lock.json', action: 'added' }),
        change({
          packageName: '@scope/pkg',
          manifest: 'apps/web/package-lock.json',
          action: 'added',
        }),
      ]),
    ).toMatchObject({
      complete: true,
      moves: [
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          version: '2.0.0',
          source: 'dependency-review',
          from: 'packages/old/package-lock.json',
          to: 'apps/new/package-lock.json',
        },
      ],
      additions: [expect.objectContaining({ packageName: '@scope/pkg' })],
      removals: [],
      ambiguous: [],
    });
  });

  it('leaves changed versions and sources as additions and removals', () => {
    const result = assess([
      change({ version: '1.0.0' }),
      change({ manifest: 'apps/web/package-lock.json', action: 'added', version: '2.0.0' }),
      change({ manifest: 'apps/api/package-lock.json', action: 'added', source: 'other-source' }),
      change({ manifest: 'apps/py/requirements.txt', action: 'added', ecosystem: 'pypi' }),
    ]);
    expect(result.moves).toEqual([]);
    expect(result.removals).toHaveLength(1);
    expect(result.additions).toHaveLength(3);
  });

  it('reports multiple workspaces as ambiguous and preserves their rows', () => {
    const result = assess([
      change(),
      change({ manifest: 'packages/also-old/package-lock.json' }),
      change({ manifest: 'apps/new/package-lock.json', action: 'added' }),
    ]);
    expect(result.moves).toEqual([]);
    expect(result.ambiguous).toEqual([
      expect.objectContaining({
        ecosystem: 'npm',
        packageName: 'left-pad',
        removedManifests: ['packages/also-old/package-lock.json', 'packages/old/package-lock.json'],
        addedManifests: ['apps/new/package-lock.json'],
      }),
    ]);
    expect(result.removals).toHaveLength(2);
    expect(result.additions).toHaveLength(1);
  });

  it('does not infer moves or ambiguity from incomplete inventories', () => {
    const result = assess(
      [change(), change({ manifest: 'apps/new/package-lock.json', action: 'added' })],
      false,
    );
    expect(result).toMatchObject({
      complete: false,
      moves: [],
      ambiguous: [],
      removals: [expect.objectContaining({ action: 'removed' })],
      additions: [expect.objectContaining({ action: 'added' })],
    });
  });

  it('does not treat same-manifest version activity as a move', () => {
    const result = assess([
      change({ version: '1.0.0' }),
      change({ action: 'added', version: '2.0.0' }),
    ]);
    expect(result.moves).toEqual([]);
    expect(result.removals).toHaveLength(1);
    expect(result.additions).toHaveLength(1);
  });

  it('collapses duplicate observations and is stable under permutation', () => {
    const rows = [
      change(),
      change(),
      change({ manifest: 'apps/new/package-lock.json', action: 'added' }),
      change({ packageName: '@scope/pkg', manifest: 'packages/old/package-lock.json' }),
      change({ packageName: '@scope/pkg', action: 'added', manifest: 'apps/a/package-lock.json' }),
      change({ packageName: '@scope/pkg', action: 'added', manifest: 'apps/b/package-lock.json' }),
    ];
    const left = assess(rows);
    const right = assess([...rows].reverse());
    expect(left).toEqual(right);
    expect(left.moves).toHaveLength(1);
    expect(left.ambiguous).toHaveLength(1);
  });
});
