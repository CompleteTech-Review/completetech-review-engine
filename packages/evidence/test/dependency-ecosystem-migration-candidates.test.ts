import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_ECOSYSTEM_MIGRATION_CANDIDATES_VERSION,
  findDependencyEcosystemMigrationCandidates,
} from '../src/dependency-ecosystem-migration-candidates.js';
import type {
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const binding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};

const change = (fields: Partial<DependencyReviewChange> = {}): DependencyReviewChange => ({
  ...binding,
  packageName: 'widget',
  ecosystem: 'npm',
  manifest: 'package.json',
  action: 'removed',
  version: '1.0.0',
  source: 'dependency-review',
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

describe('dependency ecosystem migration candidates', () => {
  it('surfaces an unambiguous one-for-one cross-ecosystem observation with identical versions', () => {
    const removed = change({ ecosystem: 'npm', version: '1.2.3', source: 'lockfile-npm' });
    const added = change({
      ecosystem: 'pypi',
      action: 'added',
      version: '1.2.3',
      source: 'lockfile-pypi',
    });

    const result = findDependencyEcosystemMigrationCandidates(binding, input([added, removed]));

    expect(result).toEqual({
      analyzerVersion: DEPENDENCY_ECOSYSTEM_MIGRATION_CANDIDATES_VERSION,
      binding,
      evidenceLevel: 'static_tool',
      completeness: 'complete',
      status: 'complete',
      candidates: [
        {
          packageName: 'widget',
          manifest: 'package.json',
          candidateKind: 'unambiguous_one_for_one',
          classification: 'possible_classification_change',
          removed: [
            {
              ecosystem: 'npm',
              packageName: 'widget',
              manifest: 'package.json',
              version: '1.2.3',
              source: 'lockfile-npm',
            },
          ],
          added: [
            {
              ecosystem: 'pypi',
              packageName: 'widget',
              manifest: 'package.json',
              version: '1.2.3',
              source: 'lockfile-pypi',
            },
          ],
          note: 'Single removed and single added observation share the exact package name and manifest across different ecosystems; review as a possible classification change without assuming equivalence or migration.',
        },
      ],
    });

    for (const value of [
      result,
      result.binding,
      result.candidates,
      result.candidates[0],
      result.candidates[0]?.removed,
      result.candidates[0]?.removed[0],
      result.candidates[0]?.added,
      result.candidates[0]?.added[0],
    ]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it('handles scoped package names with exact matching', () => {
    const removed = change({ packageName: '@acme/tool', ecosystem: 'npm', version: '1.0.0' });
    const added = change({
      packageName: '@acme/tool',
      ecosystem: 'cargo',
      action: 'added',
      version: '2.0.0',
    });
    const unrelatedScope = change({
      packageName: '@other/tool',
      ecosystem: 'pypi',
      action: 'added',
      version: '1.0.0',
    });

    const result = findDependencyEcosystemMigrationCandidates(
      binding,
      input([removed, added, unrelatedScope]),
    );

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      packageName: '@acme/tool',
      manifest: 'package.json',
      candidateKind: 'unambiguous_one_for_one',
      removed: [{ ecosystem: 'npm', packageName: '@acme/tool', version: '1.0.0' }],
      added: [{ ecosystem: 'cargo', packageName: '@acme/tool', version: '2.0.0' }],
    });
  });

  it('ignores same-name changes in unrelated manifests', () => {
    const removed = change({ manifest: 'web/package.json', ecosystem: 'npm' });
    const added = change({ manifest: 'api/package.json', ecosystem: 'pypi', action: 'added' });

    const result = findDependencyEcosystemMigrationCandidates(binding, input([removed, added]));

    expect(result).toMatchObject({
      evidenceLevel: 'static_tool',
      completeness: 'complete',
      status: 'complete',
      candidates: [],
    });
  });

  it('ignores same-ecosystem upgrades and one-sided changes', () => {
    const sameEcoRemoved = change({ ecosystem: 'npm', version: '1.0.0', action: 'removed' });
    const sameEcoAdded = change({ ecosystem: 'npm', version: '2.0.0', action: 'added' });
    const onlyRemoved = change({ packageName: 'gone', ecosystem: 'npm', action: 'removed' });
    const onlyAdded = change({ packageName: 'fresh', ecosystem: 'pypi', action: 'added' });

    const result = findDependencyEcosystemMigrationCandidates(
      binding,
      input([sameEcoRemoved, sameEcoAdded, onlyRemoved, onlyAdded]),
    );

    expect(result.candidates).toEqual([]);
  });

  it('keeps multiple candidates grouped without constructing a Cartesian product', () => {
    const changes = [
      change({ ecosystem: 'npm', action: 'removed', version: '1.0.0', source: 's1' }),
      change({ ecosystem: 'rubygems', action: 'removed', version: '1.0.0', source: 's2' }),
      change({ ecosystem: 'cargo', action: 'added', version: '2.0.0', source: 's3' }),
      change({ ecosystem: 'pypi', action: 'added', version: '2.0.0', source: 's4' }),
    ];

    const result = findDependencyEcosystemMigrationCandidates(binding, input(changes));

    expect(result.candidates).toHaveLength(1);
    const group = result.candidates[0]!;
    expect(group.candidateKind).toBe('ambiguous_mixed');
    expect(group.classification).toBe('possible_classification_change');
    expect(group.removed).toHaveLength(2);
    expect(group.added).toHaveLength(2);
    expect(group.removed.map((entry) => entry.ecosystem)).toEqual(['npm', 'rubygems']);
    expect(group.added.map((entry) => entry.ecosystem)).toEqual(['cargo', 'pypi']);
  });

  it('marks mixed same-ecosystem and cross-ecosystem changes in the same group as ambiguous_mixed', () => {
    const changes = [
      change({ ecosystem: 'npm', action: 'removed', version: '1.0.0' }),
      change({ ecosystem: 'npm', action: 'added', version: '2.0.0' }),
      change({ ecosystem: 'pypi', action: 'added', version: '1.0.0' }),
    ];

    const result = findDependencyEcosystemMigrationCandidates(binding, input(changes));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      candidateKind: 'ambiguous_mixed',
      classification: 'possible_classification_change',
      removed: [{ ecosystem: 'npm', version: '1.0.0' }],
      added: [
        { ecosystem: 'npm', version: '2.0.0' },
        { ecosystem: 'pypi', version: '1.0.0' },
      ],
    });
  });

  it('suppresses definitive pairing when the delta is incomplete', () => {
    const removed = change({ ecosystem: 'npm', action: 'removed', version: '1.0.0' });
    const added = change({ ecosystem: 'pypi', action: 'added', version: '1.0.0' });

    const result = findDependencyEcosystemMigrationCandidates(
      binding,
      input([removed, added], false),
    );

    expect(result).toMatchObject({
      evidenceLevel: 'static_tool',
      completeness: 'incomplete',
      status: 'inconclusive',
      candidates: [
        {
          packageName: 'widget',
          manifest: 'package.json',
          candidateKind: 'incomplete_delta',
          classification: 'possible_classification_change',
          removed: [{ ecosystem: 'npm', version: '1.0.0' }],
          added: [{ ecosystem: 'pypi', version: '1.0.0' }],
        },
      ],
    });
  });

  it('deduplicates exact duplicate inputs and produces identical output for shuffled inputs', () => {
    const base = [
      change({ manifest: 'b/package.json', packageName: 'zeta', ecosystem: 'npm' }),
      change({
        manifest: 'b/package.json',
        packageName: 'zeta',
        ecosystem: 'pypi',
        action: 'added',
      }),
      change({ manifest: 'a/package.json', packageName: 'alpha', ecosystem: 'cargo' }),
      change({
        manifest: 'a/package.json',
        packageName: 'alpha',
        ecosystem: 'npm',
        action: 'added',
      }),
    ];
    const duplicated = [...base, base[0]!, base[2]!, base[1]!];
    const shuffled = [...duplicated].reverse();

    const first = findDependencyEcosystemMigrationCandidates(binding, input(base));
    const second = findDependencyEcosystemMigrationCandidates(binding, input(duplicated));
    const third = findDependencyEcosystemMigrationCandidates(binding, input(shuffled));

    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(first.candidates.map((c) => `${c.manifest}:${c.packageName}`)).toEqual([
      'a/package.json:alpha',
      'b/package.json:zeta',
    ]);
  });

  it('rejects stale bindings and conflicting duplicates via normalizeDependencyReviewDelta', () => {
    const stale = { ...binding, headSha: 'c'.repeat(40) };
    expect(() =>
      findDependencyEcosystemMigrationCandidates(binding, { ...input([]), binding: stale }),
    ).toThrow('invalid dependency review input');

    expect(() =>
      findDependencyEcosystemMigrationCandidates(
        binding,
        input([change({ baseSha: 'd'.repeat(40) })]),
      ),
    ).toThrow('invalid dependency review input');

    expect(() =>
      findDependencyEcosystemMigrationCandidates(
        binding,
        input([change({ repository: 'other/service' })]),
      ),
    ).toThrow('invalid dependency review input');

    expect(() =>
      findDependencyEcosystemMigrationCandidates(
        binding,
        input([change({ version: '1.0.0' }), change({ version: '2.0.0' })]),
      ),
    ).toThrow('invalid dependency review input');
  });

  it('returns only repository and revision fields from the trusted binding', () => {
    const trusted = { ...binding, extra: 'ignored' };
    const result = findDependencyEcosystemMigrationCandidates(trusted, input([]));

    expect(result.binding).toEqual(binding);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.candidates).toEqual([]);
  });

  it('enforces the normalizer input bound before grouping', () => {
    const oversized = Array<DependencyReviewChange>(10_001).fill(change());
    expect(() => findDependencyEcosystemMigrationCandidates(binding, input(oversized))).toThrow(
      'invalid dependency review input',
    );
  });

  it('handles case-sensitive ecosystem names as distinct ecosystems', () => {
    const removed = change({ ecosystem: 'npm', action: 'removed' });
    const added = change({ ecosystem: 'Npm', action: 'added' });

    const result = findDependencyEcosystemMigrationCandidates(binding, input([removed, added]));

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      candidateKind: 'unambiguous_one_for_one',
      removed: [{ ecosystem: 'npm' }],
      added: [{ ecosystem: 'Npm' }],
    });
  });

  it('returns inconclusive empty result for incomplete empty delta', () => {
    expect(findDependencyEcosystemMigrationCandidates(binding, input([], false))).toMatchObject({
      evidenceLevel: 'static_tool',
      completeness: 'incomplete',
      status: 'inconclusive',
      candidates: [],
    });
  });
});
