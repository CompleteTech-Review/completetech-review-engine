import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedLineIndex,
} from './changed-lines.js';
import {
  projectSqlfluffChangeEvidence,
  SQLFLUFF_PINNED_VERSION,
  type SqlfluffFileReport,
  type SqlfluffViolation,
} from './sqlfluff-change-evidence.js';

const MAX_FILES = 5000;
const MAX_COORDINATES = 200_000;
type ValidatedFileMapping = SqlfluffFileMapping & {
  readonly coordinateByOldKey: ReadonlyMap<string, SqlfluffCoordinateMapping>;
};

/** A caller-trusted mapping from a baseline coordinate to its head coordinate. */
export interface SqlfluffCoordinateMapping {
  readonly beforeLine: number;
  readonly beforePosition: number;
  readonly headLine: number;
  readonly headPosition: number;
}

/** Explicit path identity and coordinate mapping for one paired SQL file. */
export interface SqlfluffFileMapping {
  readonly beforePath: string;
  readonly headPath: string;
  readonly coordinates: readonly SqlfluffCoordinateMapping[];
}

export interface SqlfluffViolationRegressionInput {
  readonly beforeToolVersion: string;
  readonly headToolVersion: string;
  readonly beforeReports: readonly SqlfluffFileReport[];
  readonly headReports: readonly SqlfluffFileReport[];
  readonly fileMappings: readonly SqlfluffFileMapping[];
  readonly changedHeadLines: ChangedLineIndex;
}

export interface SqlfluffRegressionDiagnostic {
  readonly path: string;
  readonly line: number;
  readonly position: number;
  readonly code: string;
  readonly evidenceLevel: 'static_tool';
}

export type SqlfluffFileRegression =
  | {
      readonly path: string;
      readonly status: 'available';
      readonly newViolations: readonly SqlfluffRegressionDiagnostic[];
    }
  | {
      readonly path: string;
      readonly status: 'unavailable';
      readonly reason: 'before_parsing' | 'before_templating' | 'head_parsing' | 'head_templating';
      readonly newViolations: readonly [];
    };

/** Compares pinned, decoded reports using only the caller's explicit file and coordinate mapping. */
export function compareSqlfluffViolationRegressions(input: SqlfluffViolationRegressionInput): {
  readonly toolVersion: typeof SQLFLUFF_PINNED_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly files: readonly SqlfluffFileRegression[];
} {
  if (
    !input ||
    input.beforeToolVersion !== SQLFLUFF_PINNED_VERSION ||
    input.headToolVersion !== SQLFLUFF_PINNED_VERSION ||
    !Array.isArray(input.fileMappings) ||
    input.fileMappings.length > MAX_FILES
  )
    throw new Error('invalid SQLFluff comparison input');

  const beforePaths: string[] = [];
  const headPaths: string[] = [];
  const seenBefore = new Set<string>();
  const seenHead = new Set<string>();
  let coordinateCount = 0;
  const mappings = new Map<string, ValidatedFileMapping>();
  for (const mapping of input.fileMappings) {
    if (!mapping || typeof mapping !== 'object')
      throw new Error('invalid SQLFluff comparison input');
    if (
      typeof mapping.beforePath !== 'string' ||
      typeof mapping.headPath !== 'string' ||
      repositoryRelativePath(mapping.beforePath, 'invalid_input') !== mapping.beforePath ||
      repositoryRelativePath(mapping.headPath, 'invalid_input') !== mapping.headPath ||
      seenBefore.has(mapping.beforePath) ||
      seenHead.has(mapping.headPath)
    )
      throw new Error('invalid SQLFluff comparison input');
    seenBefore.add(mapping.beforePath);
    seenHead.add(mapping.headPath);
    beforePaths.push(mapping.beforePath);
    headPaths.push(mapping.headPath);
    if (
      !Array.isArray(mapping.coordinates) ||
      mapping.coordinates.length > MAX_COORDINATES - coordinateCount
    )
      throw new Error('invalid SQLFluff comparison input');
    coordinateCount += mapping.coordinates.length;
    const coordinateKeys = new Set<string>();
    const headKeys = new Set<string>();
    const coordinateByOldKey = new Map<string, SqlfluffCoordinateMapping>();
    for (const coordinate of mapping.coordinates) {
      if (
        !coordinate ||
        ![
          coordinate.beforeLine,
          coordinate.beforePosition,
          coordinate.headLine,
          coordinate.headPosition,
        ].every((n) => Number.isSafeInteger(n) && n > 0)
      )
        throw new Error('invalid SQLFluff comparison input');
      const oldKey = JSON.stringify([coordinate.beforeLine, coordinate.beforePosition]);
      const newKey = JSON.stringify([coordinate.headLine, coordinate.headPosition]);
      if (coordinateKeys.has(oldKey) || headKeys.has(newKey))
        throw new Error('invalid SQLFluff comparison input');
      coordinateKeys.add(oldKey);
      headKeys.add(newKey);
      coordinateByOldKey.set(oldKey, coordinate);
    }
    mappings.set(mapping.headPath, { ...mapping, coordinateByOldKey });
  }

  const before = projectSqlfluffChangeEvidence({
    toolVersion: input.beforeToolVersion,
    reviewedFiles: beforePaths,
    reports: input.beforeReports,
    changedLines: indexChangedLines([]),
  });
  const head = projectSqlfluffChangeEvidence({
    toolVersion: input.headToolVersion,
    reviewedFiles: headPaths,
    reports: input.headReports,
    changedLines: input.changedHeadLines,
  });
  const beforeByPath = new Map(before.files.map((file) => [file.path, file]));
  const beforeReports = new Map(
    input.beforeReports.map((report) => [
      repositoryRelativePath(report.path, 'invalid_input'),
      report,
    ]),
  );
  const headReports = new Map(
    input.headReports.map((report) => [
      repositoryRelativePath(report.path, 'invalid_input'),
      report,
    ]),
  );
  const results: SqlfluffFileRegression[] = [];

  for (const headFile of head.files) {
    const mapping = mappings.get(headFile.path)!;
    const beforeFile = beforeByPath.get(mapping.beforePath)!;
    const rawBefore = beforeReports.get(mapping.beforePath)!;
    const rawHead = headReports.get(headFile.path)!;
    if (beforeFile.status === 'failed' || headFile.status === 'failed') {
      const failedSide = beforeFile.status === 'failed' ? 'before' : 'head';
      const failure = beforeFile.status === 'failed' ? beforeFile.failure : headFile.failure;
      results.push({
        path: headFile.path,
        status: 'unavailable',
        reason: failure === 'parsing' ? `${failedSide}_parsing` : `${failedSide}_templating`,
        newViolations: [],
      });
      continue;
    }
    const beforeCounts = new Map<string, number>();
    for (const violation of rawBefore.status === 'succeeded' ? rawBefore.violations : []) {
      const coordinate = (
        mapping as SqlfluffFileMapping & {
          readonly coordinateByOldKey: ReadonlyMap<string, SqlfluffCoordinateMapping>;
        }
      ).coordinateByOldKey.get(JSON.stringify([violation.line, violation.position]));
      if (!coordinate) continue;
      const key = identity(violation.code, coordinate.headLine, coordinate.headPosition);
      beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1);
    }
    const newViolations: SqlfluffRegressionDiagnostic[] = [];
    for (const violation of rawHead.status === 'succeeded' ? rawHead.violations : []) {
      if (matchChange(input.changedHeadLines, headFile.path, violation.line) !== 'changed_line')
        continue;
      const key = identity(violation.code, violation.line, violation.position);
      const count = beforeCounts.get(key) ?? 0;
      if (count > 0) beforeCounts.set(key, count - 1);
      else
        newViolations.push({
          path: headFile.path,
          line: violation.line,
          position: violation.position,
          code: violation.code,
          evidenceLevel: 'static_tool',
        });
    }
    newViolations.sort(
      (left, right) =>
        left.line - right.line ||
        left.position - right.position ||
        left.code.localeCompare(right.code),
    );
    results.push({ path: headFile.path, status: 'available', newViolations });
  }
  return { toolVersion: SQLFLUFF_PINNED_VERSION, evidenceCeiling: 'static_tool', files: results };
}

function identity(code: SqlfluffViolation['code'], line: number, position: number): string {
  return JSON.stringify([code, line, position]);
}
