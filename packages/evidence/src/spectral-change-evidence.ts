import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';

/** Offline mapping of caller-decoded Spectral diagnostics onto reviewed changed documents. */
export const SPECTRAL_CHANGE_EVIDENCE_VERSION = '1.0.0';
const LIMIT = 1000;

export interface SpectralPosition {
  readonly line: number;
  readonly character: number;
}
export interface SpectralRange {
  readonly start: SpectralPosition;
  readonly end: SpectralPosition;
}
export interface SpectralDiagnosticInput {
  readonly rule: string;
  readonly path: string;
  readonly range: SpectralRange;
  /** Spectral severity: 0 error, 1 warning, 2 information, 3 hint. */
  readonly severity: number;
}
export interface SpectralChangeDiagnostic {
  readonly rule: string;
  readonly severity: number;
  readonly toolVersion: string;
  readonly location: {
    readonly path: string;
    readonly start: { readonly line: number; readonly column: number };
    readonly end: { readonly line: number; readonly column: number };
  };
  readonly change: ReturnType<typeof matchChange>;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 256 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/u.test(value)
  );
}

function validVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/u.test(value)
  );
}

function validPosition(value: unknown): value is SpectralPosition {
  if (!record(value)) return false;
  return (
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 0 &&
    Number.isSafeInteger(value.character) &&
    (value.character as number) >= 0 &&
    (value.line as number) < Number.MAX_SAFE_INTEGER &&
    (value.character as number) < Number.MAX_SAFE_INTEGER
  );
}

function validRange(value: unknown): value is SpectralRange {
  if (!record(value) || !validPosition(value.start) || !validPosition(value.end)) return false;
  const start = value.start;
  const end = value.end;
  return end.line > start.line || (end.line === start.line && end.character >= start.character);
}

function orderedArray(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    value.length <= LIMIT &&
    Array.from({ length: value.length }, (_, i) => Object.hasOwn(value, i)).every(Boolean)
  );
}

function compare(left: SpectralChangeDiagnostic, right: SpectralChangeDiagnostic): number {
  return (
    left.location.path.localeCompare(right.location.path) ||
    left.location.start.line - right.location.start.line ||
    left.location.start.column - right.location.start.column ||
    left.location.end.line - right.location.end.line ||
    left.location.end.column - right.location.end.column ||
    left.rule.localeCompare(right.rule) ||
    left.severity - right.severity
  );
}

/**
 * The caller supplies decoded diagnostics, the separately verified executed tool version,
 * the reviewed document inventory and the already head-relative changed-file ranges.
 */
export function buildSpectralChangeEvidence(
  reviewedDocuments: readonly string[],
  toolVersion: string,
  diagnostics: readonly SpectralDiagnosticInput[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof SPECTRAL_CHANGE_EVIDENCE_VERSION;
  readonly diagnostics: readonly SpectralChangeDiagnostic[];
} {
  if (
    !orderedArray(reviewedDocuments) ||
    !validVersion(toolVersion) ||
    !orderedArray(diagnostics) ||
    !Array.isArray(changedFiles) ||
    changedFiles.length > LIMIT
  )
    invalid();

  const inventory = new Set<string>();
  for (const path of reviewedDocuments) {
    if (typeof path !== 'string' || path.length > 512 || inventory.has(path)) invalid();
    let canonical: string;
    try {
      canonical = repositoryRelativePath(path, 'invalid_input');
    } catch {
      invalid();
    }
    if (inventory.has(canonical)) invalid();
    inventory.add(canonical);
  }

  let changeIndex;
  try {
    changeIndex = indexChangedLines(changedFiles);
  } catch {
    invalid();
  }

  const result: SpectralChangeDiagnostic[] = [];
  for (const value of diagnostics) {
    if (
      !record(value) ||
      !validIdentifier(value.rule) ||
      typeof value.path !== 'string' ||
      value.path.length > 512 ||
      !validRange(value.range) ||
      !Number.isInteger(value.severity) ||
      (value.severity as number) < 0 ||
      (value.severity as number) > 3
    )
      invalid();
    let canonicalPath: string;
    try {
      canonicalPath = repositoryRelativePath(value.path, 'invalid_input');
    } catch {
      invalid();
    }
    if (!inventory.has(canonicalPath)) continue;
    const start = value.range.start;
    const end = value.range.end;
    const location = {
      path: canonicalPath,
      start: { line: start.line + 1, column: start.character + 1 },
      end: { line: end.line + 1, column: end.character + 1 },
    };
    result.push({
      rule: value.rule,
      severity: value.severity as number,
      toolVersion,
      location,
      change: matchChange(changeIndex, location.path, location.start.line),
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }
  result.sort(compare);
  return { validatorVersion: SPECTRAL_CHANGE_EVIDENCE_VERSION, diagnostics: result };
}
