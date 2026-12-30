import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import { unsafeCharacters } from './sarif.js';

export const RADON_COMPLEXITY_EVIDENCE_VERSION = '1.0.0';
const FILE_LIMIT = 5000;
const OBSERVATION_LIMIT = 100_000;

/** A function or method decoded by the caller from a trusted Radon report. */
export interface RadonComplexityObservation {
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly complexity: number;
}

export type RadonFileReport =
  | {
      readonly path: string;
      readonly status: 'measured';
      readonly observations: readonly RadonComplexityObservation[];
    }
  | { readonly path: string; readonly status: 'parsing_error'; readonly error: string };

export interface RadonComplexityInput {
  /** Radon version authenticated and pinned by the caller. */
  readonly radonVersion: string;
  readonly reviewedFiles: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  readonly threshold: number;
  /** Must contain exactly one outcome for every reviewed file. */
  readonly reports: readonly RadonFileReport[];
}

export interface RadonComplexityViolation {
  readonly path: string;
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly complexity: number;
  readonly threshold: number;
  readonly toolVersion: string;
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly change: ReturnType<typeof matchChange>;
}

/** Projects bounded, caller-decoded Radon observations; it never parses source or runs Radon. */
export function projectRadonComplexity(input: RadonComplexityInput): {
  readonly validatorVersion: typeof RADON_COMPLEXITY_EVIDENCE_VERSION;
  readonly tool: { readonly name: 'radon'; readonly version: string };
  readonly threshold: number;
  readonly evidenceLevel: 'static_tool';
  readonly violations: readonly RadonComplexityViolation[];
  readonly measuredFiles: readonly string[];
  readonly parsingErrors: readonly { readonly path: string; readonly error: string }[];
} {
  const invalid = (): never => {
    throw new Error('invalid Radon complexity evidence');
  };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { radonVersion, reviewedFiles, changedFiles, threshold, reports } = input;
  if (
    typeof radonVersion !== 'string' ||
    radonVersion.length > 128 ||
    !/^\d+\.\d+\.\d+(?:\.post\d+)?$/u.test(radonVersion) ||
    unsafeCharacters(radonVersion) ||
    !Number.isSafeInteger(threshold) ||
    threshold < 0 ||
    threshold > 1_000_000 ||
    !Array.isArray(reviewedFiles) ||
    reviewedFiles.length === 0 ||
    reviewedFiles.length > FILE_LIMIT ||
    !Array.isArray(reports) ||
    reports.length !== reviewedFiles.length ||
    !Array.isArray(changedFiles)
  )
    return invalid();

  const reviewed = new Set<string>();
  for (const path of reviewedFiles) {
    if (
      typeof path !== 'string' ||
      repositoryRelativePath(path, 'invalid_input') !== path ||
      reviewed.has(path)
    )
      return invalid();
    reviewed.add(path);
  }
  const changed = indexChangedLines(changedFiles);
  const reportByPath = new Map<string, RadonFileReport>();
  let observationCount = 0;
  for (const report of reports) {
    if (
      !report ||
      typeof report !== 'object' ||
      Array.isArray(report) ||
      typeof report.path !== 'string' ||
      repositoryRelativePath(report.path, 'invalid_input') !== report.path ||
      !reviewed.has(report.path) ||
      reportByPath.has(report.path)
    )
      return invalid();
    if (report.status === 'parsing_error') {
      if (
        typeof report.error !== 'string' ||
        report.error.length < 1 ||
        report.error.length > 2000 ||
        unsafeCharacters(report.error)
      )
        return invalid();
    } else if (report.status === 'measured') {
      if (!Array.isArray(report.observations)) return invalid();
      observationCount += report.observations.length;
      if (observationCount > OBSERVATION_LIMIT) return invalid();
      for (const observation of report.observations) {
        if (
          !observation ||
          typeof observation !== 'object' ||
          Array.isArray(observation) ||
          typeof observation.name !== 'string' ||
          observation.name.length < 1 ||
          observation.name.length > 512 ||
          observation.name.trim() !== observation.name ||
          unsafeCharacters(observation.name) ||
          !Number.isSafeInteger(observation.line) ||
          observation.line < 1 ||
          !Number.isSafeInteger(observation.column) ||
          observation.column < 0 ||
          !Number.isSafeInteger(observation.endLine) ||
          observation.endLine < observation.line ||
          !Number.isSafeInteger(observation.endColumn) ||
          observation.endColumn < 0 ||
          (observation.endLine === observation.line &&
            observation.endColumn < observation.column) ||
          !Number.isSafeInteger(observation.complexity) ||
          observation.complexity < 0 ||
          observation.complexity > 1_000_000
        )
          return invalid();
      }
    } else return invalid();
    reportByPath.set(report.path, report);
  }
  if (reportByPath.size !== reviewed.size) return invalid();

  const violations: RadonComplexityViolation[] = [];
  const measuredFiles: string[] = [];
  const parsingErrors: { path: string; error: string }[] = [];
  for (const path of [...reviewed].sort()) {
    const report = reportByPath.get(path)!;
    if (report.status === 'parsing_error') {
      parsingErrors.push(Object.freeze({ path, error: report.error }));
      continue;
    }
    measuredFiles.push(path);
    for (const observation of report.observations) {
      if (observation.complexity > threshold)
        violations.push(
          Object.freeze({
            path,
            name: observation.name,
            line: observation.line,
            column: observation.column,
            endLine: observation.endLine,
            endColumn: observation.endColumn,
            complexity: observation.complexity,
            threshold,
            toolVersion: radonVersion,
            source: 'static_tool',
            evidenceLevel: 'static_tool',
            change:
              changed
                .get(path)
                ?.some(
                  (range) => range.start <= observation.endLine && range.end >= observation.line,
                ) === true
                ? 'changed_line'
                : matchChange(changed, path, observation.line),
          }),
        );
    }
  }
  return Object.freeze({
    validatorVersion: RADON_COMPLEXITY_EVIDENCE_VERSION,
    tool: Object.freeze({ name: 'radon', version: radonVersion }),
    threshold,
    evidenceLevel: 'static_tool',
    violations: Object.freeze(violations),
    measuredFiles: Object.freeze(measuredFiles),
    parsingErrors: Object.freeze(parsingErrors),
  });
}
