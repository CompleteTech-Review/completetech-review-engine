import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';

export const STYLELINT_WARNING_REGRESSIONS_VERSION = '1.0.0';

export interface StylelintRegressionExecution {
  readonly status: 'executed';
  readonly tier: 0;
  readonly tool: 'stylelint';
  readonly toolVersion: string;
  readonly configHash: string;
}
export interface StylelintRegressionWarning {
  readonly rule: string;
  readonly location: {
    readonly path: string;
    readonly line: number;
    readonly column?: number;
    readonly endLine?: number;
    readonly endColumn?: number;
  };
}
export interface StylelintRegressionInventory {
  readonly complete: boolean;
  readonly files: readonly string[];
}
export interface StylelintRegressionReport {
  readonly status: 'complete' | 'incomplete' | 'parse_failure';
  readonly warnings: readonly StylelintRegressionWarning[];
}
export interface StylelintLineCorrespondence {
  readonly baseStart: number;
  readonly headStart: number;
  readonly length: number;
}
export interface StylelintFileCorrespondence {
  readonly basePath: string;
  readonly headPath: string;
  readonly lines: readonly StylelintLineCorrespondence[];
}

type WarningAt = {
  readonly rule: string;
  readonly location: StylelintRegressionWarning['location'];
};
export type StylelintRegressionDiagnostic = WarningAt & {
  readonly change: ChangeMatch;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
};

const LIMIT = 1000;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const validText = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,127}$/.test(value);
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const canonical = (value: string): string => repositoryRelativePath(value, 'invalid_input');

function validateExecution(value: StylelintRegressionExecution): void {
  if (
    !value ||
    value.status !== 'executed' ||
    value.tier !== 0 ||
    value.tool !== 'stylelint' ||
    !validText(value.toolVersion) ||
    !validText(value.configHash)
  )
    invalid();
}
function validateWarning(value: StylelintRegressionWarning): void {
  if (
    !value ||
    !validText(value.rule) ||
    !value.location ||
    !validText(value.location.path) ||
    !positive(value.location.line)
  )
    invalid();
  const loc = value.location;
  if (
    (loc.column !== undefined && !positive(loc.column)) ||
    (loc.endLine !== undefined && (!positive(loc.endLine) || loc.endLine < loc.line)) ||
    (loc.endColumn !== undefined &&
      (!positive(loc.endColumn) ||
        loc.endLine === undefined ||
        (loc.endLine === loc.line && loc.column !== undefined && loc.endColumn < loc.column)))
  )
    invalid();
  canonical(loc.path);
}
function validateInventory(value: StylelintRegressionInventory): Set<string> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.files) ||
    value.files.length > LIMIT
  )
    invalid();
  const files = new Set<string>();
  for (const raw of value.files) {
    if (typeof raw !== 'string') invalid();
    const file = canonical(raw);
    if (files.has(file)) invalid();
    files.add(file);
  }
  return files;
}
function mapLine(
  file: StylelintFileCorrespondence,
  line: number,
  side: 'base' | 'head',
): number | null {
  for (const pair of file.lines) {
    const source = side === 'base' ? pair.baseStart : pair.headStart;
    const target = side === 'base' ? pair.headStart : pair.baseStart;
    if (line >= source && line < source + pair.length) return target + line - source;
  }
  return null;
}
function mappedBaseKey(
  warning: StylelintRegressionWarning,
  files: Map<string, StylelintFileCorrespondence>,
): string | null {
  const file = files.get(canonical(warning.location.path));
  if (!file) return null;
  const start = mapLine(file, warning.location.line, 'base');
  const end =
    warning.location.endLine === undefined
      ? undefined
      : mapLine(file, warning.location.endLine, 'base');
  if (start === null || end === null) return null;
  return key(
    warning.rule,
    file.headPath,
    start,
    warning.location.column,
    end,
    warning.location.endColumn,
  );
}
function key(
  rule: string,
  path: string,
  line: number,
  column?: number,
  endLine?: number,
  endColumn?: number,
): string {
  return JSON.stringify([rule, path, line, column ?? null, endLine ?? null, endColumn ?? null]);
}
function diagnostic(
  warning: StylelintRegressionWarning,
  changed: ReturnType<typeof indexChangedLines>,
): StylelintRegressionDiagnostic {
  const location = { ...warning.location, path: canonical(warning.location.path) };
  const ranges = changed.get(location.path) ?? [];
  const lastLine = location.endLine ?? location.line;
  const change: ChangeMatch = ranges.some(
    (range) => range.start <= lastLine && range.end >= location.line,
  )
    ? 'changed_line'
    : changed.has(location.path)
      ? 'changed_file'
      : 'unchanged_file';
  return {
    rule: warning.rule,
    location,
    change,
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  };
}

/** Compares two caller-normalized Stylelint inventories; it never invokes Stylelint. */
export function mapStylelintChangeEvidence(
  baseExecution: StylelintRegressionExecution,
  headExecution: StylelintRegressionExecution,
  baseInventory: StylelintRegressionInventory,
  headInventory: StylelintRegressionInventory,
  correspondence: readonly StylelintFileCorrespondence[],
  changedFiles: readonly ChangedFile[],
  baseReport: StylelintRegressionReport,
  headReport: StylelintRegressionReport,
) {
  validateExecution(baseExecution);
  validateExecution(headExecution);
  if (
    baseExecution.toolVersion !== headExecution.toolVersion ||
    baseExecution.configHash !== headExecution.configHash
  )
    invalid();
  const baseFiles = validateInventory(baseInventory);
  const headFiles = validateInventory(headInventory);
  if (
    !Array.isArray(correspondence) ||
    correspondence.length > LIMIT ||
    !Array.isArray(changedFiles) ||
    changedFiles.length > LIMIT
  )
    invalid();
  const files = new Map<string, StylelintFileCorrespondence>();
  const usedHeads = new Set<string>();
  for (const entry of correspondence) {
    if (
      !entry ||
      typeof entry.basePath !== 'string' ||
      typeof entry.headPath !== 'string' ||
      !Array.isArray(entry.lines) ||
      entry.lines.length > LIMIT
    )
      invalid();
    const basePath = canonical(entry.basePath);
    const headPath = canonical(entry.headPath);
    if (
      !baseFiles.has(basePath) ||
      !headFiles.has(headPath) ||
      files.has(basePath) ||
      usedHeads.has(headPath)
    )
      invalid();
    const ranges = entry.lines.map((range) => {
      if (
        !range ||
        !positive(range.baseStart) ||
        !positive(range.headStart) ||
        !positive(range.length) ||
        range.baseStart + range.length - 1 > Number.MAX_SAFE_INTEGER ||
        range.headStart + range.length - 1 > Number.MAX_SAFE_INTEGER
      )
        invalid();
      return range;
    });
    for (let i = 0; i < ranges.length; i++)
      for (let j = i + 1; j < ranges.length; j++) {
        const a = ranges[i]!;
        const b = ranges[j]!;
        if (
          (a.baseStart < b.baseStart + b.length && b.baseStart < a.baseStart + a.length) ||
          (a.headStart < b.headStart + b.length && b.headStart < a.headStart + a.length)
        )
          invalid();
      }
    files.set(basePath, { basePath, headPath, lines: ranges });
    usedHeads.add(headPath);
  }
  for (const report of [baseReport, headReport]) {
    if (
      !report ||
      !['complete', 'incomplete', 'parse_failure'].includes(report.status) ||
      !Array.isArray(report.warnings) ||
      report.warnings.length > LIMIT
    )
      invalid();
    for (const warning of report.warnings) validateWarning(warning);
  }
  const changed = indexChangedLines(changedFiles);
  const baseComplete = baseInventory.complete && baseReport.status === 'complete';
  const headComplete = headInventory.complete && headReport.status === 'complete';
  const baseBuckets = new Map<string, StylelintRegressionWarning[]>();
  const unknown: StylelintRegressionWarning[] = [];
  for (const warning of baseReport.warnings) {
    const mapped = mappedBaseKey(warning, files);
    if (mapped !== null) baseBuckets.set(mapped, [...(baseBuckets.get(mapped) ?? []), warning]);
    else unknown.push(warning);
  }
  const persistent: { base: StylelintRegressionWarning; head: StylelintRegressionWarning }[] = [];
  const added: StylelintRegressionDiagnostic[] = [];
  for (const warning of headReport.warnings) {
    if (
      !headFiles.has(canonical(warning.location.path)) ||
      !usedHeads.has(canonical(warning.location.path))
    ) {
      unknown.push(warning);
      continue;
    }
    const headCorrespondence = [...files.values()].find(
      (item) => item.headPath === canonical(warning.location.path),
    );
    if (
      !headCorrespondence ||
      mapLine(headCorrespondence, warning.location.line, 'head') === null ||
      (warning.location.endLine !== undefined &&
        mapLine(headCorrespondence, warning.location.endLine, 'head') === null)
    ) {
      unknown.push(warning);
      continue;
    }
    const countKey = key(
      warning.rule,
      canonical(warning.location.path),
      warning.location.line,
      warning.location.column,
      warning.location.endLine,
      warning.location.endColumn,
    );
    const bucket = baseBuckets.get(countKey) ?? [];
    if (bucket.length > 0) {
      const baseWarning = bucket.shift()!;
      persistent.push({ base: baseWarning, head: warning });
    } else if (headComplete && baseComplete) added.push(diagnostic(warning, changed));
    else unknown.push(warning);
  }
  const removed: StylelintRegressionWarning[] = [];
  if (baseComplete && headComplete) {
    for (const bucket of baseBuckets.values()) removed.push(...bucket);
  }
  const hasUnknown =
    unknown.length > 0 ||
    !baseComplete ||
    !headComplete ||
    [...baseFiles].some((file) => !files.has(file)) ||
    [...headFiles].some((file) => !usedHeads.has(file));
  return {
    validatorVersion: STYLELINT_WARNING_REGRESSIONS_VERSION,
    status:
      baseReport.status === 'parse_failure' || headReport.status === 'parse_failure'
        ? ('parse_failure' as const)
        : hasUnknown
          ? ('incomplete' as const)
          : ('complete' as const),
    coverage: hasUnknown ? ('unknown' as const) : ('complete' as const),
    tool: {
      name: 'stylelint' as const,
      version: baseExecution.toolVersion,
      configHash: baseExecution.configHash,
      tier: 0 as const,
    },
    added: added.sort(
      (a, b) =>
        a.location.path.localeCompare(b.location.path) ||
        a.location.line - b.location.line ||
        a.rule.localeCompare(b.rule),
    ),
    persistent: persistent.sort(
      (a, b) =>
        a.head.location.path.localeCompare(b.head.location.path) ||
        a.head.location.line - b.head.location.line ||
        a.head.rule.localeCompare(b.head.rule),
    ),
    removed: hasUnknown
      ? []
      : removed.sort(
          (a, b) =>
            canonical(a.location.path).localeCompare(canonical(b.location.path)) ||
            a.location.line - b.location.line ||
            a.rule.localeCompare(b.rule),
        ),
    unknown: unknown.sort(
      (a, b) =>
        canonical(a.location.path).localeCompare(canonical(b.location.path)) ||
        a.location.line - b.location.line ||
        a.rule.localeCompare(b.rule),
    ),
  };
}
