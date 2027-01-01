import type { GoBuildProfile, GoProfileObservation } from './go-build-profile-cycles.js';
import type { GoImportRevision, GoPackageObservation } from './go-import-graph.js';

const PROFILE_LIMIT = 64;
const TAG_LIMIT = 64;
const TAG_LENGTH_LIMIT = 128;
const TARGET_LENGTH_LIMIT = 64;
const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;
const PATH_LIMIT = 512;

export interface GoProfilePairComparison {
  /** Caller-designated standard build profile identity. */
  readonly standard: GoBuildProfile;
  /** Caller-designated comparison build profile identity. */
  readonly comparison: GoBuildProfile;
  /** Caller-selected entry package import paths for reachability traversal. */
  readonly entryPackages: readonly string[];
}

export interface GoProfileDependencyLeakageInput {
  readonly base: readonly GoProfileObservation[];
  readonly head: readonly GoProfileObservation[];
  readonly comparisons: readonly GoProfilePairComparison[];
}

export interface GoProfileDependencyLeak {
  readonly dependency: string;
  /** Stable shortest path from an entry package in the head standard profile. */
  readonly witness: readonly string[];
  /** Stable shortest path from an entry package in the base comparison profile. */
  readonly comparisonWitness: readonly string[];
}

export type GoProfileDependencyLeakageDiagnostic =
  | 'missing-standard-profile'
  | 'missing-comparison-profile'
  | 'conflicting-duplicate'
  | 'same-profile'
  | 'missing-entry-package'
  | 'inconclusive';

export interface GoProfileDependencyLeakageEntry {
  readonly standard: GoBuildProfile;
  readonly comparison: GoBuildProfile;
  readonly entryPackages: readonly string[];
  readonly status: 'complete' | 'inconclusive' | 'missing-counterpart';
  readonly leakedDependencies: readonly GoProfileDependencyLeak[];
  readonly diagnostic?: GoProfileDependencyLeakageDiagnostic;
}

export interface GoProfileDependencyLeakageResult {
  readonly evidenceCeiling: 'static_tool';
  readonly comparisons: readonly GoProfileDependencyLeakageEntry[];
  readonly diagnostics?: readonly ['invalid-input'];
}

interface NormalizedComparison {
  readonly standard: GoBuildProfile;
  readonly standardKey: string;
  readonly comparison: GoBuildProfile;
  readonly comparisonKey: string;
  readonly entryPackages: readonly string[];
  readonly sortKey: string;
}

interface CollectedProfile {
  readonly profile: GoBuildProfile;
  readonly revision: GoImportRevision;
  conflict: boolean;
}

type ReachabilityGraph = Map<string, readonly string[]>;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validTarget(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_]+$/.test(value) &&
    value.length <= TARGET_LENGTH_LIMIT
  );
}

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeProfile(profile: GoBuildProfile): GoBuildProfile | undefined {
  if (!profile || typeof profile !== 'object') return undefined;
  if (!validTarget(profile.targetOS) || !validTarget(profile.architecture)) return undefined;
  if (!Array.isArray(profile.buildTags) || profile.buildTags.length > TAG_LIMIT) return undefined;
  if (
    !profile.buildTags.every(
      (tag) =>
        typeof tag === 'string' &&
        tag.length > 0 &&
        tag.length <= TAG_LENGTH_LIMIT &&
        /^[A-Za-z0-9_.]+$/.test(tag),
    )
  )
    return undefined;
  return {
    targetOS: profile.targetOS,
    architecture: profile.architecture,
    buildTags: [...new Set(profile.buildTags)].sort(compareText),
  };
}

function profileKey(profile: GoBuildProfile): string {
  return JSON.stringify([profile.targetOS, profile.architecture, profile.buildTags]);
}

function revisionFingerprint(revision: GoImportRevision): string {
  if (!revision || typeof revision !== 'object' || !revision.inventory) return 'invalid';
  const packages = Array.isArray(revision.inventory.packages)
    ? revision.inventory.packages
        .map((row) => ({
          importPath: row?.importPath,
          imports: Array.isArray(row?.imports) ? [...row.imports].sort(compareText) : row?.imports,
          error: row?.error,
        }))
        .sort((a, b) => compareText(String(a.importPath), String(b.importPath)))
    : revision.inventory.packages;
  return JSON.stringify({
    complete: revision.inventory.complete,
    packages,
    inScope: Array.isArray(revision.inScope)
      ? [...revision.inScope].sort(compareText)
      : revision.inScope,
    externalDependencies: Array.isArray(revision.externalDependencies)
      ? [...revision.externalDependencies].sort(compareText)
      : revision.externalDependencies,
  });
}

function collectProfiles(
  observations: readonly GoProfileObservation[],
): Map<string, CollectedProfile> | undefined {
  if (!Array.isArray(observations) || observations.length > PROFILE_LIMIT) return undefined;
  const profiles = new Map<string, CollectedProfile>();
  for (const observation of observations) {
    if (!observation || typeof observation !== 'object') return undefined;
    const profile = normalizeProfile(observation);
    if (!profile) return undefined;
    const key = profileKey(profile);
    const existing = profiles.get(key);
    if (existing) {
      if (revisionFingerprint(existing.revision) !== revisionFingerprint(observation.revision))
        existing.conflict = true;
    } else {
      profiles.set(key, { profile, revision: observation.revision, conflict: false });
    }
  }
  return profiles;
}

function normalizeComparisons(
  raw: readonly GoProfilePairComparison[],
): NormalizedComparison[] | undefined {
  if (!Array.isArray(raw) || raw.length > PROFILE_LIMIT) return undefined;
  const seen = new Set<string>();
  const normalized: NormalizedComparison[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return undefined;
    const standard = normalizeProfile(item.standard);
    const comparison = normalizeProfile(item.comparison);
    if (!standard || !comparison) return undefined;
    if (
      !Array.isArray(item.entryPackages) ||
      item.entryPackages.length === 0 ||
      item.entryPackages.length > PACKAGE_LIMIT
    )
      return undefined;
    const entrySet = new Set<string>();
    for (const entry of item.entryPackages) {
      if (!validPath(entry)) return undefined;
      entrySet.add(entry);
    }
    const standardKey = profileKey(standard);
    const comparisonKey = profileKey(comparison);
    const entryPackages = [...entrySet].sort(compareText);
    const sortKey = JSON.stringify([standardKey, comparisonKey, entryPackages]);
    if (seen.has(sortKey)) continue;
    seen.add(sortKey);
    normalized.push({ standard, standardKey, comparison, comparisonKey, entryPackages, sortKey });
  }
  return normalized.sort((a, b) => compareText(a.sortKey, b.sortKey));
}

function buildReachabilityGraph(revision: GoImportRevision): ReachabilityGraph | undefined {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !revision.inventory ||
    revision.inventory.complete !== true ||
    !Array.isArray(revision.inventory.packages) ||
    revision.inventory.packages.length > PACKAGE_LIMIT ||
    !Array.isArray(revision.inScope) ||
    revision.inScope.length > PACKAGE_LIMIT ||
    !Array.isArray(revision.externalDependencies) ||
    revision.externalDependencies.length > PACKAGE_LIMIT
  )
    return undefined;

  const packages = new Map<string, GoPackageObservation>();
  let importsSeen = 0;
  for (const observation of revision.inventory.packages) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      !validPath(observation.importPath) ||
      packages.has(observation.importPath) ||
      !Array.isArray(observation.imports) ||
      (observation.error !== undefined && observation.error !== '')
    )
      return undefined;
    importsSeen += observation.imports.length;
    if (importsSeen > IMPORT_LIMIT) return undefined;
    if (!observation.imports.every(validPath)) return undefined;
    packages.set(observation.importPath, observation);
  }

  const scope = new Set<string>();
  for (const path of revision.inScope) {
    if (!validPath(path) || scope.has(path) || !packages.has(path)) return undefined;
    scope.add(path);
  }

  const external = new Set<string>();
  for (const path of revision.externalDependencies) {
    if (!validPath(path) || external.has(path) || scope.has(path)) return undefined;
    external.add(path);
  }

  const graph: ReachabilityGraph = new Map();
  for (const modulePath of [...scope].sort(compareText)) {
    const observation = packages.get(modulePath)!;
    const edgeSet = new Set<string>();
    // Only traverse `observation.imports`; test-only import fields are excluded.
    for (const target of observation.imports) {
      if (!scope.has(target) && !external.has(target)) return undefined;
      edgeSet.add(target);
      if (external.has(target) && !graph.has(target)) graph.set(target, []);
    }
    graph.set(modulePath, [...edgeSet].sort(compareText));
  }
  return graph;
}

function reachableParents(
  graph: ReachabilityGraph,
  entryPackages: readonly string[],
): Map<string, string | null> {
  const parents = new Map<string, string | null>();
  const queue: string[] = [];
  for (const entry of entryPackages) {
    parents.set(entry, null);
    queue.push(entry);
  }
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index]!;
    const neighbors = graph.get(node) ?? [];
    for (const target of neighbors) {
      if (!parents.has(target)) {
        parents.set(target, node);
        queue.push(target);
      }
    }
  }
  return parents;
}

function buildWitness(parents: Map<string, string | null>, target: string): string[] {
  const witness: string[] = [];
  let current: string | null | undefined = target;
  while (current !== null && current !== undefined) {
    witness.push(current);
    current = parents.get(current);
  }
  return witness.reverse();
}

function invalidInput(): GoProfileDependencyLeakageResult {
  return {
    evidenceCeiling: 'static_tool',
    comparisons: [],
    diagnostics: ['invalid-input'],
  };
}

/**
 * Compares package reachability across caller-designated Go build profile pairs
 * to find dependencies newly reachable in the standard profile that were
 * previously confined to the comparison profile. Does not invoke `go list`.
 */
export function compareGoProfileDependencyLeakage(
  input: GoProfileDependencyLeakageInput,
): GoProfileDependencyLeakageResult {
  if (!input || typeof input !== 'object') return invalidInput();
  let baseProfiles: Map<string, CollectedProfile> | undefined;
  let headProfiles: Map<string, CollectedProfile> | undefined;
  let normalizedComparisons: NormalizedComparison[] | undefined;
  try {
    baseProfiles = collectProfiles(input.base);
    headProfiles = collectProfiles(input.head);
    normalizedComparisons = normalizeComparisons(input.comparisons);
  } catch {
    return invalidInput();
  }
  if (!baseProfiles || !headProfiles || !normalizedComparisons) return invalidInput();

  const comparisons: GoProfileDependencyLeakageEntry[] = [];
  for (const item of normalizedComparisons) {
    const baseEntry = {
      standard: item.standard,
      comparison: item.comparison,
      entryPackages: item.entryPackages,
    };

    if (item.standardKey === item.comparisonKey) {
      comparisons.push({
        ...baseEntry,
        status: 'inconclusive',
        leakedDependencies: [],
        diagnostic: 'same-profile',
      });
      continue;
    }

    const baseStandard = baseProfiles.get(item.standardKey);
    const headStandard = headProfiles.get(item.standardKey);
    const baseComparison = baseProfiles.get(item.comparisonKey);

    if (!baseStandard || !headStandard) {
      comparisons.push({
        ...baseEntry,
        status: 'missing-counterpart',
        leakedDependencies: [],
        diagnostic: 'missing-standard-profile',
      });
      continue;
    }

    if (!baseComparison) {
      comparisons.push({
        ...baseEntry,
        status: 'missing-counterpart',
        leakedDependencies: [],
        diagnostic: 'missing-comparison-profile',
      });
      continue;
    }

    if (baseStandard.conflict || headStandard.conflict || baseComparison.conflict) {
      comparisons.push({
        ...baseEntry,
        status: 'inconclusive',
        leakedDependencies: [],
        diagnostic: 'conflicting-duplicate',
      });
      continue;
    }

    const stdBeforeGraph = buildReachabilityGraph(baseStandard.revision);
    const stdAfterGraph = buildReachabilityGraph(headStandard.revision);
    const cmpBeforeGraph = buildReachabilityGraph(baseComparison.revision);

    if (!stdBeforeGraph || !stdAfterGraph || !cmpBeforeGraph) {
      comparisons.push({
        ...baseEntry,
        status: 'inconclusive',
        leakedDependencies: [],
        diagnostic: 'inconclusive',
      });
      continue;
    }

    const hasAllEntries = item.entryPackages.every(
      (entry) => stdBeforeGraph.has(entry) && stdAfterGraph.has(entry) && cmpBeforeGraph.has(entry),
    );
    if (!hasAllEntries) {
      comparisons.push({
        ...baseEntry,
        status: 'inconclusive',
        leakedDependencies: [],
        diagnostic: 'missing-entry-package',
      });
      continue;
    }

    const stdBefore = reachableParents(stdBeforeGraph, item.entryPackages);
    const stdAfter = reachableParents(stdAfterGraph, item.entryPackages);
    const cmpBefore = reachableParents(cmpBeforeGraph, item.entryPackages);

    const leakedDependencies: GoProfileDependencyLeak[] = [];
    for (const dependency of [...stdAfter.keys()].sort(compareText)) {
      if (cmpBefore.has(dependency) && !stdBefore.has(dependency)) {
        leakedDependencies.push({
          dependency,
          witness: buildWitness(stdAfter, dependency),
          comparisonWitness: buildWitness(cmpBefore, dependency),
        });
      }
    }

    comparisons.push({
      ...baseEntry,
      status: 'complete',
      leakedDependencies,
    });
  }

  return { evidenceCeiling: 'static_tool', comparisons };
}
