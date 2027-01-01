import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type DependencyReviewInput,
} from './dependency-review-delta.js';

/** Offline SupplyShield comparison of manifest dependency transition cohorts from a common origin. */
export const DEPENDENCY_TRANSITION_COHORTS_VERSION = '1.0.0';

/** Fixed input and derived comparison bounds aligned with normalizeDependencyReviewDelta. */
export const DEPENDENCY_TRANSITION_COHORT_LIMITS = Object.freeze({
  maxRecords: 10_000,
  maxTransitions: 5_000,
  maxCohorts: 5_000,
  maxSplits: 2_500,
} as const);

const STATIC_DISCLAIMERS: readonly string[] = Object.freeze([
  'Static delta evidence only: compares exact version and source strings without inferring version ordering, installed dependencies, or risk.',
  'Performs no network, registry, filesystem, advisory, or live GitHub API I/O.',
  'Completeness is caller-supplied and not independently verified; incomplete pages are marked inconclusive.',
]);

export interface DependencyTransitionEndpoint {
  readonly version: string;
  readonly source: string;
}

export interface DependencyTransitionDestination extends DependencyTransitionEndpoint {
  readonly manifests: readonly string[];
}

export interface DependencyTransitionCohort {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly origin: DependencyTransitionEndpoint;
  readonly destinations: readonly DependencyTransitionDestination[];
  readonly divergent: boolean;
  readonly manifestCount: number;
}

export type DependencyUnpairedChange = Omit<DependencyReviewChange, keyof DependencyReviewBinding>;

export interface DependencyTransitionCohortsSummary {
  readonly normalizedChangeCount: number;
  readonly pairedTransitionCount: number;
  readonly unpairedChangeCount: number;
  readonly cohortCount: number;
  readonly splitCount: number;
}

export interface DependencyTransitionCohortsResult {
  readonly analyzerVersion: typeof DEPENDENCY_TRANSITION_COHORTS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly binding: DependencyReviewBinding;
  readonly completeness: 'complete' | 'incomplete';
  readonly status: 'complete' | 'inconclusive';
  readonly cohorts: readonly DependencyTransitionCohort[];
  readonly splits: readonly DependencyTransitionCohort[];
  readonly unpairedChanges: readonly DependencyUnpairedChange[];
  readonly summary: DependencyTransitionCohortsSummary;
  readonly disclaimers: readonly string[];
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareTuples(left: readonly string[], right: readonly string[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const order = compareStrings(left[index]!, right[index]!);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

interface ManifestSlot {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  removed?: DependencyUnpairedChange;
  added?: DependencyUnpairedChange;
}

interface CohortAccumulator {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly originVersion: string;
  readonly originSource: string;
  readonly destinations: Map<string, { version: string; source: string; manifests: Set<string> }>;
}

/**
 * Pair removals and additions within each `(ecosystem, packageName, manifest)` slot, then partition
 * each common `(ecosystem, packageName, origin.version, origin.source)` cohort by exact destination
 * `(version, source)`. Unpaired changes are never paired across manifests, and unrelated origins
 * stay separate even when they share a destination.
 */
export function buildDependencyTransitionCohorts(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): DependencyTransitionCohortsResult {
  if (
    input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    Array.isArray(input.changes) &&
    input.changes.length > DEPENDENCY_TRANSITION_COHORT_LIMITS.maxRecords
  ) {
    throw new Error('invalid dependency review input');
  }

  const delta = normalizeDependencyReviewDelta(trusted, input);
  const bySlot = new Map<string, ManifestSlot>();

  for (const change of delta.changes) {
    const key = JSON.stringify([change.ecosystem, change.packageName, change.manifest]);
    let slot = bySlot.get(key);
    if (!slot) {
      slot = {
        ecosystem: change.ecosystem,
        packageName: change.packageName,
        manifest: change.manifest,
      };
      bySlot.set(key, slot);
    }
    if (change.action === 'removed') {
      slot.removed = change;
    } else {
      slot.added = change;
    }
  }

  const byOrigin = new Map<string, CohortAccumulator>();
  const unpaired: DependencyUnpairedChange[] = [];
  let pairedTransitionCount = 0;

  for (const slot of bySlot.values()) {
    if (!slot.removed || !slot.added) {
      if (slot.removed) unpaired.push(slot.removed);
      if (slot.added) unpaired.push(slot.added);
      continue;
    }

    pairedTransitionCount += 1;
    const originKey = JSON.stringify([
      slot.ecosystem,
      slot.packageName,
      slot.removed.version,
      slot.removed.source,
    ]);
    let cohort = byOrigin.get(originKey);
    if (!cohort) {
      cohort = {
        ecosystem: slot.ecosystem,
        packageName: slot.packageName,
        originVersion: slot.removed.version,
        originSource: slot.removed.source,
        destinations: new Map(),
      };
      byOrigin.set(originKey, cohort);
    }

    const destinationKey = JSON.stringify([slot.added.version, slot.added.source]);
    let destination = cohort.destinations.get(destinationKey);
    if (!destination) {
      destination = {
        version: slot.added.version,
        source: slot.added.source,
        manifests: new Set(),
      };
      cohort.destinations.set(destinationKey, destination);
    }
    destination.manifests.add(slot.manifest);
  }

  const cohorts: DependencyTransitionCohort[] = [...byOrigin.values()]
    .sort((left, right) =>
      compareTuples(
        [left.ecosystem, left.packageName, left.originVersion, left.originSource],
        [right.ecosystem, right.packageName, right.originVersion, right.originSource],
      ),
    )
    .map((cohort) => {
      const destinations: DependencyTransitionDestination[] = [...cohort.destinations.values()]
        .sort((left, right) =>
          compareTuples([left.version, left.source], [right.version, right.source]),
        )
        .map((destination) =>
          Object.freeze({
            version: destination.version,
            source: destination.source,
            manifests: Object.freeze([...destination.manifests].sort(compareStrings)),
          }),
        );
      const manifestCount = destinations.reduce(
        (total, destination) => total + destination.manifests.length,
        0,
      );
      return Object.freeze({
        ecosystem: cohort.ecosystem,
        packageName: cohort.packageName,
        origin: Object.freeze({
          version: cohort.originVersion,
          source: cohort.originSource,
        }),
        destinations: Object.freeze(destinations),
        divergent: destinations.length > 1,
        manifestCount,
      });
    });

  const splits = cohorts.filter((cohort) => cohort.divergent);

  unpaired.sort((left, right) =>
    compareTuples(
      [left.ecosystem, left.packageName, left.manifest, left.action, left.version, left.source],
      [
        right.ecosystem,
        right.packageName,
        right.manifest,
        right.action,
        right.version,
        right.source,
      ],
    ),
  );

  const { repository, baseSha, headSha } = delta.binding;
  const binding = Object.freeze({ repository, baseSha, headSha });

  return Object.freeze({
    analyzerVersion: DEPENDENCY_TRANSITION_COHORTS_VERSION,
    evidenceLevel: 'static_tool',
    binding,
    completeness: delta.complete ? 'complete' : 'incomplete',
    status: delta.complete ? 'complete' : 'inconclusive',
    cohorts: Object.freeze(cohorts),
    splits: Object.freeze(splits),
    unpairedChanges: Object.freeze(unpaired),
    summary: Object.freeze({
      normalizedChangeCount: delta.changes.length,
      pairedTransitionCount,
      unpairedChangeCount: unpaired.length,
      cohortCount: cohorts.length,
      splitCount: splits.length,
    }),
    disclaimers: STATIC_DISCLAIMERS,
  });
}
