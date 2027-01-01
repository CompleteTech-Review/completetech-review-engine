import type {
  DependencyReviewBinding,
  NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';
import {
  analyzeDependencyVersionCoexistence,
  type DependencyBaseInventory,
  type DependencyCoexistenceEntry,
  type DependencyVersionOccurrence,
} from './dependency-version-coexistence.js';

/** Static convergence analysis for resolved dependency version splits in SupplyShield. */
export const DEPENDENCY_VERSION_CONVERGENCE_VERSION = '1.0.0';

const STATIC_DISCLAIMERS: readonly string[] = Object.freeze([
  'Static evidence only: classifies exact version string convergence without inferring semantic, ABI, or runtime compatibility or version ordering.',
  'No packages, registries, advisories, or live GitHub endpoints were fetched.',
  'Completeness flags are caller-supplied and not independently verified by this analyzer.',
]);

export type DependencyVersionConvergenceOutcome =
  | 'converged_retained'
  | 'single_surviving'
  | 'retained_with_new'
  | 'replaced_by_new'
  | 'removed_all';

export interface RetainedManifestConvergence {
  readonly manifest: string;
  readonly baseVersion: string;
  readonly baseSource: string;
  readonly headVersion: string;
  readonly headSource: string;
  readonly versionChanged: boolean;
  readonly sourceChanged: boolean;
}

export interface ManifestVersionOccurrence {
  readonly manifest: string;
  readonly version: string;
  readonly source: string;
}

export interface DependencyVersionConvergenceEntry {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly outcome: DependencyVersionConvergenceOutcome;
  readonly headVersion: string | null;
  readonly baseVersions: readonly string[];
  readonly retainedManifests: readonly RetainedManifestConvergence[];
  readonly departedManifests: readonly ManifestVersionOccurrence[];
  readonly addedManifests: readonly ManifestVersionOccurrence[];
}

export interface DependencyVersionConvergenceSummary {
  readonly baseCoordinateCount: number;
  readonly headCoordinateCount: number | null;
  readonly deltaChangeCount: number;
  readonly resolvedSplitCount: number;
  readonly convergedRetainedCount: number;
  readonly singleSurvivingCount: number;
  readonly retainedWithNewCount: number;
  readonly replacedByNewCount: number;
  readonly removedAllCount: number;
}

export interface DependencyVersionConvergenceReport {
  readonly analyzerVersion: typeof DEPENDENCY_VERSION_CONVERGENCE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly binding: DependencyReviewBinding;
  readonly status: 'complete' | 'inconclusive';
  readonly baseComplete: boolean;
  readonly deltaComplete: boolean;
  readonly resolutions: readonly DependencyVersionConvergenceEntry[];
  readonly summary: DependencyVersionConvergenceSummary;
  readonly disclaimers: readonly string[];
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function classifyOutcome(
  retainedCount: number,
  addedCount: number,
): DependencyVersionConvergenceOutcome {
  if (retainedCount === 0 && addedCount === 0) return 'removed_all';
  if (retainedCount === 0) return 'replaced_by_new';
  if (retainedCount === 1 && addedCount === 0) return 'single_surviving';
  if (retainedCount === 1) return 'retained_with_new';
  return 'converged_retained';
}

function buildManifestOccurrenceMap(
  occurrences: readonly DependencyVersionOccurrence[],
): Map<string, DependencyVersionOccurrence> {
  const byManifest = new Map<string, DependencyVersionOccurrence>();
  for (const occurrence of occurrences) {
    byManifest.set(occurrence.manifest, occurrence);
  }
  return byManifest;
}

function buildEntry(entry: DependencyCoexistenceEntry): DependencyVersionConvergenceEntry {
  const baseByManifest = buildManifestOccurrenceMap(entry.baseOccurrences);
  const headByManifest = buildManifestOccurrenceMap(entry.headOccurrences);
  const allManifests = [...new Set([...baseByManifest.keys(), ...headByManifest.keys()])].sort(
    compareStrings,
  );

  const retainedManifests: RetainedManifestConvergence[] = [];
  const departedManifests: ManifestVersionOccurrence[] = [];
  const addedManifests: ManifestVersionOccurrence[] = [];

  for (const manifest of allManifests) {
    const baseOcc = baseByManifest.get(manifest);
    const headOcc = headByManifest.get(manifest);

    if (baseOcc && headOcc) {
      retainedManifests.push(
        Object.freeze({
          manifest,
          baseVersion: baseOcc.version,
          baseSource: baseOcc.source,
          headVersion: headOcc.version,
          headSource: headOcc.source,
          versionChanged: baseOcc.version !== headOcc.version,
          sourceChanged: baseOcc.source !== headOcc.source,
        }),
      );
    } else if (baseOcc) {
      departedManifests.push(
        Object.freeze({
          manifest,
          version: baseOcc.version,
          source: baseOcc.source,
        }),
      );
    } else if (headOcc) {
      addedManifests.push(
        Object.freeze({
          manifest,
          version: headOcc.version,
          source: headOcc.source,
        }),
      );
    }
  }

  return Object.freeze({
    ecosystem: entry.ecosystem,
    packageName: entry.packageName,
    outcome: classifyOutcome(retainedManifests.length, addedManifests.length),
    headVersion: entry.headVersions[0] ?? null,
    baseVersions: Object.freeze([...entry.baseVersions]),
    retainedManifests: Object.freeze(retainedManifests),
    departedManifests: Object.freeze(departedManifests),
    addedManifests: Object.freeze(addedManifests),
  });
}

/**
 * Reconcile resolved dependency version splits via `analyzeDependencyVersionCoexistence`
 * to explain whether manifests actually converged onto one exact version, survived alone,
 * were replaced by newly participating manifests, or were completely removed.
 */
export function analyzeDependencyVersionConvergence(
  trusted: DependencyReviewBinding,
  base: DependencyBaseInventory,
  delta: NormalizedDependencyReviewDelta,
): DependencyVersionConvergenceReport {
  const coexistence = analyzeDependencyVersionCoexistence(trusted, base, delta);

  if (coexistence.status === 'inconclusive') {
    return Object.freeze({
      analyzerVersion: DEPENDENCY_VERSION_CONVERGENCE_VERSION,
      evidenceLevel: 'static_tool',
      binding: coexistence.binding,
      status: 'inconclusive',
      baseComplete: coexistence.baseComplete,
      deltaComplete: coexistence.deltaComplete,
      resolutions: Object.freeze([]),
      summary: Object.freeze({
        baseCoordinateCount: coexistence.summary.baseCoordinateCount,
        headCoordinateCount: null,
        deltaChangeCount: coexistence.summary.deltaChangeCount,
        resolvedSplitCount: 0,
        convergedRetainedCount: 0,
        singleSurvivingCount: 0,
        retainedWithNewCount: 0,
        replacedByNewCount: 0,
        removedAllCount: 0,
      }),
      disclaimers: STATIC_DISCLAIMERS,
    });
  }

  const resolutions = coexistence.resolvedSplits.map(buildEntry);
  resolutions.sort((left, right) => {
    const byEcosystem = compareStrings(left.ecosystem, right.ecosystem);
    if (byEcosystem !== 0) return byEcosystem;
    return compareStrings(left.packageName, right.packageName);
  });

  let convergedRetainedCount = 0;
  let singleSurvivingCount = 0;
  let retainedWithNewCount = 0;
  let replacedByNewCount = 0;
  let removedAllCount = 0;

  for (const resolution of resolutions) {
    switch (resolution.outcome) {
      case 'converged_retained':
        convergedRetainedCount += 1;
        break;
      case 'single_surviving':
        singleSurvivingCount += 1;
        break;
      case 'retained_with_new':
        retainedWithNewCount += 1;
        break;
      case 'replaced_by_new':
        replacedByNewCount += 1;
        break;
      case 'removed_all':
        removedAllCount += 1;
        break;
    }
  }

  return Object.freeze({
    analyzerVersion: DEPENDENCY_VERSION_CONVERGENCE_VERSION,
    evidenceLevel: 'static_tool',
    binding: coexistence.binding,
    status: 'complete',
    baseComplete: true,
    deltaComplete: true,
    resolutions: Object.freeze(resolutions),
    summary: Object.freeze({
      baseCoordinateCount: coexistence.summary.baseCoordinateCount,
      headCoordinateCount: coexistence.summary.headCoordinateCount,
      deltaChangeCount: coexistence.summary.deltaChangeCount,
      resolvedSplitCount: resolutions.length,
      convergedRetainedCount,
      singleSurvivingCount,
      retainedWithNewCount,
      replacedByNewCount,
      removedAllCount,
    }),
    disclaimers: STATIC_DISCLAIMERS,
  });
}
