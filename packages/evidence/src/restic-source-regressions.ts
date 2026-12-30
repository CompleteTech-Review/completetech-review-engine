import {
  BACKUP_EXCLUSION_COVERAGE_VERSION,
  reviewBackupExclusionCoverage,
  type BackupExclusionCoverageInput,
  type BackupCoverageStatus,
  type CoverageUncertaintyReason,
  type JobRef,
  type RequiredSourcePath,
} from './backup-exclusion-coverage.js';

/** Offline comparison of RecoveryGuard's declared restic source coverage at two revisions. */
export const RESTIC_SOURCE_REGRESSIONS_VERSION = '1.0.0';

export interface ResticSourceRegressionInventory {
  readonly inventoryComplete: boolean;
  readonly jobs: BackupExclusionCoverageInput['jobs'];
}

export interface ResticSourceRegressionInput {
  readonly requiredSources: readonly RequiredSourcePath[];
  readonly base: ResticSourceRegressionInventory;
  readonly head: ResticSourceRegressionInventory;
}

export type ResticSourceRegressionKind =
  'newly-excluded' | 'disabled-only' | 'absent' | 'uncertain';

export interface ResticSourceRegression {
  readonly hostId: string;
  readonly path: string;
  readonly kind: ResticSourceRegressionKind;
  readonly headStatus: BackupCoverageStatus;
  readonly baseCoveringJobs: readonly JobRef[];
  readonly headCoveringJobs: readonly JobRef[];
  readonly headExcludedJobs: readonly JobRef[];
  readonly headDisabledJobs: readonly JobRef[];
  readonly headUnknownJobs: readonly JobRef[];
  readonly headConflictingJobs: readonly JobRef[];
  readonly uncertaintyReasons: readonly CoverageUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticSourceRegressionsReport {
  readonly checkerVersion: typeof RESTIC_SOURCE_REGRESSIONS_VERSION;
  readonly coverageCheckerVersion: typeof BACKUP_EXCLUSION_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly regressions: readonly ResticSourceRegression[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'This comparison evaluates declared restic configuration coverage only; it cannot demonstrate backup execution, snapshot integrity, recoverability, or restore success.',
  'The same independently supplied required host and source paths are evaluated against both inventories; no recovery scope is inferred.',
  'No files are read, backups are executed, credentials or secrets are accessed, or restore outcomes are inferred.',
  'Results are model_inferred configuration observations only.',
]);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reports paths covered in base that lose definitive enabled-job coverage in head. */
export function reviewResticSourceRegressions(
  input: ResticSourceRegressionInput,
): ResticSourceRegressionsReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  const base = reviewBackupExclusionCoverage({
    inventoryComplete: input.base?.inventoryComplete,
    requiredSources: input.requiredSources,
    jobs: input.base?.jobs,
  });
  const head = reviewBackupExclusionCoverage({
    inventoryComplete: input.head?.inventoryComplete,
    requiredSources: input.requiredSources,
    jobs: input.head?.jobs,
  });

  const headBySource = new Map(
    head.sources.map((assessment) => [`${assessment.hostId}\0${assessment.path}`, assessment]),
  );
  const regressions: ResticSourceRegression[] = [];
  for (const baseAssessment of base.sources) {
    if (baseAssessment.status !== 'covered') continue;
    const headAssessment = headBySource.get(`${baseAssessment.hostId}\0${baseAssessment.path}`)!;
    if (headAssessment.status === 'covered') continue;

    const kind: ResticSourceRegressionKind =
      headAssessment.status === 'unknown'
        ? 'uncertain'
        : headAssessment.status === 'excluded'
          ? 'newly-excluded'
          : headAssessment.status;

    regressions.push({
      hostId: baseAssessment.hostId,
      path: baseAssessment.path,
      kind,
      headStatus: headAssessment.status,
      baseCoveringJobs: [...baseAssessment.coveringJobs],
      headCoveringJobs: [...headAssessment.coveringJobs],
      headExcludedJobs: [...headAssessment.excludedJobs],
      headDisabledJobs: [...headAssessment.disabledJobs],
      headUnknownJobs: [...headAssessment.unknownJobs],
      headConflictingJobs: [...headAssessment.conflictingJobs],
      uncertaintyReasons: [...headAssessment.uncertaintyReasons],
      evidenceLevel: 'model_inferred',
    });
  }

  regressions.sort((a, b) => compareText(a.hostId, b.hostId) || compareText(a.path, b.path));
  return {
    checkerVersion: RESTIC_SOURCE_REGRESSIONS_VERSION,
    coverageCheckerVersion: BACKUP_EXCLUSION_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    regressions,
    limitations: [...LIMITATIONS],
  };
}
