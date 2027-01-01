import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewInput,
} from './dependency-review-delta.js';

export const DEPENDENCY_ECOSYSTEM_MIGRATION_CANDIDATES_VERSION = '1.0.0';

export type DependencyEcosystemMigrationCandidateKind =
  'unambiguous_one_for_one' | 'ambiguous_mixed' | 'incomplete_delta';

export interface DependencyEcosystemMigrationObservation {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  readonly version: string;
  readonly source: string;
}

export interface DependencyEcosystemMigrationCandidateGroup {
  readonly packageName: string;
  readonly manifest: string;
  readonly candidateKind: DependencyEcosystemMigrationCandidateKind;
  readonly classification: 'possible_classification_change';
  readonly removed: readonly DependencyEcosystemMigrationObservation[];
  readonly added: readonly DependencyEcosystemMigrationObservation[];
  readonly note: string;
}

export interface DependencyEcosystemMigrationCandidatesResult {
  readonly analyzerVersion: typeof DEPENDENCY_ECOSYSTEM_MIGRATION_CANDIDATES_VERSION;
  readonly binding: DependencyReviewBinding;
  readonly evidenceLevel: 'static_tool';
  readonly completeness: 'complete' | 'incomplete';
  readonly status: 'complete' | 'inconclusive';
  readonly candidates: readonly DependencyEcosystemMigrationCandidateGroup[];
}

const NOTES: Readonly<Record<DependencyEcosystemMigrationCandidateKind, string>> = Object.freeze({
  unambiguous_one_for_one:
    'Single removed and single added observation share the exact package name and manifest across different ecosystems; review as a possible classification change without assuming equivalence or migration.',
  ambiguous_mixed:
    'Multiple removed or added observations share the exact package name and manifest with differing ecosystems; kept grouped without pairing as a possible classification change.',
  incomplete_delta:
    'Incomplete delta suppresses definitive pairing; observed removed and added records sharing the exact package name and manifest across different ecosystems are presented for review without assuming equivalence or migration.',
});

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function compareObservations(
  left: DependencyEcosystemMigrationObservation,
  right: DependencyEcosystemMigrationObservation,
): number {
  return (
    compareStrings(left.ecosystem, right.ecosystem) ||
    compareStrings(left.packageName, right.packageName) ||
    compareStrings(left.version, right.version) ||
    compareStrings(left.source, right.source)
  );
}

function hasCrossEcosystemDifference(
  removed: readonly DependencyEcosystemMigrationObservation[],
  added: readonly DependencyEcosystemMigrationObservation[],
): boolean {
  if (removed.length === 0 || added.length === 0) return false;
  const removedEcosystems = new Set(removed.map((entry) => entry.ecosystem));
  const addedEcosystems = new Set(added.map((entry) => entry.ecosystem));
  if (
    removedEcosystems.size === 1 &&
    addedEcosystems.size === 1 &&
    removedEcosystems.has(added[0]!.ecosystem)
  ) {
    return false;
  }
  return true;
}

/**
 * Group removed and added observations sharing an exact package name and manifest
 * across differing ecosystems without inferring package equivalence or migration.
 */
export function findDependencyEcosystemMigrationCandidates(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): DependencyEcosystemMigrationCandidatesResult {
  const delta = normalizeDependencyReviewDelta(trusted, input);

  const byManifestAndPackage = new Map<
    string,
    {
      readonly manifest: string;
      readonly packageName: string;
      readonly removed: DependencyEcosystemMigrationObservation[];
      readonly added: DependencyEcosystemMigrationObservation[];
    }
  >();

  for (const change of delta.changes) {
    const key = JSON.stringify([change.manifest, change.packageName]);
    let bucket = byManifestAndPackage.get(key);
    if (!bucket) {
      bucket = {
        manifest: change.manifest,
        packageName: change.packageName,
        removed: [],
        added: [],
      };
      byManifestAndPackage.set(key, bucket);
    }
    const observation: DependencyEcosystemMigrationObservation = Object.freeze({
      ecosystem: change.ecosystem,
      packageName: change.packageName,
      manifest: change.manifest,
      version: change.version,
      source: change.source,
    });
    if (change.action === 'removed') bucket.removed.push(observation);
    else bucket.added.push(observation);
  }

  const candidates: DependencyEcosystemMigrationCandidateGroup[] = [];
  for (const bucket of byManifestAndPackage.values()) {
    if (!hasCrossEcosystemDifference(bucket.removed, bucket.added)) continue;

    const removed = Object.freeze([...bucket.removed].sort(compareObservations));
    const added = Object.freeze([...bucket.added].sort(compareObservations));
    const candidateKind: DependencyEcosystemMigrationCandidateKind = !delta.complete
      ? 'incomplete_delta'
      : removed.length === 1 && added.length === 1
        ? 'unambiguous_one_for_one'
        : 'ambiguous_mixed';

    candidates.push(
      Object.freeze({
        packageName: bucket.packageName,
        manifest: bucket.manifest,
        candidateKind,
        classification: 'possible_classification_change',
        removed,
        added,
        note: NOTES[candidateKind],
      }),
    );
  }

  candidates.sort(
    (left, right) =>
      compareStrings(left.manifest, right.manifest) ||
      compareStrings(left.packageName, right.packageName),
  );

  const { repository, baseSha, headSha } = delta.binding;
  return Object.freeze({
    analyzerVersion: DEPENDENCY_ECOSYSTEM_MIGRATION_CANDIDATES_VERSION,
    binding: Object.freeze({ repository, baseSha, headSha }),
    evidenceLevel: 'static_tool',
    completeness: delta.complete ? 'complete' : 'incomplete',
    status: delta.complete ? 'complete' : 'inconclusive',
    candidates: Object.freeze(candidates),
  });
}
