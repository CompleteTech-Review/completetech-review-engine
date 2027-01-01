/**
 * Offline RecoveryGuard analysis of overlapping explicit maintenance windows across
 * caller-normalized restic job observations. Reuses existing source exclusion and
 * destination matching. Configuration observations do not prove a missed backup or
 * recovery objective breach. No cron strings are parsed and no live commands run.
 */
import {
  BACKUP_DESTINATION_COVERAGE_VERSION,
  reviewBackupDestinationCoverage,
  type BackupDestinationCoverageInput,
  type DestinationSourceAssessment,
  type ResticDestinationJobObservation,
} from './backup-destination-coverage.js';
import type {
  BackupCoverageStatus,
  JobRef,
  RequiredSourcePath,
} from './backup-exclusion-coverage.js';

export const RESTIC_OVERLAPPING_EXCLUSION_WINDOWS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const COMPARISON_LIMIT = 10000;
const WINDOW_REF_LIMIT = 10000;

export interface HalfOpenInterval {
  readonly startMs: number;
  readonly endMs: number;
}

export interface ResticJobMaintenanceObservation {
  readonly hostId: string;
  readonly jobId: string;
  /** Opaque destination identity supplied by the caller; never a URL or config. */
  readonly repositoryId?: string;
  readonly windowInventoryComplete: boolean;
  readonly maintenanceWindows: readonly HalfOpenInterval[];
}

export interface ResticOverlappingExclusionWindowsInput {
  readonly planningInterval: HalfOpenInterval;
  readonly inventoryComplete: boolean;
  readonly windowInventoryComplete: boolean;
  readonly requiredSources: readonly RequiredSourcePath[];
  readonly requiredRepositoryIds: readonly string[];
  readonly jobs: readonly ResticDestinationJobObservation[];
  readonly jobWindows: readonly ResticJobMaintenanceObservation[];
}

export type OverlappingWindowStatus =
  'overlapping-outage' | 'covered-throughout' | 'no-eligible-jobs' | 'unknown';

export type OverlappingWindowUncertaintyReason =
  | 'incomplete-inventory'
  | 'incomplete-window-inventory'
  | 'missing-repository-metadata'
  | 'uncertain-job-coverage'
  | 'unresolved-exclusion-pattern'
  | 'unknown-job-status'
  | 'conflicting-job-identity';

export interface UncoveredMaintenanceInterval {
  readonly startMs: number;
  readonly endMs: number;
  readonly disabledJobs: readonly JobRef[];
}

export interface DestinationWindowAssessment {
  readonly repositoryId: string;
  readonly status: OverlappingWindowStatus;
  readonly destinationCoverageStatus: BackupCoverageStatus;
  readonly absenceClaimWithheld: boolean;
  readonly uncoveredIntervals: readonly UncoveredMaintenanceInterval[];
  readonly coveringJobs: readonly JobRef[];
  readonly excludedJobs: readonly JobRef[];
  readonly disabledJobs: readonly JobRef[];
  readonly unknownJobs: readonly JobRef[];
  readonly jobsMissingWindows: readonly JobRef[];
  readonly uncertaintyReasons: readonly OverlappingWindowUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface SourceOverlappingWindowsAssessment {
  readonly hostId: string;
  readonly path: string;
  readonly destinations: readonly DestinationWindowAssessment[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticOverlappingExclusionWindowsReport {
  readonly checkerVersion: typeof RESTIC_OVERLAPPING_EXCLUSION_WINDOWS_VERSION;
  readonly destinationCoverageCheckerVersion: typeof BACKUP_DESTINATION_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly planningInterval: HalfOpenInterval;
  readonly inventoryComplete: boolean;
  readonly windowInventoryComplete: boolean;
  readonly jobsMissingRepositoryId: number;
  readonly windowEntriesMissingRepositoryId: number;
  readonly sources: readonly SourceOverlappingWindowsAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'Declared maintenance window overlaps are model_inferred configuration observations only and do not prove a missed backup, snapshot gap, restore failure, or recovery objective breach.',
  'No cron strings or recurrence expressions are parsed; callers supply normalized half-open [startMs, endMs) maintenance intervals.',
  'Absence-of-overlap claims are withheld whenever job coverage inventory, destination metadata, or maintenance window inventory is incomplete.',
  'Required sources, repository identities, and planning interval are caller supplied; no redundancy requirement or recovery objective is inferred.',
  'No backup commands were executed, no files were read, and no credentials or secrets were accessed.',
]);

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

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validateInterval(value: unknown): HalfOpenInterval {
  if (!isPlainRecord(value)) fail();
  if (!isSafeNonNegativeInt(value.startMs) || !isSafeNonNegativeInt(value.endMs)) fail();
  if (value.startMs >= value.endMs) fail();
  return { startMs: value.startMs, endMs: value.endMs };
}

function compareJobRef(a: JobRef, b: JobRef): number {
  return compareText(a.id, b.id);
}

function jobDestinationKey(repositoryId: string, hostId: string, jobId: string): string {
  return `${repositoryId}\0${hostId}\0${jobId}`;
}

interface NormalizedJobWindows {
  readonly windowInventoryComplete: boolean;
  readonly windows: readonly HalfOpenInterval[];
}

function clipAndMergeWindows(
  windows: readonly HalfOpenInterval[],
  planning: HalfOpenInterval,
): HalfOpenInterval[] {
  const clipped: HalfOpenInterval[] = [];
  for (const w of windows) {
    const startMs = Math.max(w.startMs, planning.startMs);
    const endMs = Math.min(w.endMs, planning.endMs);
    if (startMs < endMs) clipped.push({ startMs, endMs });
  }
  if (clipped.length <= 1) return clipped;
  clipped.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: HalfOpenInterval[] = [{ ...clipped[0]! }];
  for (let i = 1; i < clipped.length; i++) {
    const curr = clipped[i]!;
    const prev = merged[merged.length - 1]!;
    if (curr.startMs <= prev.endMs) {
      if (curr.endMs > prev.endMs) {
        merged[merged.length - 1] = { startMs: prev.startMs, endMs: curr.endMs };
      }
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

function computeAllDisabledIntervals(
  planning: HalfOpenInterval,
  coveringJobs: readonly JobRef[],
  mergedByJob: readonly (readonly HalfOpenInterval[])[],
): UncoveredMaintenanceInterval[] {
  const jobCount = coveringJobs.length;
  if (jobCount === 0) return [];

  const deltas = new Map<number, number>();
  const addDelta = (time: number, delta: number) => {
    const next = (deltas.get(time) ?? 0) + delta;
    if (next === 0) deltas.delete(time);
    else deltas.set(time, next);
  };

  for (const windows of mergedByJob) {
    for (const w of windows) {
      addDelta(w.startMs, 1);
      addDelta(w.endMs, -1);
    }
  }

  if (deltas.size === 0) return [];

  const points = [...deltas.keys()].sort((a, b) => a - b);
  const sortedDisabledJobs = [...coveringJobs].sort(compareJobRef);
  const result: UncoveredMaintenanceInterval[] = [];

  let active = 0;
  for (let i = 0; i < points.length; i++) {
    const startMs = points[i]!;
    active += deltas.get(startMs) ?? 0;
    if (i + 1 >= points.length) break;
    const endMs = points[i + 1]!;
    if (startMs < planning.startMs || endMs > planning.endMs) continue;
    if (startMs < endMs && active === jobCount) {
      const prev = result[result.length - 1];
      if (prev && prev.endMs === startMs) {
        result[result.length - 1] = {
          startMs: prev.startMs,
          endMs,
          disabledJobs: sortedDisabledJobs,
        };
      } else {
        result.push({ startMs, endMs, disabledJobs: sortedDisabledJobs });
      }
    }
  }
  return result;
}

/**
 * Finds maximal half-open intervals within a bounded planning interval during which
 * every eligible restic backup job for a required source and destination is
 * simultaneously disabled by caller-normalized explicit maintenance windows.
 */
export function reviewResticOverlappingExclusionWindows(
  input: ResticOverlappingExclusionWindowsInput,
): ResticOverlappingExclusionWindowsReport {
  if (!isPlainRecord(input)) fail();
  const planningInterval = validateInterval(input.planningInterval);
  if (
    typeof input.inventoryComplete !== 'boolean' ||
    typeof input.windowInventoryComplete !== 'boolean'
  ) {
    fail();
  }
  if (
    !isDenseArray(input.requiredSources) ||
    !isDenseArray(input.requiredRepositoryIds) ||
    !isDenseArray(input.jobs) ||
    !isDenseArray(input.jobWindows)
  ) {
    fail();
  }
  if (
    input.requiredSources.length > ITEM_LIMIT ||
    input.requiredRepositoryIds.length > ITEM_LIMIT ||
    input.jobs.length > ITEM_LIMIT ||
    input.jobWindows.length > ITEM_LIMIT
  ) {
    fail();
  }
  if (input.requiredSources.length * input.requiredRepositoryIds.length > COMPARISON_LIMIT) {
    fail();
  }

  let totalWindowRefs = 0;
  let windowEntriesMissingRepositoryId = 0;
  const seenWindowKeys = new Set<string>();
  const windowsByKey = new Map<string, NormalizedJobWindows>();

  for (const entry of input.jobWindows) {
    if (!isPlainRecord(entry)) fail();
    if (!isIdentifier(entry.hostId) || !isIdentifier(entry.jobId)) fail();
    if (typeof entry.windowInventoryComplete !== 'boolean') fail();
    if (!isDenseArray(entry.maintenanceWindows) || entry.maintenanceWindows.length > ITEM_LIMIT) {
      fail();
    }
    totalWindowRefs += entry.maintenanceWindows.length;
    if (totalWindowRefs > WINDOW_REF_LIMIT) fail();

    const normalizedWindows: HalfOpenInterval[] = [];
    for (const w of entry.maintenanceWindows) {
      normalizedWindows.push(validateInterval(w));
    }

    if (entry.repositoryId === undefined) {
      windowEntriesMissingRepositoryId++;
      const unattributedKey = `\0\0${entry.hostId}\0${entry.jobId}`;
      if (seenWindowKeys.has(unattributedKey)) fail();
      seenWindowKeys.add(unattributedKey);
      continue;
    }

    if (!isIdentifier(entry.repositoryId)) fail();
    const key = jobDestinationKey(entry.repositoryId, entry.hostId, entry.jobId);
    if (seenWindowKeys.has(key)) fail();
    seenWindowKeys.add(key);
    windowsByKey.set(key, {
      windowInventoryComplete: entry.windowInventoryComplete,
      windows: normalizedWindows,
    });
  }

  const coverageInput: BackupDestinationCoverageInput = {
    inventoryComplete: input.inventoryComplete,
    requiredSources: input.requiredSources,
    requiredRepositoryIds: input.requiredRepositoryIds,
    jobs: input.jobs,
  };
  const coverage = reviewBackupDestinationCoverage(coverageInput);

  const sources: SourceOverlappingWindowsAssessment[] = coverage.sources.map((source) => {
    const destinations: DestinationWindowAssessment[] = source.destinations.map(
      (destination: DestinationSourceAssessment) => {
        const coveringJobs = [...destination.coveringJobs].sort(compareJobRef);
        const uncertaintyReasons = new Set<OverlappingWindowUncertaintyReason>();

        if (!input.inventoryComplete) uncertaintyReasons.add('incomplete-inventory');
        if (!input.windowInventoryComplete) uncertaintyReasons.add('incomplete-window-inventory');
        if (coverage.jobsMissingRepositoryId > 0 || windowEntriesMissingRepositoryId > 0) {
          uncertaintyReasons.add('missing-repository-metadata');
        }
        for (const reason of destination.uncertaintyReasons) {
          uncertaintyReasons.add(reason);
        }
        if (destination.unknownJobs.length > 0 && destination.status === 'covered') {
          uncertaintyReasons.add('uncertain-job-coverage');
        }

        const jobsMissingWindows: JobRef[] = [];
        const mergedByJob: HalfOpenInterval[][] = [];
        for (const jobRef of coveringJobs) {
          const entry = windowsByKey.get(
            jobDestinationKey(destination.repositoryId, jobRef.hostId, jobRef.jobId),
          );
          if (!entry || !entry.windowInventoryComplete) {
            jobsMissingWindows.push(jobRef);
            uncertaintyReasons.add('incomplete-window-inventory');
            mergedByJob.push(entry ? clipAndMergeWindows(entry.windows, planningInterval) : []);
            continue;
          }
          mergedByJob.push(clipAndMergeWindows(entry.windows, planningInterval));
        }
        jobsMissingWindows.sort(compareJobRef);

        const uncoveredIntervals =
          coveringJobs.length > 0 && jobsMissingWindows.length === 0
            ? computeAllDisabledIntervals(planningInterval, coveringJobs, mergedByJob)
            : [];

        const sortedReasons = [...uncertaintyReasons].sort(compareText);
        const absenceClaimWithheld = sortedReasons.length > 0;

        let status: OverlappingWindowStatus;
        if (absenceClaimWithheld) {
          status = 'unknown';
        } else if (coveringJobs.length === 0) {
          status = 'no-eligible-jobs';
        } else if (uncoveredIntervals.length > 0) {
          status = 'overlapping-outage';
        } else {
          status = 'covered-throughout';
        }

        return {
          repositoryId: destination.repositoryId,
          status,
          destinationCoverageStatus: destination.status,
          absenceClaimWithheld,
          uncoveredIntervals,
          coveringJobs,
          excludedJobs: [...destination.excludedJobs].sort(compareJobRef),
          disabledJobs: [...destination.disabledJobs].sort(compareJobRef),
          unknownJobs: [...destination.unknownJobs].sort(compareJobRef),
          jobsMissingWindows,
          uncertaintyReasons: sortedReasons,
          evidenceLevel: 'model_inferred',
        };
      },
    );

    return {
      hostId: source.hostId,
      path: source.path,
      destinations,
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: RESTIC_OVERLAPPING_EXCLUSION_WINDOWS_VERSION,
    destinationCoverageCheckerVersion: BACKUP_DESTINATION_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    planningInterval,
    inventoryComplete: input.inventoryComplete,
    windowInventoryComplete: input.windowInventoryComplete,
    jobsMissingRepositoryId: coverage.jobsMissingRepositoryId,
    windowEntriesMissingRepositoryId,
    sources,
    limitations: [...LIMITATIONS],
  };
}
