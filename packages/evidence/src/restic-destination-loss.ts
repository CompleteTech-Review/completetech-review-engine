/** Offline comparison of declared restic destination coverage across revisions. */
import {
  BACKUP_DESTINATION_COVERAGE_VERSION,
  reviewBackupDestinationCoverage,
  type BackupDestinationCoverageInput,
  type DestinationSourceAssessment,
} from './backup-destination-coverage.js';
import type { RequiredSourcePath } from './backup-exclusion-coverage.js';

export const RESTIC_DESTINATION_LOSS_VERSION = '1.0.0';

export interface ResticDestinationLossInventory {
  readonly inventoryComplete: boolean;
  readonly jobs: BackupDestinationCoverageInput['jobs'];
}

export interface ResticDestinationLossInput {
  readonly requiredSources: readonly RequiredSourcePath[];
  /** The same independently required destination identities apply at both revisions. */
  readonly requiredRepositoryIds: readonly string[];
  readonly base: ResticDestinationLossInventory;
  readonly head: ResticDestinationLossInventory;
}

export type ResticDestinationLossKind = 'excluded' | 'disabled-only' | 'absent' | 'uncertain';

export interface ResticDestinationLoss {
  readonly hostId: string;
  readonly path: string;
  readonly repositoryId: string;
  readonly kind: ResticDestinationLossKind;
  readonly baseStatus: 'covered';
  readonly headStatus: DestinationSourceAssessment['status'];
  readonly coveredSomewhereAtHead: boolean;
  readonly baseCoveringJobs: DestinationSourceAssessment['coveringJobs'];
  readonly headCoveringJobs: DestinationSourceAssessment['coveringJobs'];
  readonly headExcludedJobs: DestinationSourceAssessment['excludedJobs'];
  readonly headDisabledJobs: DestinationSourceAssessment['disabledJobs'];
  readonly headUnknownJobs: DestinationSourceAssessment['unknownJobs'];
  readonly uncertaintyReasons: DestinationSourceAssessment['uncertaintyReasons'];
  readonly missingRepositoryMetadataMayAffectCoverage: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticDestinationLossReport {
  readonly checkerVersion: typeof RESTIC_DESTINATION_LOSS_VERSION;
  readonly destinationCoverageCheckerVersion: typeof BACKUP_DESTINATION_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly ResticDestinationLoss[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'This comparison covers caller-normalized restic configuration observations only and cannot demonstrate backup execution, copy independence, snapshot integrity, recoverability, or restore success.',
  'The same caller-supplied required host/path pairs and opaque repository identities are compared at both revisions; no redundancy policy is inferred.',
  'An incomplete inventory or job without destination identity remains uncertain and is not treated as proven destination removal.',
  'All outputs are model_inferred configuration observations only.',
]);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toCoverageInput(
  input: ResticDestinationLossInput,
  revision: ResticDestinationLossInventory,
): BackupDestinationCoverageInput {
  return {
    inventoryComplete: revision.inventoryComplete,
    requiredSources: input.requiredSources,
    requiredRepositoryIds: input.requiredRepositoryIds,
    jobs: revision.jobs,
  };
}

/** Reports required destinations that lose base coverage while retaining head evidence. */
export function reviewResticDestinationLoss(
  input: ResticDestinationLossInput,
): ResticDestinationLossReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  const base = reviewBackupDestinationCoverage(toCoverageInput(input, input.base));
  const head = reviewBackupDestinationCoverage(toCoverageInput(input, input.head));
  const headBySource = new Map(
    head.sources.map((source) => [`${source.hostId}\0${source.path}`, source]),
  );
  const losses: ResticDestinationLoss[] = [];

  for (const baseSource of base.sources) {
    const headSource = headBySource.get(`${baseSource.hostId}\0${baseSource.path}`)!;
    for (const baseDestination of baseSource.destinations) {
      if (baseDestination.status !== 'covered') continue;
      const headDestination = headSource.destinations.find(
        (destination) => destination.repositoryId === baseDestination.repositoryId,
      )!;
      if (headDestination.status === 'covered') continue;
      const kind: ResticDestinationLossKind =
        headDestination.status === 'unknown' ||
        (headSource.missingRepositoryMetadataMayAffectCoverage && !headSource.coveredSomewhere)
          ? 'uncertain'
          : headDestination.status === 'excluded'
            ? 'excluded'
            : headDestination.status;
      losses.push({
        hostId: baseSource.hostId,
        path: baseSource.path,
        repositoryId: baseDestination.repositoryId,
        kind,
        baseStatus: 'covered',
        headStatus: headDestination.status,
        coveredSomewhereAtHead: headSource.coveredSomewhere,
        baseCoveringJobs: [...baseDestination.coveringJobs],
        headCoveringJobs: [...headDestination.coveringJobs],
        headExcludedJobs: [...headDestination.excludedJobs],
        headDisabledJobs: [...headDestination.disabledJobs],
        headUnknownJobs: [...headDestination.unknownJobs],
        uncertaintyReasons: [...headDestination.uncertaintyReasons],
        missingRepositoryMetadataMayAffectCoverage:
          headSource.missingRepositoryMetadataMayAffectCoverage,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  losses.sort(
    (a, b) =>
      compareText(a.hostId, b.hostId) ||
      compareText(a.path, b.path) ||
      compareText(a.repositoryId, b.repositoryId),
  );
  return {
    checkerVersion: RESTIC_DESTINATION_LOSS_VERSION,
    destinationCoverageCheckerVersion: BACKUP_DESTINATION_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    losses,
    limitations: [...LIMITATIONS],
  };
}
