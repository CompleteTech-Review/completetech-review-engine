import { describe, expect, it } from 'vitest';
import { buildDependencyManifestContainment } from '../src/dependency-manifest-containment.js';
import type {
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const binding = { repository: 'acme/service', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
const change = (
  manifest: string,
  packageName: string,
  fields: Partial<DependencyReviewChange> = {},
) => ({
  ...binding,
  ecosystem: 'npm',
  packageName,
  version: '1.0.0',
  source: 'dependency-review',
  action: 'added' as const,
  manifest,
  ...fields,
});
const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({
  binding,
  complete,
  changes,
});

function oracle(changes: readonly DependencyReviewChange[]) {
  const sets = new Map<string, Set<string>>();
  for (const row of changes) {
    const tuples = sets.get(row.manifest) ?? new Set<string>();
    tuples.add(
      JSON.stringify([row.ecosystem, row.packageName, row.version, row.action, row.source]),
    );
    sets.set(row.manifest, tuples);
  }
  const paths = [...sets.keys()].sort();
  const expected = [] as Array<[string, string, number, number, number, string]>;
  for (let i = 0; i < paths.length; i += 1) {
    for (let j = i + 1; j < paths.length; j += 1) {
      const a = sets.get(paths[i]!)!;
      const b = sets.get(paths[j]!)!;
      const shared = [...a].filter((item) => b.has(item)).length;
      const onlyA = a.size - shared;
      const onlyB = b.size - shared;
      const relation =
        onlyA === 0 && onlyB === 0
          ? 'equal'
          : onlyA === 0
            ? 'left-subset'
            : onlyB === 0
              ? 'right-subset'
              : shared === 0
                ? 'disjoint'
                : 'overlap';
      expected.push([paths[i]!, paths[j]!, a.size, b.size, shared, relation]);
    }
  }
  return expected;
}

describe('dependency manifest containment', () => {
  it('finds three-way strict containment and equality by exact set members', () => {
    const rows = [
      change('a.json', 'alpha'),
      change('a.json', 'beta'),
      change('a.json', 'gamma'),
      change('b.json', 'alpha'),
      change('b.json', 'beta'),
      change('c.json', 'alpha'),
      change('d.json', 'alpha'),
      change('d.json', 'beta'),
    ];
    const result = buildDependencyManifestContainment(binding, input(rows));
    expect(
      result.pairs.map(({ left, right, relation, sharedCount }) => [
        left,
        right,
        relation,
        sharedCount,
      ]),
    ).toEqual([
      ['a.json', 'b.json', 'right-subset', 2],
      ['a.json', 'c.json', 'right-subset', 1],
      ['a.json', 'd.json', 'right-subset', 2],
      ['b.json', 'c.json', 'right-subset', 1],
      ['b.json', 'd.json', 'equal', 2],
      ['c.json', 'd.json', 'left-subset', 1],
    ]);
    expect(result.pairs[0]?.leftOnly).toHaveLength(1);
  });

  it('uses tuple membership rather than cardinality and distinguishes action and every tuple field', () => {
    const result = buildDependencyManifestContainment(
      binding,
      input([
        change('a', 'same'),
        change('a', 'other'),
        change('b', 'same'),
        change('b', 'different'),
        change('c', 'same', { action: 'removed' }),
        change('d', 'same', { version: '2.0.0' }),
        change('e', 'same', { source: 'lockfile' }),
        change('f', 'same', { ecosystem: 'pip' }),
      ]),
    );
    expect(result.pairs.find((pair) => pair.left === 'a' && pair.right === 'b')).toMatchObject({
      leftObservedCount: 2,
      rightObservedCount: 2,
      sharedCount: 1,
      relation: 'overlap',
    });
    expect(
      result.pairs
        .filter((pair) => pair.left === 'a' && ['c', 'd', 'e', 'f'].includes(pair.right))
        .every((pair) => pair.sharedCount === 0),
    ).toBe(true);
  });

  it('agrees with an independent set oracle and ignores repeated exact changes', () => {
    const rows = [
      change('a', 'p'),
      change('a', 'q'),
      change('a', 'p'),
      change('b', 'p'),
      change('c', 'r'),
      change('c', 'q'),
      change('d', 'p'),
      change('d', 'q'),
    ];
    const result = buildDependencyManifestContainment(binding, input(rows));
    expect(
      result.pairs.map((pair) => [
        pair.left,
        pair.right,
        pair.leftObservedCount,
        pair.rightObservedCount,
        pair.sharedCount,
        pair.relation,
      ]),
    ).toEqual(oracle(rows));
  });

  it('only reports observed overlap when pages are incomplete', () => {
    const result = buildDependencyManifestContainment(
      binding,
      input([change('a', 'p'), change('b', 'p'), change('c', 'q')], false),
    );
    expect(result).toMatchObject({ completeness: 'incomplete', evidenceLevel: 'static_tool' });
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0]).toMatchObject({
      left: 'a',
      right: 'b',
      relation: 'overlap',
      sharedCount: 1,
      leftOnly: null,
      rightOnly: null,
    });
    expect(buildDependencyManifestContainment(binding, input([], true)).pairs).toEqual([]);
    expect(
      buildDependencyManifestContainment(binding, input([change('a', 'p')], false)).pairs,
    ).toEqual([]);
  });

  it('rejects conflicting bindings and caps pair output deterministically', () => {
    expect(() =>
      buildDependencyManifestContainment(
        binding,
        input([change('a', 'p'), { ...change('b', 'q'), headSha: 'c'.repeat(40) }]),
      ),
    ).toThrow('invalid dependency review input');
    const rows = ['a', 'b', 'c', 'd'].map((manifest) => change(manifest, manifest));
    const limited = buildDependencyManifestContainment(binding, input(rows), 2);
    expect(limited.pairs.map(({ left, right }) => [left, right])).toEqual([
      ['a', 'b'],
      ['a', 'c'],
    ]);
    expect(limited.truncated).toBe(true);
    expect(buildDependencyManifestContainment(binding, input(rows), 6).truncated).toBe(false);
    for (const limit of [0, -1, 501, 1.5, Number.NaN]) {
      expect(() => buildDependencyManifestContainment(binding, input(rows), limit)).toThrow(
        'invalid manifest pair limit',
      );
    }
  });
});
