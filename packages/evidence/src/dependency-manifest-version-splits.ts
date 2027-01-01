import type {
  DependencyCoexistenceEntry,
  DependencyVersionCoexistenceReport,
} from './dependency-version-coexistence.js';

export const DEPENDENCY_MANIFEST_VERSION_SPLITS_VERSION = '1.0.0';

export interface DependencyManifestVersionChange {
  readonly manifest: string;
  readonly baseVersion: string;
  readonly headVersion: string;
}

export interface DependencyManifestVersionSplitEntry {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly baseVersions: readonly string[];
  readonly headVersions: readonly string[];
  readonly retainedManifestChanges: readonly DependencyManifestVersionChange[];
  readonly addedManifests: readonly string[];
  readonly removedManifests: readonly string[];
  readonly redistribution: 'unchanged' | 'version_exchange' | 'version_count_change';
}

export interface DependencyManifestVersionSplitsReport {
  readonly analyzerVersion: typeof DEPENDENCY_MANIFEST_VERSION_SPLITS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly binding: DependencyVersionCoexistenceReport['binding'];
  readonly status: 'complete' | 'inconclusive';
  readonly entries: readonly DependencyManifestVersionSplitEntry[];
  readonly uncertainty: readonly string[];
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function summarize(entry: DependencyCoexistenceEntry): DependencyManifestVersionSplitEntry {
  const base = new Map(entry.baseOccurrences.map((item) => [item.manifest, item.version]));
  const head = new Map(entry.headOccurrences.map((item) => [item.manifest, item.version]));
  const retainedManifestChanges = [...base]
    .filter(([manifest, version]) => head.has(manifest) && head.get(manifest) !== version)
    .map(([manifest, baseVersion]) => ({ manifest, baseVersion, headVersion: head.get(manifest)! }))
    .sort((left, right) => compare(left.manifest, right.manifest));
  const addedManifests = [...head.keys()].filter((manifest) => !base.has(manifest)).sort(compare);
  const removedManifests = [...base.keys()].filter((manifest) => !head.has(manifest)).sort(compare);
  const counts = (versions: readonly string[], occurrences: readonly { version: string }[]) =>
    new Map(
      versions.map((version) => [
        version,
        occurrences.filter((item) => item.version === version).length,
      ]),
    );
  const baseCounts = counts(entry.baseVersions, entry.baseOccurrences);
  const headCounts = counts(entry.headVersions, entry.headOccurrences);
  const version_exchange =
    retainedManifestChanges.length > 0 &&
    [...new Set([...baseCounts.keys(), ...headCounts.keys()])].every(
      (version) => (baseCounts.get(version) ?? 0) === (headCounts.get(version) ?? 0),
    );
  return Object.freeze({
    ecosystem: entry.ecosystem,
    packageName: entry.packageName,
    baseVersions: Object.freeze([...entry.baseVersions]),
    headVersions: Object.freeze([...entry.headVersions]),
    retainedManifestChanges: Object.freeze(
      retainedManifestChanges.map((item) => Object.freeze(item)),
    ),
    addedManifests: Object.freeze(addedManifests),
    removedManifests: Object.freeze(removedManifests),
    redistribution:
      retainedManifestChanges.length === 0 &&
      addedManifests.length === 0 &&
      removedManifests.length === 0
        ? 'unchanged'
        : version_exchange
          ? 'version_exchange'
          : 'version_count_change',
  });
}

/** Describes observed manifest redistribution for unchanged exact-version splits. */
export function analyzeDependencyManifestVersionSplits(
  coexistence: DependencyVersionCoexistenceReport,
): DependencyManifestVersionSplitsReport {
  if (!coexistence || typeof coexistence !== 'object' || !coexistence.binding) {
    throw new TypeError('invalid dependency version coexistence report');
  }
  const complete = coexistence.status === 'complete';
  const entries = complete ? coexistence.unchangedSplits.map(summarize) : [];
  return Object.freeze({
    analyzerVersion: DEPENDENCY_MANIFEST_VERSION_SPLITS_VERSION,
    evidenceLevel: 'static_tool',
    binding: coexistence.binding,
    status: complete ? 'complete' : 'inconclusive',
    entries: Object.freeze(entries),
    uncertainty: Object.freeze(
      complete
        ? []
        : ['Base inventory or dependency delta is incomplete; redistribution is not classified.'],
    ),
  });
}
