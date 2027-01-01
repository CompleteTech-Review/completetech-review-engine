import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import {
  admitSpectralJsonObservations,
  type SpectralJsonAdmissionDiagnostic,
  type SpectralJsonObservation,
} from './spectral-json-admission.js';

/** Offline per-document coverage projection over admitted Spectral JSON observations. */
export const SPECTRAL_DOCUMENT_COVERAGE_VERSION = '1.0.0';

const LIMIT = 1000;
const MAX_PATH_LENGTH = 512;
const MAX_SOURCE_LENGTH = 4096;
const MAX_REVISION_LENGTH = 128;

export type SpectralDocumentExecutionStatus = 'completed' | 'failed' | 'skipped' | 'timed_out';

export type SpectralDocumentCoverageStatus = SpectralDocumentExecutionStatus | 'omitted';

const EXECUTION_STATUSES = new Set<SpectralDocumentExecutionStatus>([
  'completed',
  'failed',
  'skipped',
  'timed_out',
]);

export interface SpectralDocumentExecutionOutcome {
  /** Expected repository document path, relative or under the trusted checkout root. */
  readonly path: string;
  /** Trusted per-document execution outcome for the revision. */
  readonly status: SpectralDocumentExecutionStatus;
}

export interface SpectralDocumentCoverageInput {
  /** Trusted revision identifier binding the inventory and execution outcomes. */
  readonly revision: string;
  /** Explicit inventory of expected API document paths. */
  readonly expectedDocuments: readonly string[];
  /** Trusted per-document execution outcomes for this revision. */
  readonly outcomes: readonly SpectralDocumentExecutionOutcome[];
  /** Independently verified Spectral tool version executed for this revision. */
  readonly toolVersion: string;
  /** Decoded Spectral JSON observations routed through `admitSpectralJsonObservations`. */
  readonly observations: readonly SpectralJsonObservation[];
  /** Head-relative changed-file line ranges for this revision. */
  readonly changedFiles: readonly ChangedFile[];
  /** Optional caller-trusted absolute POSIX checkout root. */
  readonly repositoryRoot?: string;
}

export interface SpectralDocumentChangeSummary {
  readonly changedLine: number;
  readonly changedFile: number;
  readonly unchangedFile: number;
  readonly unmapped: number;
}

export interface SpectralDocumentCoverageEntry {
  readonly path: string;
  readonly status: SpectralDocumentCoverageStatus;
  readonly diagnosticCount: number;
  readonly changeSummary: SpectralDocumentChangeSummary;
  readonly diagnostics: readonly SpectralJsonAdmissionDiagnostic[];
}

export interface SpectralDocumentCoverageResult {
  readonly validatorVersion: typeof SPECTRAL_DOCUMENT_COVERAGE_VERSION;
  readonly revision: string;
  readonly toolVersion: string;
  readonly status: 'complete' | 'incomplete';
  readonly completedCount: number;
  readonly incompleteCount: number;
  readonly unlintedDocuments: readonly string[];
  readonly documents: readonly SpectralDocumentCoverageEntry[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function denseArray(value: unknown, limit: number): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    value.length <= limit &&
    Array.from({ length: value.length }, (_, index) => Object.hasOwn(value, index)).every(Boolean)
  );
}

function validRevision(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_REVISION_LENGTH &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/u.test(value)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalDocumentPath(raw: unknown, checkedRoot: string | undefined): string {
  if (typeof raw !== 'string' || raw.length > MAX_SOURCE_LENGTH) invalid();
  let canonical: string;
  try {
    canonical = repositoryRelativePath(raw, 'invalid_input', checkedRoot);
  } catch {
    invalid();
  }
  if (canonical.length > MAX_PATH_LENGTH) invalid();
  return canonical;
}

/**
 * Reconciles `admitSpectralJsonObservations` output with an explicit expected-document
 * inventory and trusted per-document execution outcomes for a single revision.
 *
 * Missing, skipped, failed or timed-out documents keep overall status `incomplete` so
 * an empty diagnostic list cannot certify that unlinted documents were reviewed.
 * Observations attributed to a non-completed expected document are rejected as
 * inconsistent normalized input.
 */
export function projectSpectralDocumentCoverage(
  input: SpectralDocumentCoverageInput,
): SpectralDocumentCoverageResult {
  if (
    !record(input) ||
    !validRevision(input.revision) ||
    !denseArray(input.expectedDocuments, LIMIT) ||
    !denseArray(input.outcomes, LIMIT)
  )
    invalid();

  let checkedRoot: string | undefined;
  try {
    checkedRoot = checkedRepositoryRoot(input.repositoryRoot, 'invalid_input');
  } catch {
    invalid();
  }

  const expectedSet = new Set<string>();
  const expectedPaths: string[] = [];
  for (const rawPath of input.expectedDocuments) {
    const canonical = canonicalDocumentPath(rawPath, checkedRoot);
    if (expectedSet.has(canonical)) invalid();
    expectedSet.add(canonical);
    expectedPaths.push(canonical);
  }
  expectedPaths.sort(compareText);

  const outcomeByPath = new Map<string, SpectralDocumentExecutionStatus>();
  for (const rawOutcome of input.outcomes) {
    if (
      !record(rawOutcome) ||
      typeof rawOutcome.status !== 'string' ||
      !EXECUTION_STATUSES.has(rawOutcome.status as SpectralDocumentExecutionStatus)
    )
      invalid();
    const canonical = canonicalDocumentPath(rawOutcome.path, checkedRoot);
    if (!expectedSet.has(canonical) || outcomeByPath.has(canonical)) invalid();
    outcomeByPath.set(canonical, rawOutcome.status as SpectralDocumentExecutionStatus);
  }

  const admitted = admitSpectralJsonObservations(
    expectedPaths,
    input.toolVersion,
    input.observations,
    input.changedFiles,
    checkedRoot,
  );

  const diagnosticsByPath = new Map<string, SpectralJsonAdmissionDiagnostic[]>();
  for (const path of expectedPaths) {
    diagnosticsByPath.set(path, []);
  }
  for (const diagnostic of admitted.diagnostics) {
    const path = diagnostic.location.path;
    const status: SpectralDocumentCoverageStatus = outcomeByPath.get(path) ?? 'omitted';
    if (status !== 'completed') invalid();
    diagnosticsByPath.get(path)!.push(diagnostic);
  }

  const documents: SpectralDocumentCoverageEntry[] = [];
  const unlintedDocuments: string[] = [];
  let completedCount = 0;

  for (const path of expectedPaths) {
    const status: SpectralDocumentCoverageStatus = outcomeByPath.get(path) ?? 'omitted';
    if (status === 'completed') {
      completedCount += 1;
    } else {
      unlintedDocuments.push(path);
    }

    const diagnostics = diagnosticsByPath.get(path)!;
    let changedLine = 0;
    let changedFile = 0;
    let unchangedFile = 0;
    let unmapped = 0;
    for (const diagnostic of diagnostics) {
      if (diagnostic.change === 'changed_line') changedLine += 1;
      else if (diagnostic.change === 'changed_file') changedFile += 1;
      else if (diagnostic.change === 'unchanged_file') unchangedFile += 1;
      else unmapped += 1;
    }

    documents.push({
      path,
      status,
      diagnosticCount: diagnostics.length,
      changeSummary: {
        changedLine,
        changedFile,
        unchangedFile,
        unmapped,
      },
      diagnostics,
    });
  }

  const incompleteCount = unlintedDocuments.length;
  return {
    validatorVersion: SPECTRAL_DOCUMENT_COVERAGE_VERSION,
    revision: input.revision,
    toolVersion: input.toolVersion,
    status: incompleteCount === 0 ? 'complete' : 'incomplete',
    completedCount,
    incompleteCount,
    unlintedDocuments,
    documents,
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  };
}
