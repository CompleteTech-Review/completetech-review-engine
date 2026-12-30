/**
 * Offline RecoveryGuard comparison of declared restic source coverage across
 * caller-identified repositories. Configuration observations do not prove a backup ran.
 */
import {
  reviewBackupExclusionCoverage,
  type BackupCoverageStatus,
  type RequiredSourcePath,
  type ResticJobObservation,
} from './backup-exclusion-coverage.js';

export const BACKUP_DESTINATION_COVERAGE_VERSION = '1.0.0';
const ITEM_LIMIT = 1000;
const COMPARISON_LIMIT = 10000;
const PATH_REF_LIMIT = 10000;

export interface ResticDestinationJobObservation extends ResticJobObservation {
  /** Opaque identity supplied by the caller; never a URL or repository configuration. */
  readonly repositoryId?: string;
}

export interface BackupDestinationCoverageInput {
  readonly inventoryComplete: boolean;
  readonly requiredSources: readonly RequiredSourcePath[];
  /** Destinations the caller independently requires; no redundancy policy is inferred. */
  readonly requiredRepositoryIds: readonly string[];
  readonly jobs: readonly ResticDestinationJobObservation[];
}

export interface DestinationSourceAssessment {
  readonly repositoryId: string;
  readonly status: BackupCoverageStatus;
  readonly coveringJobs: ReturnType<
    typeof reviewBackupExclusionCoverage
  >['sources'][number]['coveringJobs'];
  readonly excludedJobs: ReturnType<
    typeof reviewBackupExclusionCoverage
  >['sources'][number]['excludedJobs'];
  readonly disabledJobs: ReturnType<
    typeof reviewBackupExclusionCoverage
  >['sources'][number]['disabledJobs'];
  readonly unknownJobs: ReturnType<
    typeof reviewBackupExclusionCoverage
  >['sources'][number]['unknownJobs'];
  readonly uncertaintyReasons: ReturnType<
    typeof reviewBackupExclusionCoverage
  >['sources'][number]['uncertaintyReasons'];
}

export interface BackupDestinationSourceAssessment {
  readonly hostId: string;
  readonly path: string;
  /** Existing coverage classification across identified repositories. */
  readonly status: BackupCoverageStatus;
  readonly coveredSomewhere: boolean;
  readonly missingRequiredRepositories: readonly string[];
  readonly destinations: readonly DestinationSourceAssessment[];
  readonly missingRepositoryMetadataMayAffectCoverage: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupDestinationCoverageReport {
  readonly checkerVersion: typeof BACKUP_DESTINATION_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly jobsMissingRepositoryId: number;
  readonly sources: readonly BackupDestinationSourceAssessment[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isRepositoryId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

const LIMITATIONS = Object.freeze([
  'Declared restic configuration cannot demonstrate backup execution, snapshot integrity, recoverability, or restore success.',
  'No backup commands were run and no URLs, credentials, or secrets were retained or inspected.',
  'Required sources and repository identities are caller supplied; no redundancy requirement is inferred.',
  'Jobs without repository identity cannot be attributed to a required destination.',
  'All outputs are model_inferred configuration observations only.',
]);

/** Compare required host/path coverage at each independently required destination. */
export function reviewBackupDestinationCoverage(
  input: BackupDestinationCoverageInput,
): BackupDestinationCoverageReport {
  if (!isPlainRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (
    !isDenseArray(input.requiredSources) ||
    !isDenseArray(input.requiredRepositoryIds) ||
    !isDenseArray(input.jobs)
  )
    fail();
  if (
    input.requiredSources.length > ITEM_LIMIT ||
    input.requiredRepositoryIds.length > ITEM_LIMIT ||
    input.jobs.length > ITEM_LIMIT
  )
    fail();
  if (input.requiredSources.length * input.requiredRepositoryIds.length > COMPARISON_LIMIT) fail();

  const repositorySet = new Set<string>();
  const repositories: string[] = [];
  for (const id of input.requiredRepositoryIds) {
    if (!isRepositoryId(id) || repositorySet.has(id)) fail();
    repositorySet.add(id);
    repositories.push(id);
  }
  repositories.sort(compareText);

  const jobsByRepository = new Map<string, ResticJobObservation[]>();
  const unattributedJobs: ResticJobObservation[] = [];
  let jobsMissingRepositoryId = 0;
  let totalPathReferences = 0;
  for (const job of input.jobs) {
    if (!isPlainRecord(job)) fail();
    if (!isDenseArray(job.includes) || !isDenseArray(job.excludes)) fail();
    totalPathReferences += job.includes.length + job.excludes.length;
    if (totalPathReferences > PATH_REF_LIMIT) fail();
    if (job.repositoryId === undefined) {
      jobsMissingRepositoryId++;
      const { repositoryId: _repositoryId, ...observation } = job;
      unattributedJobs.push(observation as ResticJobObservation);
      continue;
    }
    if (!isRepositoryId(job.repositoryId)) fail();
    const bucket = jobsByRepository.get(job.repositoryId) ?? [];
    const { repositoryId: _repositoryId, ...observation } = job;
    bucket.push(observation as ResticJobObservation);
    jobsByRepository.set(job.repositoryId, bucket);
  }

  // Validate unattributed observations with the same normalization and aggregate
  // path-reference limits, while keeping them out of destination coverage.
  if (unattributedJobs.length > 0) {
    reviewBackupExclusionCoverage({
      inventoryComplete: input.inventoryComplete,
      requiredSources: [],
      jobs: unattributedJobs,
    });
  }

  const reports = new Map<string, ReturnType<typeof reviewBackupExclusionCoverage>>();
  for (const repositoryId of repositories) {
    reports.set(
      repositoryId,
      reviewBackupExclusionCoverage({
        inventoryComplete: input.inventoryComplete,
        requiredSources: input.requiredSources,
        jobs: jobsByRepository.get(repositoryId) ?? [],
      }),
    );
  }

  const sources = input.requiredSources
    .map((source) => {
      const destinations = repositories.map((repositoryId): DestinationSourceAssessment => {
        const assessment = reports
          .get(repositoryId)!
          .sources.find((entry) => entry.hostId === source.hostId && entry.path === source.path)!;
        return {
          repositoryId,
          status: assessment.status,
          coveringJobs: assessment.coveringJobs,
          excludedJobs: assessment.excludedJobs,
          disabledJobs: assessment.disabledJobs,
          unknownJobs: assessment.unknownJobs,
          uncertaintyReasons: assessment.uncertaintyReasons,
        };
      });
      const coveredSomewhere = destinations.some((entry) => entry.status === 'covered');
      const missingRequiredRepositories = destinations
        .filter((entry) => entry.status !== 'covered')
        .map((entry) => entry.repositoryId);
      const statuses = destinations.map((entry) => entry.status);
      let status: BackupCoverageStatus;
      if (coveredSomewhere) status = 'covered';
      else if (
        statuses.includes('unknown') ||
        (!input.inventoryComplete && statuses.length > 0) ||
        jobsMissingRepositoryId > 0
      )
        status = 'unknown';
      else if (statuses.includes('excluded')) status = 'excluded';
      else if (statuses.includes('disabled-only')) status = 'disabled-only';
      else status = 'absent';
      return {
        hostId: source.hostId,
        path: source.path,
        status,
        coveredSomewhere,
        missingRequiredRepositories,
        destinations,
        missingRepositoryMetadataMayAffectCoverage: jobsMissingRepositoryId > 0,
        evidenceLevel: 'model_inferred' as const,
      };
    })
    .sort((a, b) => compareText(a.hostId, b.hostId) || compareText(a.path, b.path));

  return {
    checkerVersion: BACKUP_DESTINATION_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    jobsMissingRepositoryId,
    sources,
    limitations: [...LIMITATIONS],
  };
}
