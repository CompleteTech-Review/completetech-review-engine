import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
} from '../src/dependency-review-delta.js';
import {
  analyzeDependencySourceVersionCoupling,
  DependencySourceVersionCouplingError,
  type DependencySourceVersionCouplingGroup,
} from '../src/dependency-source-version-coupling.js';
import type {
  DependencyBaseInventory,
  DependencyCoordinate,
} from '../src/dependency-version-coexistence.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};
const coordinate = (
  manifest: string,
  source: string,
  version: string,
  packageName = 'lib',
): DependencyCoordinate => ({ ecosystem: 'npm', packageName, manifest, source, version });
const change = (
  manifest: string,
  action: 'added' | 'removed',
  source: string,
  version: string,
  packageName = 'lib',
): DependencyReviewChange => ({
  ...binding,
  ecosystem: 'npm',
  packageName,
  manifest,
  action,
  source,
  version,
});
const run = (before: DependencyCoordinate[], changes: DependencyReviewChange[], complete = true) =>
  analyzeDependencySourceVersionCoupling(
    binding,
    { binding, complete: true, dependencies: before } satisfies DependencyBaseInventory,
    normalizeDependencyReviewDelta(binding, { binding, complete, changes }),
  );
const casePath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/dependency-source-version-coupling-v1.json',
    import.meta.url,
  ),
);

describe('dependency source/version coupling', () => {
  it('detects two-source swaps and three-way rotations while preserving exact pairs', () => {
    const swap = run(
      [
        coordinate('a/package-lock.json', 'alpha', '1'),
        coordinate('b/package-lock.json', 'beta', '2'),
      ],
      [
        change('a/package-lock.json', 'removed', 'alpha', '1'),
        change('a/package-lock.json', 'added', 'alpha', '2'),
        change('b/package-lock.json', 'removed', 'beta', '2'),
        change('b/package-lock.json', 'added', 'beta', '1'),
      ],
    );
    expect(swap.groups).toHaveLength(1);
    expect(swap.groups[0]?.removed).toEqual(
      expect.arrayContaining([
        { manifest: 'a/package-lock.json', source: 'alpha', version: '1' },
        { manifest: 'b/package-lock.json', source: 'beta', version: '2' },
      ]),
    );
    const rotation = run(
      [
        coordinate('a/lock', 'alpha', '1'),
        coordinate('b/lock', 'beta', '2'),
        coordinate('c/lock', 'gamma', '3'),
      ],
      [
        change('a/lock', 'removed', 'alpha', '1'),
        change('a/lock', 'added', 'alpha', '2'),
        change('b/lock', 'removed', 'beta', '2'),
        change('b/lock', 'added', 'beta', '3'),
        change('c/lock', 'removed', 'gamma', '3'),
        change('c/lock', 'added', 'gamma', '1'),
      ],
    );
    expect(rotation.groups).toHaveLength(1);
    expect(rotation.groups[0]?.removed).toHaveLength(3);
    expect(rotation.groups[0]?.added).toHaveLength(3);
  });

  it('does not report unchanged permutations, ordinary upgrades, source additions, or unrelated manifests', () => {
    expect(
      run([coordinate('a/lock', 'alpha', '1'), coordinate('b/lock', 'beta', '2')], []).groups,
    ).toEqual([]);
    expect(
      run(
        [coordinate('a/lock', 'alpha', '1')],
        [change('a/lock', 'removed', 'alpha', '1'), change('a/lock', 'added', 'alpha', '2')],
      ).groups,
    ).toEqual([]);
    expect(
      run(
        [coordinate('a/lock', 'alpha', '1'), coordinate('b/lock', 'beta', '2')],
        [change('c/lock', 'added', 'gamma', '3', 'other')],
      ).groups,
    ).toEqual([]);
    expect(
      run(
        [coordinate('a/lock', 'alpha', '1'), coordinate('b/lock', 'beta', '2')],
        [change('c/lock', 'added', 'gamma', '1')],
      ).groups,
    ).toEqual([]);
  });

  it('rejects removals that do not match both source and version and withholds partial inventories', () => {
    expect(() =>
      run([coordinate('a/lock', 'alpha', '1')], [change('a/lock', 'removed', 'wrong', '1')]),
    ).toThrow(DependencySourceVersionCouplingError);
    const partial = analyzeDependencySourceVersionCoupling(
      binding,
      { binding, complete: false, dependencies: [] },
      normalizeDependencyReviewDelta(binding, { binding, complete: true, changes: [] }),
    );
    expect(partial).toMatchObject({ status: 'inconclusive', groups: [] });
  });

  it('scores all synthetic cases against explicit expected groups in the evaluation fixture', () => {
    const fixture = JSON.parse(readFileSync(casePath, 'utf8')) as {
      cases: Array<{
        id: string;
        base: Array<{ manifest: string; source: string; version: string; packageName?: string }>;
        changes: Array<{
          manifest: string;
          action: 'added' | 'removed';
          source: string;
          version: string;
          packageName?: string;
        }>;
        expectedGroups: DependencySourceVersionCouplingGroup[];
      }>;
    };
    const score = fixture.cases.reduce(
      (result, sample) => {
        const actual = run(
          sample.base.map((item) =>
            coordinate(item.manifest, item.source, item.version, item.packageName),
          ),
          sample.changes.map((item) =>
            change(item.manifest, item.action, item.source, item.version, item.packageName),
          ),
        ).groups;
        const expected = sample.expectedGroups;
        const id = (group: DependencySourceVersionCouplingGroup) => JSON.stringify(group);
        let tp = 0;
        const remainder = [...expected];
        for (const group of actual) {
          const index = remainder.findIndex((item) => id(item) === id(group));
          if (index >= 0) {
            tp++;
            remainder.splice(index, 1);
          }
        }
        return {
          tp: result.tp + tp,
          fp: result.fp + actual.length - tp,
          fn: result.fn + remainder.length,
        };
      },
      { tp: 0, fp: 0, fn: 0 },
    );
    expect(fixture.cases.map(({ id }) => id)).toEqual([
      'two-source-swap',
      'three-way-rotation',
      'unchanged-permutation',
      'ordinary-upgrade',
      'source-addition',
      'unrelated-manifest',
    ]);
    expect(score).toEqual({ tp: 2, fp: 0, fn: 0 });
  });
});
