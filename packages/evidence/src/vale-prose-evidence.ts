import {
  type ChangedFile,
  type ChangeMatch,
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
} from './changed-lines.js';

/**
 * Offline projector for caller-normalized Vale prose observations.
 * Runs no binary, reads no repository files, and establishes no provenance.
 */
export const VALE_PROSE_EVIDENCE_VERSION = '1.0.0';
export const VALE_MAX_FILES = 1000;
export const VALE_MAX_OBSERVATIONS = 2000;
const MAX_PATH_LENGTH = 512;
const MAX_CHECK_LENGTH = 128;
const MAX_VERSION_LENGTH = 128;

const PINNED_VERSION_PATTERN =
  /^[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/;
const CHECK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

const SEVERITIES = new Set<ValeSeverity>(['suggestion', 'warning', 'error']);
const FILE_STATUSES = new Set<ValeFileStatus>(['reviewed', 'skipped', 'failed']);

export type ValeSeverity = 'suggestion' | 'warning' | 'error';
export type ValeFileStatus = 'reviewed' | 'skipped' | 'failed';
export type ValeRunStatus = 'clean' | 'findings' | 'incomplete' | 'failed';

export interface ValeExecutionMetadata {
  readonly status: 'completed' | 'failed';
  readonly tool: 'vale';
  readonly toolVersion: string;
}

export interface ValeFileCoverage {
  readonly path: string;
  readonly status: ValeFileStatus;
}

export interface ValeObservation {
  readonly check: string;
  readonly severity: ValeSeverity;
  readonly path: string;
  readonly line: number;
}

export interface ValeProjectionInput {
  readonly files: readonly ValeFileCoverage[];
  readonly observations: readonly ValeObservation[];
  readonly changedFiles: readonly ChangedFile[];
}

export interface ValeProjectedFile {
  readonly path: string;
  readonly status: ValeFileStatus;
  readonly evidenceLevel: 'static_tool' | null;
}

export interface ValeProjectedFinding {
  readonly check: string;
  readonly severity: ValeSeverity;
  readonly path: string;
  readonly line: number;
  readonly change: ChangeMatch;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface ValeProjectionResult {
  readonly validatorVersion: typeof VALE_PROSE_EVIDENCE_VERSION;
  readonly tool: 'vale';
  readonly toolVersion: string;
  readonly status: ValeRunStatus;
  readonly evidenceLevel: 'static_tool' | null;
  readonly files: readonly ValeProjectedFile[];
  readonly findings: readonly ValeProjectedFinding[];
  readonly summary: {
    readonly reviewedFiles: number;
    readonly skippedFiles: number;
    readonly failedFiles: number;
    readonly findings: number;
    readonly duplicatesRemoved: number;
    readonly discardedObservations: number;
  };
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkBoundedArray(value: unknown, max: number): readonly unknown[] {
  if (!Array.isArray(value)) fail();
  const length = value.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > max) fail();
  return value;
}

function validPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) fail();
  let normalized: string;
  try {
    normalized = repositoryRelativePath(value, 'invalid_input');
  } catch {
    fail();
  }
  if (normalized !== value) fail();
  return normalized;
}

function validLine(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) fail();
  return value;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The caller must separately authenticate tool execution, pin the Vale version,
 * and bind the normalized observations, file inventory and changed lines to the
 * same reviewed snapshot.
 */
export function projectValeProseEvidence(
  execution: ValeExecutionMetadata,
  input: ValeProjectionInput,
): ValeProjectionResult {
  if (
    !isPlainRecord(execution) ||
    execution['tool'] !== 'vale' ||
    (execution['status'] !== 'completed' && execution['status'] !== 'failed') ||
    typeof execution['toolVersion'] !== 'string' ||
    execution['toolVersion'].length === 0 ||
    execution['toolVersion'].length > MAX_VERSION_LENGTH ||
    !PINNED_VERSION_PATTERN.test(execution['toolVersion'])
  )
    fail();

  if (!isPlainRecord(input)) fail();

  const rawFiles = checkBoundedArray(input['files'], VALE_MAX_FILES);
  const rawObservations = checkBoundedArray(input['observations'], VALE_MAX_OBSERVATIONS);
  let changedIndex;
  try {
    changedIndex = indexChangedLines(input['changedFiles'] as readonly ChangedFile[]);
  } catch {
    fail();
  }

  const fileStatuses = new Map<string, ValeFileStatus>();
  for (let i = 0; i < rawFiles.length; i++) {
    if (!Object.hasOwn(rawFiles, i)) fail();
    const entry = rawFiles[i];
    if (!isPlainRecord(entry)) fail();
    const path = validPath(entry['path']);
    const status = entry['status'];
    if (typeof status !== 'string' || !FILE_STATUSES.has(status as ValeFileStatus)) fail();
    if (fileStatuses.has(path)) fail();
    fileStatuses.set(path, status as ValeFileStatus);
  }

  const runCompleted = execution['status'] === 'completed';
  const files: ValeProjectedFile[] = [...fileStatuses.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([path, status]) => ({
      path,
      status,
      evidenceLevel: runCompleted && status === 'reviewed' ? 'static_tool' : null,
    }));

  let reviewedFiles = 0;
  let skippedFiles = 0;
  let failedFiles = 0;
  for (const file of files) {
    if (file.status === 'reviewed') reviewedFiles++;
    else if (file.status === 'skipped') skippedFiles++;
    else failedFiles++;
  }

  if (!runCompleted) {
    return {
      validatorVersion: VALE_PROSE_EVIDENCE_VERSION,
      tool: 'vale',
      toolVersion: execution['toolVersion'],
      status: 'failed',
      evidenceLevel: null,
      files,
      findings: [],
      summary: {
        reviewedFiles,
        skippedFiles,
        failedFiles,
        findings: 0,
        duplicatesRemoved: 0,
        discardedObservations: rawObservations.length,
      },
    };
  }

  const seen = new Set<string>();
  const findings: ValeProjectedFinding[] = [];
  let duplicatesRemoved = 0;

  for (let i = 0; i < rawObservations.length; i++) {
    if (!Object.hasOwn(rawObservations, i)) fail();
    const entry = rawObservations[i];
    if (!isPlainRecord(entry)) fail();
    const check = entry['check'];
    const severity = entry['severity'];
    const path = validPath(entry['path']);
    const line = validLine(entry['line']);
    if (
      typeof check !== 'string' ||
      check.length === 0 ||
      check.length > MAX_CHECK_LENGTH ||
      !CHECK_ID_PATTERN.test(check) ||
      typeof severity !== 'string' ||
      !SEVERITIES.has(severity as ValeSeverity)
    )
      fail();

    if (fileStatuses.get(path) !== 'reviewed') fail();

    const dedupeKey = JSON.stringify([path, line, check, severity]);
    if (seen.has(dedupeKey)) {
      duplicatesRemoved++;
      continue;
    }
    seen.add(dedupeKey);

    findings.push({
      check,
      severity: severity as ValeSeverity,
      path,
      line,
      change: matchChange(changedIndex, path, line),
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }

  findings.sort(
    (a, b) =>
      compareText(a.path, b.path) ||
      a.line - b.line ||
      compareText(a.check, b.check) ||
      compareText(a.severity, b.severity),
  );

  const completeCoverage = reviewedFiles > 0 && skippedFiles === 0 && failedFiles === 0;
  const status: ValeRunStatus = !completeCoverage
    ? 'incomplete'
    : findings.length > 0
      ? 'findings'
      : 'clean';

  return {
    validatorVersion: VALE_PROSE_EVIDENCE_VERSION,
    tool: 'vale',
    toolVersion: execution['toolVersion'],
    status,
    evidenceLevel: completeCoverage ? 'static_tool' : null,
    files,
    findings,
    summary: {
      reviewedFiles,
      skippedFiles,
      failedFiles,
      findings: findings.length,
      duplicatesRemoved,
      discardedObservations: 0,
    },
  };
}
