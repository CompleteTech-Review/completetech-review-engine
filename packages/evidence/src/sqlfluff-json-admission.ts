import {
  projectSqlfluffChangeEvidence,
  SQLFLUFF_PINNED_VERSION,
  type SqlfluffChangeFileResult,
  type SqlfluffFileReport,
} from './sqlfluff-change-evidence.js';
import type { ChangedLineIndex } from './changed-lines.js';

const MAX_FILES = 5000;
const MAX_VIOLATIONS = 20000;
const MAX_PATH_LENGTH = 512;

/** The intentionally small SQLFluff JSON subset accepted by this offline adapter. */
export interface SqlfluffJsonViolation {
  readonly code: string;
  readonly start_line_no: number;
  readonly start_line_pos: number;
}

export interface SqlfluffJsonFile {
  readonly filepath: string;
  readonly violations: readonly SqlfluffJsonViolation[];
}

export interface SqlfluffJsonAdmissionInput {
  readonly toolVersion: string;
  readonly reviewedFiles: readonly string[];
  readonly lintFiles: readonly SqlfluffJsonFile[];
  readonly changedLines: ChangedLineIndex;
}

/** Maps a bounded, already-decoded SQLFluff JSON fixture subset to change evidence. */
export function mapSqlfluffJsonAdmission(input: SqlfluffJsonAdmissionInput): {
  readonly toolVersion: typeof SQLFLUFF_PINNED_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly files: readonly SqlfluffChangeFileResult[];
} {
  if (
    !input ||
    input.toolVersion !== SQLFLUFF_PINNED_VERSION ||
    !Array.isArray(input.reviewedFiles) ||
    input.reviewedFiles.length > MAX_FILES ||
    !Array.isArray(input.lintFiles) ||
    input.lintFiles.length > MAX_FILES
  )
    throw new Error('invalid SQLFluff JSON admission input');

  // Check all list sizes before allocating normalized reports or diagnostics.
  let totalViolations = 0;
  for (let i = 0; i < input.lintFiles.length; i++) {
    if (!Object.hasOwn(input.lintFiles, i))
      throw new Error('invalid SQLFluff JSON admission input');
    const file = input.lintFiles[i];
    if (!file || !Array.isArray(file.violations))
      throw new Error('invalid SQLFluff JSON admission input');
    if (file.violations.length > MAX_VIOLATIONS - totalViolations)
      throw new Error('SQLFluff JSON admission limit exceeded');
    totalViolations += file.violations.length;
  }

  const reports: SqlfluffFileReport[] = [];
  for (const file of input.lintFiles) {
    if (
      typeof file.filepath !== 'string' ||
      file.filepath.length > MAX_PATH_LENGTH ||
      !Array.isArray(file.violations)
    )
      throw new Error('invalid SQLFluff JSON admission input');

    let failure: 'parsing' | 'templating' | undefined;
    const violations = [];
    for (const violation of file.violations) {
      if (!violation || typeof violation !== 'object' || typeof violation.code !== 'string')
        throw new Error('invalid SQLFluff JSON admission input');
      if (violation.code === 'PRS' || violation.code === 'TMP') {
        const nextFailure = violation.code === 'PRS' ? 'parsing' : 'templating';
        if (failure && failure !== nextFailure) throw new Error('ambiguous SQLFluff file failure');
        failure = nextFailure;
        continue;
      }
      if (
        !Number.isSafeInteger(violation.start_line_no) ||
        violation.start_line_no < 1 ||
        !Number.isSafeInteger(violation.start_line_pos) ||
        violation.start_line_pos < 1
      )
        throw new Error('invalid SQLFluff JSON coordinate');
      violations.push({
        code: violation.code,
        line: violation.start_line_no,
        position: violation.start_line_pos,
      });
    }
    reports.push(
      failure
        ? { path: file.filepath, status: 'failed', failure }
        : { path: file.filepath, status: 'succeeded', violations },
    );
  }

  return projectSqlfluffChangeEvidence({
    toolVersion: input.toolVersion,
    reviewedFiles: input.reviewedFiles,
    reports,
    changedLines: input.changedLines,
  });
}
