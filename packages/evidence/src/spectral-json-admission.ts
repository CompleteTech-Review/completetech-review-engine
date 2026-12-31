import {
  buildSpectralChangeEvidence,
  type SpectralChangeDiagnostic,
  type SpectralDiagnosticInput,
  type SpectralRange,
} from './spectral-change-evidence.js';
import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';

/** Admits a bounded, decoded subset of Spectral JSON into offline change evidence. */
export const SPECTRAL_JSON_ADMISSION_VERSION = '1.0.0';
const LIMIT = 1000;
const PROPERTY_DEPTH_LIMIT = 64;
const PROPERTY_SEGMENT_LIMIT = 256;

export interface SpectralJsonObservation {
  /** Spectral's source document, resolved only against the caller-trusted checkout root. */
  readonly source: string;
  /** Spectral rule code. */
  readonly code: string;
  /** Logical JSON/YAML property path, separate from the source document path. */
  readonly path: readonly (string | number)[];
  readonly range: SpectralRange;
  readonly severity: number;
}

export interface SpectralJsonAdmissionDiagnostic extends SpectralChangeDiagnostic {
  readonly propertyPath: readonly (string | number)[];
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

function validPropertyPath(value: unknown): value is readonly (string | number)[] {
  if (!denseArray(value, PROPERTY_DEPTH_LIMIT)) return false;
  return value.every(
    (segment) =>
      (typeof segment === 'string' &&
        segment.length <= PROPERTY_SEGMENT_LIMIT &&
        ![...segment].some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        })) ||
      (Number.isSafeInteger(segment) && (segment as number) >= 0),
  );
}

function diagnosticKey(diagnostic: {
  readonly rule: string;
  readonly severity: number;
  readonly location: {
    readonly path: string;
    readonly start: { readonly line: number; readonly column: number };
    readonly end: { readonly line: number; readonly column: number };
  };
  readonly change: string;
}): string {
  return JSON.stringify([
    diagnostic.rule,
    diagnostic.severity,
    diagnostic.location.path,
    diagnostic.location.start.line,
    diagnostic.location.start.column,
    diagnostic.location.end.line,
    diagnostic.location.end.column,
    diagnostic.change,
  ]);
}

/**
 * Maps decoded Spectral observations through the existing reviewed-document mapper.
 * The checkout root is trusted caller context; each observation source supplies its
 * repository path while its logical `path` stays attached as `propertyPath`.
 */
export function admitSpectralJsonObservations(
  reviewedDocuments: readonly string[],
  toolVersion: string,
  observations: readonly SpectralJsonObservation[],
  changedFiles: readonly ChangedFile[],
  repositoryRoot?: string,
): {
  readonly validatorVersion: typeof SPECTRAL_JSON_ADMISSION_VERSION;
  readonly diagnostics: readonly SpectralJsonAdmissionDiagnostic[];
} {
  if (!denseArray(observations, LIMIT)) invalid();
  let checkedRoot: string | undefined;
  try {
    checkedRoot = checkedRepositoryRoot(repositoryRoot, 'invalid_input');
  } catch {
    invalid();
  }

  const normalized: SpectralDiagnosticInput[] = [];
  const propertyPaths: (readonly (string | number)[])[] = [];
  for (const observation of observations) {
    if (
      !record(observation) ||
      typeof observation.source !== 'string' ||
      observation.source.length > 4096 ||
      typeof observation.code !== 'string' ||
      !validPropertyPath(observation.path) ||
      !record(observation.range) ||
      !Number.isInteger(observation.severity) ||
      (observation.severity as number) < 0 ||
      (observation.severity as number) > 3
    )
      invalid();
    let source: string;
    try {
      source = repositoryRelativePath(observation.source, 'invalid_input', checkedRoot);
    } catch {
      invalid();
    }
    normalized.push({
      rule: observation.code,
      path: source,
      range: observation.range as unknown as SpectralRange,
      severity: observation.severity as number,
    });
    propertyPaths.push([...observation.path]);
  }

  const mapped = buildSpectralChangeEvidence(
    reviewedDocuments,
    toolVersion,
    normalized,
    changedFiles,
  );
  const reviewed = new Set<string>();
  for (const value of reviewedDocuments) {
    try {
      reviewed.add(repositoryRelativePath(value, 'invalid_input', checkedRoot));
    } catch {
      invalid();
    }
  }
  const pathsByKey = new Map<string, (readonly (string | number)[])[]>();
  for (let index = 0; index < normalized.length; index++) {
    const diagnostic = normalized[index]!;
    if (!reviewed.has(diagnostic.path)) continue;
    const projected = mapped.diagnostics.find(
      (candidate) =>
        candidate.rule === diagnostic.rule &&
        candidate.severity === diagnostic.severity &&
        candidate.location.path === diagnostic.path &&
        candidate.location.start.line === diagnostic.range.start.line + 1 &&
        candidate.location.start.column === diagnostic.range.start.character + 1 &&
        candidate.location.end.line === diagnostic.range.end.line + 1 &&
        candidate.location.end.column === diagnostic.range.end.character + 1,
    );
    if (!projected) invalid();
    const key = diagnosticKey(projected);
    const queue = pathsByKey.get(key) ?? [];
    queue.push(propertyPaths[index]!);
    pathsByKey.set(key, queue);
  }

  const diagnostics = mapped.diagnostics.map((diagnostic) => {
    const propertyPath = pathsByKey.get(diagnosticKey(diagnostic))?.shift();
    if (!propertyPath) invalid();
    return { ...diagnostic, propertyPath };
  });
  return { validatorVersion: SPECTRAL_JSON_ADMISSION_VERSION, diagnostics };
}
