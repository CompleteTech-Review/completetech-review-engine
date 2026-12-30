import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';

export const STYLELINT_CHANGE_EVIDENCE_VERSION = '1.0.0';
const LIMIT = 1000;

export interface StylelintWarning {
  readonly rule: string;
  readonly location: {
    readonly path: string;
    readonly line: number;
    readonly column?: number;
    readonly endLine?: number;
    readonly endColumn?: number;
  };
}
export interface StylelintExecution {
  readonly status: 'executed';
  readonly tier: 0;
  readonly tool: 'stylelint';
  readonly toolVersion: string;
}
export interface StylelintFileInventory {
  readonly complete: boolean;
  readonly files: readonly string[];
}
export interface StylelintReport {
  readonly status: 'complete' | 'incomplete' | 'parse_failure';
  readonly warnings: readonly StylelintWarning[];
}
export interface StylelintDiagnostic {
  readonly rule: string;
  readonly location: StylelintWarning['location'];
  readonly change: ChangeMatch | 'unreviewed_file';
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function id(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
}
function version(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function path(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512) return false;
  try {
    repositoryRelativePath(value, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function canonicalPath(value: string): string {
  return repositoryRelativePath(value, 'invalid_input');
}
function validWarning(value: unknown): value is StylelintWarning {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const warning = value as StylelintWarning;
  const loc = warning.location;
  return (
    !!loc &&
    typeof loc === 'object' &&
    !Array.isArray(loc) &&
    id(warning.rule) &&
    path(loc.path) &&
    positive(loc.line) &&
    (loc.column === undefined || positive(loc.column)) &&
    (loc.endLine === undefined || (positive(loc.endLine) && loc.endLine >= loc.line)) &&
    (loc.endColumn === undefined ||
      (positive(loc.endColumn) &&
        loc.endLine !== undefined &&
        (loc.endLine > loc.line || loc.column === undefined || loc.endColumn >= loc.column)))
  );
}

/** Projects caller-normalized Stylelint output. It neither runs nor authenticates Stylelint. */
export function mapStylelintChangeEvidence(
  execution: StylelintExecution,
  inventory: StylelintFileInventory,
  changedFiles: readonly ChangedFile[],
  report: StylelintReport,
): {
  readonly validatorVersion: typeof STYLELINT_CHANGE_EVIDENCE_VERSION;
  readonly status: 'complete' | 'incomplete' | 'parse_failure';
  readonly tool: { readonly name: 'stylelint'; readonly version: string; readonly tier: 0 };
  readonly diagnostics: readonly StylelintDiagnostic[];
} {
  if (
    !execution ||
    execution.status !== 'executed' ||
    execution.tier !== 0 ||
    execution.tool !== 'stylelint' ||
    !version(execution.toolVersion) ||
    !inventory ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.files) ||
    inventory.files.length > LIMIT ||
    !Array.isArray(changedFiles) ||
    changedFiles.length > LIMIT ||
    !report ||
    !['complete', 'incomplete', 'parse_failure'].includes(report.status) ||
    !Array.isArray(report.warnings) ||
    report.warnings.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const reviewed = new Set<string>();
  for (const file of inventory.files) {
    if (!path(file) || reviewed.has(canonicalPath(file)))
      throw new Error('invalid normalized input');
    reviewed.add(canonicalPath(file));
  }
  const changed = indexChangedLines(changedFiles);
  // The changed-line index is an independent input and must describe only inventoried files.
  for (const file of changed.keys())
    if (!reviewed.has(file)) throw new Error('invalid normalized input');
  for (const warning of report.warnings)
    if (!validWarning(warning)) throw new Error('invalid normalized input');

  const status =
    report.status === 'parse_failure'
      ? 'parse_failure'
      : report.status === 'incomplete' || !inventory.complete
        ? 'incomplete'
        : 'complete';
  const unique = new Map<string, StylelintDiagnostic>();
  if (status === 'complete')
    for (const warning of report.warnings) {
      const { line, column, endLine, endColumn } = warning.location;
      const file = canonicalPath(warning.location.path);
      const location = {
        path: file,
        line,
        ...(column === undefined ? {} : { column }),
        ...(endLine === undefined ? {} : { endLine }),
        ...(endColumn === undefined ? {} : { endColumn }),
      };
      let change: StylelintDiagnostic['change'] = 'unreviewed_file';
      if (reviewed.has(file)) {
        const ranges = changed.get(file) ?? [];
        const lastLine = endLine ?? line;
        const overlaps = ranges.some((range) => range.start <= lastLine && range.end >= line);
        change = overlaps ? 'changed_line' : matchChange(changed, file, null);
      }
      const diagnostic: StylelintDiagnostic = {
        rule: warning.rule,
        location,
        change,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      };
      unique.set(
        JSON.stringify([warning.rule, file, line, column, endLine, endColumn]),
        diagnostic,
      );
    }
  const diagnostics = [...unique.values()].sort((a, b) => {
    const ak = JSON.stringify([a.location.path, a.location.line, a.location.column ?? 0, a.rule]);
    const bk = JSON.stringify([b.location.path, b.location.line, b.location.column ?? 0, b.rule]);
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
  return {
    validatorVersion: STYLELINT_CHANGE_EVIDENCE_VERSION,
    status,
    tool: { name: 'stylelint', version: execution.toolVersion, tier: 0 },
    diagnostics,
  };
}
