import {
  reviewBackupDestinationCoverage,
  type ResticDestinationJobObservation,
} from './backup-destination-coverage.js';
import { reviewBackupExclusionCoverage } from './backup-exclusion-coverage.js';

export const RESTIC_CONSISTENCY_GROUP_COVERAGE_VERSION = '1.0.0';
const ITEM_LIMIT = 1000;
const PATH_LIMIT = 10000;

export interface ResticConsistencyGroup {
  readonly hostId: string;
  readonly groupId: string;
  readonly paths: readonly string[];
}

export interface ResticConsistencyInventory {
  readonly inventoryComplete: boolean;
  readonly jobs: readonly ResticDestinationJobObservation[];
}

export interface ResticConsistencyGroupCoverageInput {
  readonly groups: readonly ResticConsistencyGroup[];
  readonly base: ResticConsistencyInventory;
  readonly head: ResticConsistencyInventory;
}

export type ResticConsistencyGroupStatus = 'unchanged' | 'lost-common-coverage' | 'unknown';
export type ResticConsistencyReason =
  | 'incomplete-base-inventory'
  | 'incomplete-head-inventory'
  | 'base-path-not-individually-covered'
  | 'head-path-not-individually-covered'
  | 'base-coverage-uncertain'
  | 'head-coverage-uncertain'
  | 'base-disabled-jobs'
  | 'head-disabled-jobs'
  | 'base-unresolved-exclusion-pattern'
  | 'head-unresolved-exclusion-pattern'
  | 'base-unknown-job-status'
  | 'head-unknown-job-status'
  | 'base-conflicting-job-identity'
  | 'head-conflicting-job-identity'
  | 'base-missing-destination-metadata'
  | 'head-missing-destination-metadata'
  | 'base-has-no-common-job'
  | 'head-has-no-common-job';

export interface ResticConsistencyDestinationComparison {
  readonly destinationId: string;
  readonly baseCommonJobs: readonly string[];
  readonly headCommonJobs: readonly string[];
  readonly status: ResticConsistencyGroupStatus;
  readonly uncertaintyReasons: readonly ResticConsistencyReason[];
}

export interface ResticConsistencyGroupComparison {
  readonly hostId: string;
  readonly groupId: string;
  readonly paths: readonly string[];
  readonly status: ResticConsistencyGroupStatus;
  readonly destinations: readonly ResticConsistencyDestinationComparison[];
  readonly uncertaintyReasons: readonly ResticConsistencyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticConsistencyGroupCoverageReport {
  readonly checkerVersion: typeof RESTIC_CONSISTENCY_GROUP_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly ResticConsistencyGroupComparison[];
  readonly findings: readonly ResticConsistencyGroupComparison[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'This compares caller-declared restic configuration only and does not establish backup execution, snapshot integrity, recoverability, or atomic snapshots.',
  'Groups, paths, job observations, and destination identities are caller supplied; no files, repositories, credentials, or secrets are accessed.',
  'Unresolved exclusions, disabled or unknown jobs, missing destination metadata, and incomplete inventories prevent confirmed split conclusions when they affect coverage.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function groupKey(hostId: string, groupId: string): string {
  return JSON.stringify([hostId, groupId]);
}

/** Compare caller-defined same-host path groups using enabled job identity intersections. */
export function reviewResticConsistencyGroupCoverage(
  input: ResticConsistencyGroupCoverageInput,
): ResticConsistencyGroupCoverageReport {
  if (!isRecord(input) || !isDenseArray(input.groups) || input.groups.length > ITEM_LIMIT) fail();
  let pathCount = 0;
  const groups = input.groups.map((entry) => {
    if (!isRecord(entry) || !identifier(entry.hostId) || !identifier(entry.groupId)) fail();
    if (!isDenseArray(entry.paths) || entry.paths.length < 2 || entry.paths.length > ITEM_LIMIT)
      fail();
    pathCount += entry.paths.length;
    if (pathCount > PATH_LIMIT) fail();
    const paths = new Set<string>();
    for (const path of entry.paths) {
      if (typeof path !== 'string') fail();
      paths.add(path);
    }
    if (paths.size !== entry.paths.length) fail();
    return { hostId: entry.hostId, groupId: entry.groupId, paths: [...paths].sort(compareText) };
  });
  if (new Set(groups.map((group) => groupKey(group.hostId, group.groupId))).size !== groups.length)
    fail();

  const normalizeInventory = (inventory: ResticConsistencyInventory) => {
    if (!isRecord(inventory) || typeof inventory.inventoryComplete !== 'boolean') fail();
    if (!isDenseArray(inventory.jobs) || inventory.jobs.length > ITEM_LIMIT) fail();
    return inventory;
  };
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  const destinations = new Set<string>();
  for (const inventory of [base, head]) {
    for (const job of inventory.jobs) {
      if (isRecord(job) && job.repositoryId !== undefined && identifier(job.repositoryId)) {
        destinations.add(job.repositoryId);
      }
    }
  }
  const destinationIds = [...destinations].sort(compareText);

  // Validate every normalized job and source even when no destination can be attributed.
  const allSources = groups.flatMap((group) =>
    group.paths.map((path) => ({ hostId: group.hostId, path })),
  );
  for (const inventory of [base, head]) {
    reviewBackupDestinationCoverage({
      inventoryComplete: inventory.inventoryComplete,
      requiredSources: allSources,
      requiredRepositoryIds: [],
      jobs: inventory.jobs,
    });
  }

  const assess = (inventory: ResticConsistencyInventory, group: (typeof groups)[number]) => {
    const report = reviewBackupDestinationCoverage({
      inventoryComplete: inventory.inventoryComplete,
      requiredSources: group.paths.map((path) => ({ hostId: group.hostId, path })),
      requiredRepositoryIds: destinationIds,
      jobs: inventory.jobs,
    });
    const details = reviewBackupExclusionCoverage({
      inventoryComplete: inventory.inventoryComplete,
      requiredSources: group.paths.map((path) => ({ hostId: group.hostId, path })),
      jobs: inventory.jobs.map(({ repositoryId: _repositoryId, ...job }) => job),
    });
    return { sources: report.sources, details: details.sources };
  };

  const comparisons = groups
    .map((group): ResticConsistencyGroupComparison => {
      const baseAssessment = assess(base, group);
      const headAssessment = assess(head, group);
      const baseSources = baseAssessment.sources;
      const headSources = headAssessment.sources;
      const groupReasons = new Set<ResticConsistencyReason>();
      const baseIndividuallyCovered = baseSources.every((source) => source.coveredSomewhere);
      const headIndividuallyCovered = headSources.every((source) => source.coveredSomewhere);
      if (!baseIndividuallyCovered) {
        groupReasons.add(
          baseSources.some((source) => source.status === 'unknown')
            ? 'base-coverage-uncertain'
            : 'base-path-not-individually-covered',
        );
      }
      if (!headIndividuallyCovered) {
        groupReasons.add(
          headSources.some((source) => source.status === 'unknown')
            ? 'head-coverage-uncertain'
            : 'head-path-not-individually-covered',
        );
      }
      const addCoverageDetails = (assessment: ReturnType<typeof assess>, side: 'base' | 'head') => {
        for (const source of assessment.sources) {
          const detail = assessment.details.find(
            (entry) => entry.hostId === source.hostId && entry.path === source.path,
          )!;
          if (source.missingRepositoryMetadataMayAffectCoverage)
            groupReasons.add(`${side}-missing-destination-metadata` as ResticConsistencyReason);
          if (detail.disabledJobs.length > 0)
            groupReasons.add(`${side}-disabled-jobs` as ResticConsistencyReason);
          if (detail.uncertaintyReasons.includes('unresolved-exclusion-pattern'))
            groupReasons.add(`${side}-unresolved-exclusion-pattern` as ResticConsistencyReason);
          if (detail.uncertaintyReasons.includes('unknown-job-status'))
            groupReasons.add(`${side}-unknown-job-status` as ResticConsistencyReason);
          if (detail.uncertaintyReasons.includes('conflicting-job-identity'))
            groupReasons.add(`${side}-conflicting-job-identity` as ResticConsistencyReason);
          if (detail.uncertaintyReasons.includes('incomplete-inventory'))
            groupReasons.add(
              side === 'base' ? 'incomplete-base-inventory' : 'incomplete-head-inventory',
            );
          for (const destination of source.destinations) {
            for (const reason of destination.uncertaintyReasons) {
              if (reason === 'unknown-job-status')
                groupReasons.add(`${side}-unknown-job-status` as ResticConsistencyReason);
              if (reason === 'conflicting-job-identity')
                groupReasons.add(`${side}-conflicting-job-identity` as ResticConsistencyReason);
              if (reason === 'incomplete-inventory')
                groupReasons.add(
                  side === 'base' ? 'incomplete-base-inventory' : 'incomplete-head-inventory',
                );
            }
          }
        }
      };
      addCoverageDetails(baseAssessment, 'base');
      addCoverageDetails(headAssessment, 'head');
      if (!base.inventoryComplete && !baseIndividuallyCovered)
        groupReasons.add('incomplete-base-inventory');
      if (!head.inventoryComplete && !headIndividuallyCovered)
        groupReasons.add('incomplete-head-inventory');
      const destinationsForGroup = destinationIds.map((destinationId) => {
        const basePathAssessments = baseSources.map((source) =>
          source.destinations.find((destination) => destination.repositoryId === destinationId)!,
        );
        const headPathAssessments = headSources.map((source) =>
          source.destinations.find((destination) => destination.repositoryId === destinationId)!,
        );
        const common = (assessments: typeof basePathAssessments) => {
          if (assessments.length === 0) return [];
          const ids = assessments.map(
            (assessment) => new Set(assessment.coveringJobs.map((job) => job.id)),
          );
          return [...ids[0]!].filter((id) => ids.every((set) => set.has(id))).sort(compareText);
        };
        const baseCommonJobs = common(basePathAssessments);
        const headCommonJobs = common(headPathAssessments);
        const reasons = new Set<ResticConsistencyReason>();
        const addReasons = (
          assessments: typeof basePathAssessments,
          side: 'base' | 'head',
          complete: boolean,
        ) => {
          const individuallyCovered = assessments.every(
            (assessment) => assessment.status === 'covered',
          );
          if (!individuallyCovered) {
            if (assessments.some((assessment) => assessment.status === 'unknown')) {
              reasons.add(side === 'base' ? 'base-coverage-uncertain' : 'head-coverage-uncertain');
            } else {
              reasons.add(
                side === 'base'
                  ? 'base-path-not-individually-covered'
                  : 'head-path-not-individually-covered',
              );
            }
            if (!complete)
              reasons.add(
                side === 'base' ? 'incomplete-base-inventory' : 'incomplete-head-inventory',
              );
          }
        };
        addReasons(basePathAssessments, 'base', base.inventoryComplete);
        addReasons(headPathAssessments, 'head', head.inventoryComplete);
        let status: ResticConsistencyGroupStatus;
        if (baseCommonJobs.length === 0 && headCommonJobs.length === 0) {
          reasons.add('base-has-no-common-job');
          status = 'unknown';
        } else if (headCommonJobs.length > 0) status = 'unchanged';
        else if (baseCommonJobs.length > 0) {
          reasons.add('head-has-no-common-job');
          status = 'lost-common-coverage';
        } else status = 'unknown';
        for (const reason of reasons) groupReasons.add(reason);
        return {
          destinationId,
          baseCommonJobs,
          headCommonJobs,
          status,
          uncertaintyReasons: [...reasons].sort(compareText),
        };
      });
      const baseCommonAnywhere = destinationsForGroup.some(
        (destination) => destination.baseCommonJobs.length > 0,
      );
      const headCommonAnywhere = destinationsForGroup.some(
        (destination) => destination.headCommonJobs.length > 0,
      );
      if (!base.inventoryComplete && !baseCommonAnywhere)
        groupReasons.add('incomplete-base-inventory');
      if (!head.inventoryComplete && !headCommonAnywhere)
        groupReasons.add('incomplete-head-inventory');
      const status: ResticConsistencyGroupStatus =
        !baseIndividuallyCovered ||
        !headIndividuallyCovered ||
        !baseCommonAnywhere ||
        (!head.inventoryComplete && !headCommonAnywhere)
          ? 'unknown'
          : headCommonAnywhere
            ? 'unchanged'
            : 'lost-common-coverage';
      return {
        hostId: group.hostId,
        groupId: group.groupId,
        paths: [...group.paths],
        status,
        destinations: destinationsForGroup,
        uncertaintyReasons: [...groupReasons].sort(compareText),
        evidenceLevel: 'model_inferred',
      };
    })
    .sort((a, b) => compareText(a.hostId, b.hostId) || compareText(a.groupId, b.groupId));

  return {
    checkerVersion: RESTIC_CONSISTENCY_GROUP_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    comparisons,
    findings: comparisons.filter((comparison) => comparison.status !== 'unchanged'),
    limitations: [...LIMITATIONS],
  };
}
