import { describe, expect, it } from 'vitest';
import { buildDependencyManifestActionInversions } from '../src/dependency-manifest-action-inversions.js';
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
  packageName: 'widget',
  ecosystem: 'npm',
  manifest: 'package.json',
  action: 'added',
  version: '1.0.0',
  source: 'lockfile',
  ...overrides,
});
const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({ binding, complete, changes });

const matrix = [
  {
    label: 'many-to-many and same-path overlap',
    fixtureLabel: 'inversion',
    coordinate: ['npm', 'widget', '1.0.0', 'lockfile'],
    add: ['a/package.json', 'shared/package.json', 'z/package.json'],
    remove: ['b/package.json', 'shared/package.json'],
    expected: true,
  },
  {
    label: 'similar package name',
    fixtureLabel: 'inversion',
    coordinate: ['npm', 'widget-extra', '1.0.0', 'lockfile'],
    add: ['lookalike/package.json'],
    remove: [],
    expected: false,
  },
  {
    label: 'mismatched source',
    fixtureLabel: 'clean',
    coordinate: ['npm', 'widget', '1.0.0', 'manifest'],
    add: ['manifest/package.json'],
    remove: [],
    expected: false,
  },
  {
    label: 'version bump',
    fixtureLabel: 'clean',
    coordinate: ['npm', 'widget', '2.0.0', 'lockfile'],
    add: ['new/package.json'],
    remove: [],
    expected: false,
  },
] as const;

describe('dependency manifest action inversions', () => {
  it('reports exact coordinate and path membership across the labelled matrix', () => {
    const changes = matrix.flatMap(
      ({ coordinate: [ecosystem, packageName, version, source], add, remove }) => [
        ...add.map((manifest) =>
          change({ ecosystem, packageName, version, source, manifest, action: 'added' }),
        ),
        ...remove.map((manifest) =>
          change({ ecosystem, packageName, version, source, manifest, action: 'removed' }),
        ),
      ],
    );
    const result = buildDependencyManifestActionInversions(binding, input(changes));
    expect(result.status).toBe('complete');
    expect(result.inversions).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'widget',
        version: '1.0.0',
        source: 'lockfile',
        addingManifests: ['a/package.json', 'shared/package.json', 'z/package.json'],
        removingManifests: ['b/package.json', 'shared/package.json'],
        sharedManifests: ['shared/package.json'],
      },
    ]);
    const expectedCoordinates = matrix
      .filter((row) => row.expected)
      .map(({ coordinate }) => JSON.stringify(coordinate));
    const actualCoordinates = result.inversions.map(({ ecosystem, packageName, version, source }) =>
      JSON.stringify([ecosystem, packageName, version, source]),
    );
    expect(actualCoordinates).toEqual(expectedCoordinates);
    const expectedMembership = matrix
      .filter(({ expected }) => expected)
      .flatMap(({ coordinate, add, remove }) => [
        ...add.map((path) => JSON.stringify([...coordinate, 'added', path])),
        ...remove.map((path) => JSON.stringify([...coordinate, 'removed', path])),
      ])
      .sort();
    const actualMembership = result.inversions
      .flatMap(
        ({ ecosystem, packageName, version, source, addingManifests, removingManifests }) => {
          const coordinate = [ecosystem, packageName, version, source];
          return [
            ...addingManifests.map((path) => JSON.stringify([...coordinate, 'added', path])),
            ...removingManifests.map((path) => JSON.stringify([...coordinate, 'removed', path])),
          ];
        },
      )
      .sort();
    expect(actualMembership).toEqual(expectedMembership);
    expect(matrix.find(({ label }) => label === 'similar package name')?.fixtureLabel).toBe(
      'inversion',
    );
  });

  it('deduplicates repeats and stays stable when input order changes', () => {
    const observations = [
      change({ manifest: 'z/package.json' }),
      change({ manifest: 'a/package.json' }),
      change({ action: 'removed', manifest: 'm/package.json' }),
      change({ manifest: 'a/package.json' }),
      change({ action: 'removed', manifest: 'm/package.json' }),
    ];
    expect(buildDependencyManifestActionInversions(binding, input(observations))).toEqual(
      buildDependencyManifestActionInversions(binding, input([...observations].reverse())),
    );
    expect(
      buildDependencyManifestActionInversions(binding, input(observations)).inversions[0],
    ).toMatchObject({
      addingManifests: ['a/package.json', 'z/package.json'],
      removingManifests: ['m/package.json'],
      sharedManifests: [],
    });
  });

  it('keeps partial inversions inconclusive and preserves static binding', () => {
    expect(
      buildDependencyManifestActionInversions(
        binding,
        input([change(), change({ action: 'removed', manifest: 'old/package.json' })], false),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      completeness: 'incomplete',
      binding,
      inversions: [
        {
          addingManifests: ['package.json'],
          removingManifests: ['old/package.json'],
        },
      ],
    });
  });

  it('rejects observations bound to a different head', () => {
    expect(() =>
      buildDependencyManifestActionInversions(
        binding,
        input([change({ headSha: 'c'.repeat(40) })]),
      ),
    ).toThrow('invalid dependency review input');
  });
});
