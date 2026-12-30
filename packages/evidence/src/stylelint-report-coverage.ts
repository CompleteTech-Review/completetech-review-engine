import { repositoryRelativePath, type ChangedFile } from './changed-lines.js';
import {
  mapStylelintChangeEvidence,
  type StylelintDiagnostic,
  type StylelintExecution,
  type StylelintFileInventory,
  type StylelintWarning,
} from './stylelint-change-evidence.js';

export const STYLELINT_REPORT_COVERAGE_VERSION = '1.0.0' as const;
const MAX_FILES = 1000;
const MAX_WARNINGS = 1000;
const MAX_PATH_LENGTH = 512;

export type StylelintFileOutcome = 'linted' | 'parse_failure' | 'skipped';
export type StylelintDerivedFileOutcome = StylelintFileOutcome | 'missing';
export type StylelintCoverageStatus = 'complete' | 'unknown';
export type StylelintReportCoverageStatus = 'complete' | 'unknown' | 'parse_failure';

export interface StylelintFileResult {
  readonly path: string;
  readonly outcome: StylelintFileOutcome;
  readonly warnings: readonly StylelintWarning[];
}

export interface StylelintPerFileReport {
  readonly files: readonly StylelintFileResult[];
}

export interface StylelintFileCoverageEntry {
  readonly path: string;
  readonly outcome: StylelintDerivedFileOutcome;
  readonly warningCount: number;
}

export interface StylelintReportCoverageSummary {
  readonly status: StylelintCoverageStatus;
  readonly complete: boolean;
  readonly expectedFiles: number;
  readonly lintedFiles: number;
  readonly cleanFiles: number;
  readonly warningFiles: number;
  readonly parseFailureFiles: number;
  readonly skippedFiles: number;
  readonly missingFiles: number;
}

export interface StylelintReportCoverageResult {
  readonly validatorVersion: typeof STYLELINT_REPORT_COVERAGE_VERSION;
  readonly status: StylelintReportCoverageStatus;
  readonly coverageStatus: StylelintCoverageStatus;
  readonly projectedStatus: 'complete' | 'incomplete' | 'parse_failure';
  readonly tool: { readonly name: 'stylelint'; readonly version: string; readonly tier: 0 };
  readonly coverage: StylelintReportCoverageSummary;
  readonly files: readonly StylelintFileCoverageEntry[];
  readonly diagnostics: readonly StylelintDiagnostic[];
}

const VALID_OUTCOMES = new Set<string>(['linted', 'parse_failure', 'skipped']);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isCanonicalPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    return false;
  }
  try {
    return repositoryRelativePath(value, 'invalid_input') === value;
  } catch {
    return false;
  }
}

function isRuleId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function readWarning(value: unknown, expectedPath: string): StylelintWarning {
  if (!isPlainObject(value)) invalid();
  const rule = value.rule;
  const loc = value.location;
  if (!isRuleId(rule) || !isPlainObject(loc)) invalid();
  const path = loc.path;
  const line = loc.line;
  const column = loc.column;
  const endLine = loc.endLine;
  const endColumn = loc.endColumn;
  if (
    !isCanonicalPath(path) ||
    path !== expectedPath ||
    !isPositiveInt(line) ||
    (column !== undefined && !isPositiveInt(column)) ||
    (endLine !== undefined && (!isPositiveInt(endLine) || endLine < line)) ||
    (endColumn !== undefined &&
      (!isPositiveInt(endColumn) ||
        endLine === undefined ||
        (endLine === line && column !== undefined && endColumn < column)))
  ) {
    invalid();
  }
  return {
    rule,
    location: {
      path,
      line,
      ...(column === undefined ? {} : { column }),
      ...(endLine === undefined ? {} : { endLine }),
      ...(endColumn === undefined ? {} : { endColumn }),
    },
  };
}

function compareWarnings(left: StylelintWarning, right: StylelintWarning): number {
  return (
    compareText(left.location.path, right.location.path) ||
    left.location.line - right.location.line ||
    (left.location.column ?? 0) - (right.location.column ?? 0) ||
    (left.location.endLine ?? 0) - (right.location.endLine ?? 0) ||
    (left.location.endColumn ?? 0) - (right.location.endColumn ?? 0) ||
    compareText(left.rule, right.rule)
  );
}

/**
 * Derives Stylelint report coverage from a trusted reviewed-file inventory and
 * decoded per-file outcomes, then delegates changed-line projection to
 * `mapStylelintChangeEvidence`. It neither runs nor authenticates Stylelint.
 */
export function mapStylelintReportCoverage(
  execution: StylelintExecution,
  inventory: StylelintFileInventory,
  changedFiles: readonly ChangedFile[],
  report: StylelintPerFileReport,
): StylelintReportCoverageResult {
  if (
    !isPlainObject(inventory) ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.files) ||
    inventory.files.length > MAX_FILES ||
    !Array.isArray(changedFiles) ||
    changedFiles.length > MAX_FILES ||
    !isPlainObject(report) ||
    !Array.isArray(report.files) ||
    report.files.length > MAX_FILES
  ) {
    invalid();
  }

  const reviewed = new Set<string>();
  const inventoryCount = inventory.files.length;
  for (let i = 0; i < inventoryCount; i++) {
    if (!Object.hasOwn(inventory.files, i)) invalid();
    const file = inventory.files[i];
    if (!isCanonicalPath(file) || reviewed.has(file)) invalid();
    reviewed.add(file);
  }

  const changedCount = changedFiles.length;
  for (let i = 0; i < changedCount; i++) {
    if (!Object.hasOwn(changedFiles, i)) invalid();
    const entry = changedFiles[i];
    if (!isPlainObject(entry) || !isCanonicalPath(entry.path)) invalid();
  }

  const byFile = new Map<string, { outcome: StylelintFileOutcome; warningCount: number }>();
  const warnings: StylelintWarning[] = [];
  let rawWarningCount = 0;
  const reportCount = report.files.length;
  for (let i = 0; i < reportCount; i++) {
    if (!Object.hasOwn(report.files, i)) invalid();
    const entry = report.files[i];
    if (!isPlainObject(entry)) invalid();
    const path = entry.path;
    const outcome = entry.outcome;
    const fileWarnings = entry.warnings;
    if (
      !isCanonicalPath(path) ||
      !reviewed.has(path) ||
      byFile.has(path) ||
      typeof outcome !== 'string' ||
      !VALID_OUTCOMES.has(outcome) ||
      !Array.isArray(fileWarnings) ||
      fileWarnings.length > MAX_WARNINGS - rawWarningCount
    ) {
      invalid();
    }
    rawWarningCount += fileWarnings.length;
    const typedOutcome = outcome as StylelintFileOutcome;
    if (typedOutcome !== 'linted' && fileWarnings.length > 0) invalid();
    const warningCount = fileWarnings.length;
    const seen = new Set<string>();
    for (let j = 0; j < warningCount; j++) {
      if (!Object.hasOwn(fileWarnings, j)) invalid();
      const warning = readWarning(fileWarnings[j], path);
      const { line, column, endLine, endColumn } = warning.location;
      const key = JSON.stringify([warning.rule, path, line, column, endLine, endColumn]);
      if (!seen.has(key)) {
        seen.add(key);
        warnings.push(warning);
      }
    }
    byFile.set(path, { outcome: typedOutcome, warningCount: seen.size });
  }

  const sortedPaths = [...reviewed].sort(compareText);
  const files: StylelintFileCoverageEntry[] = [];
  let lintedFiles = 0;
  let cleanFiles = 0;
  let warningFiles = 0;
  let parseFailureFiles = 0;
  let skippedFiles = 0;
  let missingFiles = 0;

  for (const path of sortedPaths) {
    const observed = byFile.get(path);
    if (!observed) {
      missingFiles++;
      files.push({ path, outcome: 'missing', warningCount: 0 });
      continue;
    }
    if (observed.outcome === 'linted') {
      lintedFiles++;
      if (observed.warningCount === 0) cleanFiles++;
      else warningFiles++;
    } else if (observed.outcome === 'parse_failure') {
      parseFailureFiles++;
    } else {
      skippedFiles++;
    }
    files.push({ path, outcome: observed.outcome, warningCount: observed.warningCount });
  }

  const complete =
    inventory.complete && missingFiles === 0 && skippedFiles === 0 && parseFailureFiles === 0;
  const coverageStatus: StylelintCoverageStatus = complete ? 'complete' : 'unknown';
  const projectorReportStatus: 'complete' | 'incomplete' | 'parse_failure' = complete
    ? 'complete'
    : inventory.complete &&
        parseFailureFiles > 0 &&
        lintedFiles === 0 &&
        skippedFiles === 0 &&
        missingFiles === 0
      ? 'parse_failure'
      : 'incomplete';
  const status: StylelintReportCoverageStatus = complete
    ? 'complete'
    : projectorReportStatus === 'parse_failure'
      ? 'parse_failure'
      : 'unknown';

  warnings.sort(compareWarnings);
  const projected = mapStylelintChangeEvidence(execution, inventory, changedFiles, {
    status: projectorReportStatus,
    warnings,
  });

  return {
    validatorVersion: STYLELINT_REPORT_COVERAGE_VERSION,
    status,
    coverageStatus,
    projectedStatus: projected.status,
    tool: projected.tool,
    coverage: {
      status: coverageStatus,
      complete,
      expectedFiles: sortedPaths.length,
      lintedFiles,
      cleanFiles,
      warningFiles,
      parseFailureFiles,
      skippedFiles,
      missingFiles,
    },
    files,
    diagnostics: projected.diagnostics,
  };
}
