import { matchChange, type ChangedLineIndex, type ChangeMatch } from './changed-lines.js';
import { repositoryRelativePath } from './changed-lines.js';

/** Version admitted by this offline SQLFluff report projection. */
export const SQLFLUFF_PINNED_VERSION = '3.4.2' as const;
const MAX_FILES = 5000;
const MAX_VIOLATIONS = 20000;
const MAX_RULE_CODE = 64;

export interface SqlfluffViolation {
  readonly code: string;
  readonly line: number;
  readonly position: number;
  readonly description?: string;
  readonly fix?: unknown;
}

export type SqlfluffFileReport =
  | {
      readonly path: string;
      readonly status: 'succeeded';
      readonly violations: readonly SqlfluffViolation[];
    }
  | {
      readonly path: string;
      readonly status: 'failed';
      readonly failure: 'parsing' | 'templating';
    };

export interface SqlfluffChangeInput {
  readonly toolVersion: string;
  /** Reviewed repository-relative SQL file inventory. */
  readonly reviewedFiles: readonly string[];
  readonly reports: readonly SqlfluffFileReport[];
  readonly changedLines: ChangedLineIndex;
}

export interface SqlfluffChangeDiagnostic {
  readonly path: string;
  readonly line: number;
  readonly position: number;
  readonly code: string;
  readonly changeMatch: ChangeMatch;
  readonly evidenceLevel: 'static_tool';
}

export interface SqlfluffChangeFileResult {
  readonly path: string;
  readonly status: 'succeeded' | 'failed';
  readonly failure?: 'parsing' | 'templating';
  readonly diagnostics: readonly SqlfluffChangeDiagnostic[];
}

/** Projects already-decoded SQLFluff output; it never runs SQLFluff or retains SQL content. */
export function projectSqlfluffChangeEvidence(input: SqlfluffChangeInput): {
  readonly toolVersion: typeof SQLFLUFF_PINNED_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly files: readonly SqlfluffChangeFileResult[];
} {
  if (!input || input.toolVersion !== SQLFLUFF_PINNED_VERSION)
    throw new Error('untrusted SQLFluff version');
  if (!Array.isArray(input.reviewedFiles) || input.reviewedFiles.length > MAX_FILES)
    throw new Error('invalid reviewed file inventory');
  const inventory = new Set<string>();
  for (const rawPath of input.reviewedFiles) {
    if (typeof rawPath !== 'string' || repositoryRelativePath(rawPath, 'invalid_input') !== rawPath)
      throw new Error('invalid reviewed file inventory');
    if (!/\.sql$/iu.test(rawPath) || inventory.has(rawPath))
      throw new Error('invalid reviewed file inventory');
    inventory.add(rawPath);
  }
  if (!Array.isArray(input.reports) || input.reports.length > MAX_FILES)
    throw new Error('invalid report');
  const seenFiles = new Set<string>();
  let totalViolations = 0;
  const files: SqlfluffChangeFileResult[] = [];
  for (const report of input.reports) {
    if (!report || typeof report !== 'object' || typeof report.path !== 'string')
      throw new Error('invalid report');
    const path = repositoryRelativePath(report.path, 'invalid_input');
    if (!inventory.has(path) || seenFiles.has(path))
      throw new Error('report outside reviewed inventory');
    seenFiles.add(path);
    if (report.status === 'failed') {
      if (report.failure !== 'parsing' && report.failure !== 'templating')
        throw new Error('invalid failure');
      files.push({ path, status: 'failed', failure: report.failure, diagnostics: [] });
      continue;
    }
    if (report.status !== 'succeeded' || !Array.isArray(report.violations))
      throw new Error('invalid report');
    if (report.violations.length > MAX_VIOLATIONS - totalViolations)
      throw new Error('report limit exceeded');
    totalViolations += report.violations.length;
    const unique = new Map<string, SqlfluffChangeDiagnostic>();
    for (const violation of report.violations) {
      if (
        !violation ||
        typeof violation !== 'object' ||
        typeof violation.code !== 'string' ||
        !/^[A-Z][A-Z0-9_]{0,63}$/u.test(violation.code) ||
        violation.code.length > MAX_RULE_CODE ||
        !Number.isSafeInteger(violation.line) ||
        violation.line < 1 ||
        !Number.isSafeInteger(violation.position) ||
        violation.position < 1
      )
        throw new Error('invalid violation');
      const key = JSON.stringify([violation.line, violation.position, violation.code]);
      unique.set(key, {
        path,
        line: violation.line,
        position: violation.position,
        code: violation.code,
        changeMatch: matchChange(input.changedLines, path, violation.line),
        evidenceLevel: 'static_tool',
      });
    }
    const diagnostics = [...unique.values()].sort(
      (a, b) => a.line - b.line || a.position - b.position || a.code.localeCompare(b.code),
    );
    files.push({ path, status: 'succeeded', diagnostics });
  }
  if (seenFiles.size !== inventory.size) throw new Error('incomplete report inventory');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { toolVersion: SQLFLUFF_PINNED_VERSION, evidenceCeiling: 'static_tool', files };
}
