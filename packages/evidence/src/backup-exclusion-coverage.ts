/**
 * Offline RecoveryGuard configuration check over caller-normalized restic job observations.
 * Declared backup coverage cannot demonstrate backup execution, snapshot integrity, or recoverability.
 * No files are read, no backups are executed, and no credentials or secrets are accessed.
 */
export const BACKUP_EXCLUSION_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const PATH_REF_LIMIT = 10000;
const MAX_PATH_LENGTH = 512;

export type ResticJobStatus = 'enabled' | 'disabled' | 'unknown';

export type ResticExclusionEntry =
  { readonly kind: 'literal'; readonly path: string } | { readonly kind: 'unresolved' };

export interface ResticJobObservation {
  readonly hostId: string;
  readonly jobId: string;
  readonly status: ResticJobStatus;
  readonly includes: readonly string[];
  readonly excludes: readonly ResticExclusionEntry[];
}

export interface RequiredSourcePath {
  readonly hostId: string;
  readonly path: string;
}

export interface BackupExclusionCoverageInput {
  readonly inventoryComplete: boolean;
  readonly requiredSources: readonly RequiredSourcePath[];
  readonly jobs: readonly ResticJobObservation[];
}

export type BackupCoverageStatus = 'covered' | 'excluded' | 'disabled-only' | 'absent' | 'unknown';

export type CoverageUncertaintyReason =
  | 'incomplete-inventory'
  | 'unresolved-exclusion-pattern'
  | 'unknown-job-status'
  | 'conflicting-job-identity';

export type JobConflictReason = 'status-mismatch' | 'includes-mismatch' | 'excludes-mismatch';

export interface JobRef {
  readonly hostId: string;
  readonly jobId: string;
  readonly id: string;
}

export interface JobIdentityConflict {
  readonly id: string;
  readonly hostId: string;
  readonly jobId: string;
  readonly reasons: readonly JobConflictReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface SourceCoverageAssessment {
  readonly hostId: string;
  readonly path: string;
  readonly status: BackupCoverageStatus;
  readonly coveringJobs: readonly JobRef[];
  readonly excludedJobs: readonly JobRef[];
  readonly disabledJobs: readonly JobRef[];
  readonly unknownJobs: readonly JobRef[];
  readonly conflictingJobs: readonly JobRef[];
  readonly uncertaintyReasons: readonly CoverageUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupExclusionCoverageReport {
  readonly checkerVersion: typeof BACKUP_EXCLUSION_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly sources: readonly SourceCoverageAssessment[];
  readonly conflicts: readonly JobIdentityConflict[];
  readonly limitations: readonly string[];
}

const REPORT_LIMITATIONS: readonly string[] = Object.freeze([
  'Declared restic configuration coverage cannot demonstrate backup execution, snapshot integrity, recoverability, or RPO compliance.',
  'No files were read, no backups were executed, no restore drills were performed, and no credentials or secrets were accessed.',
  'Required source paths and host identities must be independently supplied; no recovery scope is inferred from jobs.',
  'Unresolved exclusion patterns are reported as uncertainty rather than interpreted as globs or regular expressions.',
  'All outputs are model_inferred configuration observations only.',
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

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

function isNormalizedAbsolutePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_PATH_LENGTH) return false;
  if (!value.startsWith('/')) return false;
  if (/[*?[\]{}$\\]/.test(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  if (value === '/') return true;
  if (value.endsWith('/')) return false;
  const segments = value.slice(1).split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') return false;
  }
  return true;
}

function isSameOrSubtree(prefix: string, target: string): boolean {
  if (prefix === '/') return target.startsWith('/');
  return target === prefix || target.startsWith(`${prefix}/`);
}

function jobKey(hostId: string, jobId: string): string {
  return `${hostId}/${jobId}`;
}

function toJobRef(hostId: string, jobId: string): JobRef {
  return { hostId, jobId, id: jobKey(hostId, jobId) };
}

function compareJobRef(a: JobRef, b: JobRef): number {
  return compareText(a.id, b.id);
}

function compareSource(a: RequiredSourcePath, b: RequiredSourcePath): number {
  const hostCmp = compareText(a.hostId, b.hostId);
  return hostCmp !== 0 ? hostCmp : compareText(a.path, b.path);
}

interface NormalizedExcludes {
  readonly literalPaths: readonly string[];
  readonly hasUnresolved: boolean;
  readonly key: string;
  readonly rawCount: number;
}

interface NormalizedJob {
  readonly ref: JobRef;
  readonly status: ResticJobStatus;
  readonly includes: readonly string[];
  readonly includesKey: string;
  readonly excludes: NormalizedExcludes;
}

function normalizeIncludes(includes: unknown): {
  paths: readonly string[];
  key: string;
  rawCount: number;
} {
  if (!isDenseArray(includes) || includes.length > ITEM_LIMIT) fail();
  const unique = new Set<string>();
  for (const entry of includes) {
    if (!isNormalizedAbsolutePath(entry)) fail();
    unique.add(entry);
  }
  const paths = [...unique].sort(compareText);
  return { paths, key: JSON.stringify(paths), rawCount: includes.length };
}

function normalizeExcludes(excludes: unknown): NormalizedExcludes {
  if (!isDenseArray(excludes) || excludes.length > ITEM_LIMIT) fail();
  const literalSet = new Set<string>();
  let hasUnresolved = false;
  for (const entry of excludes) {
    if (!isPlainRecord(entry)) fail();
    if (entry.kind === 'unresolved') {
      hasUnresolved = true;
      continue;
    }
    if (entry.kind !== 'literal' || !isNormalizedAbsolutePath(entry.path)) fail();
    literalSet.add(entry.path);
  }
  const literalPaths = [...literalSet].sort(compareText);
  return {
    literalPaths,
    hasUnresolved,
    key: JSON.stringify({ hasUnresolved, literalPaths }),
    rawCount: excludes.length,
  };
}

function isIncludedByJob(includes: readonly string[], requiredPath: string): boolean {
  return includes.some((includePath) => isSameOrSubtree(includePath, requiredPath));
}

function isExcludedByLiteral(literalPaths: readonly string[], requiredPath: string): boolean {
  return literalPaths.some(
    (excludePath) =>
      isSameOrSubtree(excludePath, requiredPath) || isSameOrSubtree(requiredPath, excludePath),
  );
}

function isFullyExcludedByLiteral(literalPaths: readonly string[], requiredPath: string): boolean {
  return literalPaths.some((excludePath) => isSameOrSubtree(excludePath, requiredPath));
}

/**
 * Compares independently supplied required source paths against caller-normalized
 * restic job observations within the same host identity.
 */
export function reviewBackupExclusionCoverage(
  input: BackupExclusionCoverageInput,
): BackupExclusionCoverageReport {
  if (!isPlainRecord(input)) fail();
  if (typeof input.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(input.requiredSources) || !isDenseArray(input.jobs)) fail();
  if (input.requiredSources.length > ITEM_LIMIT || input.jobs.length > ITEM_LIMIT) fail();

  const requiredKeySet = new Set<string>();
  const requiredSources: RequiredSourcePath[] = [];
  for (const entry of input.requiredSources) {
    if (!isPlainRecord(entry)) fail();
    if (!isIdentifier(entry.hostId) || !isNormalizedAbsolutePath(entry.path)) fail();
    const key = `${entry.hostId}\0${entry.path}`;
    if (requiredKeySet.has(key)) fail();
    requiredKeySet.add(key);
    requiredSources.push({ hostId: entry.hostId, path: entry.path });
  }
  requiredSources.sort(compareSource);

  let totalPathRefs = 0;
  const byJobId = new Map<string, NormalizedJob[]>();
  for (const entry of input.jobs) {
    if (!isPlainRecord(entry)) fail();
    if (!isIdentifier(entry.hostId) || !isIdentifier(entry.jobId)) fail();
    if (entry.status !== 'enabled' && entry.status !== 'disabled' && entry.status !== 'unknown') {
      fail();
    }
    const includes = normalizeIncludes(entry.includes);
    const excludes = normalizeExcludes(entry.excludes);
    totalPathRefs += includes.rawCount + excludes.rawCount;
    if (totalPathRefs > PATH_REF_LIMIT) fail();

    const ref = toJobRef(entry.hostId, entry.jobId);
    const normalized: NormalizedJob = {
      ref,
      status: entry.status,
      includes: includes.paths,
      includesKey: includes.key,
      excludes,
    };
    const bucket = byJobId.get(ref.id);
    if (bucket) bucket.push(normalized);
    else byJobId.set(ref.id, [normalized]);
  }

  const conflicts: JobIdentityConflict[] = [];
  const activeByHost = new Map<string, NormalizedJob[]>();
  const conflictingByHost = new Map<string, NormalizedJob[][]>();

  const pushToHost = <T>(map: Map<string, T[]>, hostId: string, value: T) => {
    const list = map.get(hostId);
    if (list) list.push(value);
    else map.set(hostId, [value]);
  };

  for (const observations of byJobId.values()) {
    const first = observations[0]!;
    const statusMismatch = observations.some((obs) => obs.status !== first.status);
    const includesMismatch = observations.some((obs) => obs.includesKey !== first.includesKey);
    const excludesMismatch = observations.some((obs) => obs.excludes.key !== first.excludes.key);

    if (statusMismatch || includesMismatch || excludesMismatch) {
      const reasons: JobConflictReason[] = [];
      if (statusMismatch) reasons.push('status-mismatch');
      if (includesMismatch) reasons.push('includes-mismatch');
      if (excludesMismatch) reasons.push('excludes-mismatch');
      reasons.sort(compareText);
      conflicts.push({
        id: first.ref.id,
        hostId: first.ref.hostId,
        jobId: first.ref.jobId,
        reasons,
        evidenceLevel: 'model_inferred',
      });
      pushToHost(conflictingByHost, first.ref.hostId, observations);
      continue;
    }

    pushToHost(activeByHost, first.ref.hostId, first);
  }

  conflicts.sort((a, b) => compareText(a.id, b.id));

  const sources: SourceCoverageAssessment[] = requiredSources.map((source) => {
    const coveringJobs: JobRef[] = [];
    const excludedJobs: JobRef[] = [];
    const disabledJobs: JobRef[] = [];
    const unknownJobs: JobRef[] = [];
    const conflictingJobs: JobRef[] = [];
    let hasUnresolvedExclusion = false;
    let hasUnknownStatus = false;

    const hostJobs = activeByHost.get(source.hostId) ?? [];
    for (const job of hostJobs) {
      if (!isIncludedByJob(job.includes, source.path)) continue;

      if (job.status === 'disabled') {
        disabledJobs.push(job.ref);
        continue;
      }

      if (job.status === 'unknown') {
        unknownJobs.push(job.ref);
        if (!isFullyExcludedByLiteral(job.excludes.literalPaths, source.path)) {
          hasUnknownStatus = true;
        }
        continue;
      }

      const excludedByLiteral = isExcludedByLiteral(job.excludes.literalPaths, source.path);
      if (excludedByLiteral) {
        excludedJobs.push(job.ref);
        if (
          job.excludes.hasUnresolved &&
          !isFullyExcludedByLiteral(job.excludes.literalPaths, source.path)
        ) {
          hasUnresolvedExclusion = true;
          unknownJobs.push(job.ref);
        }
        continue;
      }

      if (job.excludes.hasUnresolved) {
        hasUnresolvedExclusion = true;
        unknownJobs.push(job.ref);
        continue;
      }

      coveringJobs.push(job.ref);
    }

    const hostConflicts = conflictingByHost.get(source.hostId) ?? [];
    for (const observations of hostConflicts) {
      if (observations.some((obs) => isIncludedByJob(obs.includes, source.path))) {
        conflictingJobs.push(observations[0]!.ref);
      }
    }

    coveringJobs.sort(compareJobRef);
    excludedJobs.sort(compareJobRef);
    disabledJobs.sort(compareJobRef);
    unknownJobs.sort(compareJobRef);
    conflictingJobs.sort(compareJobRef);

    if (coveringJobs.length > 0) {
      return {
        hostId: source.hostId,
        path: source.path,
        status: 'covered',
        coveringJobs,
        excludedJobs,
        disabledJobs,
        unknownJobs,
        conflictingJobs,
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      };
    }

    const uncertaintyReasons = new Set<CoverageUncertaintyReason>();
    if (!input.inventoryComplete) uncertaintyReasons.add('incomplete-inventory');
    if (hasUnresolvedExclusion) uncertaintyReasons.add('unresolved-exclusion-pattern');
    if (hasUnknownStatus) uncertaintyReasons.add('unknown-job-status');
    if (conflictingJobs.length > 0) uncertaintyReasons.add('conflicting-job-identity');

    const sortedReasons = [...uncertaintyReasons].sort(compareText);

    let status: BackupCoverageStatus;
    if (sortedReasons.length > 0) {
      status = 'unknown';
    } else if (excludedJobs.length > 0) {
      status = 'excluded';
    } else if (disabledJobs.length > 0) {
      status = 'disabled-only';
    } else {
      status = 'absent';
    }

    return {
      hostId: source.hostId,
      path: source.path,
      status,
      coveringJobs,
      excludedJobs,
      disabledJobs,
      unknownJobs,
      conflictingJobs,
      uncertaintyReasons: sortedReasons,
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: BACKUP_EXCLUSION_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    sources,
    conflicts,
    limitations: [...REPORT_LIMITATIONS],
  };
}
