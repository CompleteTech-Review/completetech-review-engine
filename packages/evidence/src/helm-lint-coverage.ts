/** Offline projection of normalized Helm lint results. It never executes Helm. */
export const HELM_LINT_MAX_CHECKS = 10000;
export const HELM_LINT_MAX_OBSERVATIONS = 20000;

export type HelmLintSeverity = 'warning' | 'error';
export interface HelmLintExpectedCheck {
  readonly id: string;
  readonly templatePath: string;
}
export interface HelmLintObservation {
  readonly checkId: string;
  readonly severity: HelmLintSeverity;
  readonly code: string;
  readonly line: number;
  readonly column?: number;
}
export interface HelmLintReport {
  readonly chart: { readonly name: string; readonly version: string };
  readonly revision: string;
  readonly toolVersion: string;
  readonly checkedCheckIds: readonly string[];
  readonly status: 'completed' | 'failed';
  readonly truncated: boolean;
  readonly observations: readonly HelmLintObservation[];
}

const MAX_TEXT = 256;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAX_TEXT &&
  /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/u.test(value);
const checkId = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 512 && /^[A-Za-z0-9][A-Za-z0-9_./-]*$/u.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/u.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const fail = (): never => {
  throw new Error('invalid normalized Helm lint input');
};

/**
 * Projects a bounded expected chart check inventory and its pinned normalized report.
 * A report is successful only when it explicitly completed without truncation and
 * accounts for every expected check. Missing reports and partial runs carry no evidence.
 */
export function projectHelmLintCoverage(input: {
  readonly chart: { readonly name: string; readonly version: string };
  readonly revision: string;
  readonly toolVersion: string;
  readonly expectedChecks: readonly HelmLintExpectedCheck[];
  readonly report?: HelmLintReport;
}) {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.revision) ||
    !identifier(input.toolVersion) ||
    !Array.isArray(input.expectedChecks) ||
    input.expectedChecks.length === 0 ||
    input.expectedChecks.length > HELM_LINT_MAX_CHECKS
  )
    fail();

  const expected = new Map<string, string>();
  const paths = new Map<string, string>();
  for (const check of input.expectedChecks) {
    if (
      !check ||
      !checkId(check.id) ||
      !validPath(check.templatePath) ||
      !check.templatePath.startsWith('templates/')
    )
      fail();
    if (expected.has(check.id) || paths.has(check.templatePath)) fail();
    expected.set(check.id, check.templatePath);
    paths.set(check.templatePath, check.id);
  }

  const base = {
    source: 'static_tool' as const,
    chart: { name: input.chart.name, version: input.chart.version },
    revision: input.revision,
    tool: { name: 'helm' as const, version: input.toolVersion },
    checkedCount: 0,
    expectedCount: expected.size,
    findings: [] as Array<{
      checkId: string;
      severity: HelmLintSeverity;
      code: string;
      source: { templatePath: string; line: number; column: number | null };
      evidenceLevel: 'static_tool';
    }>,
    duplicatesRemoved: 0,
  };
  const empty = (status: 'unavailable' | 'incomplete' | 'failed' | 'conflicting') => ({
    ...base,
    status,
    evidenceLevel: null,
  });
  if (input.report === undefined) return empty('unavailable');

  const report = input.report;
  if (
    !report ||
    !report.chart ||
    report.chart.name !== input.chart.name ||
    report.chart.version !== input.chart.version ||
    report.revision !== input.revision ||
    report.toolVersion !== input.toolVersion
  )
    fail();
  if (report.status !== 'completed' && report.status !== 'failed') fail();
  if (
    typeof report.truncated !== 'boolean' ||
    !Array.isArray(report.checkedCheckIds) ||
    report.checkedCheckIds.length > HELM_LINT_MAX_CHECKS ||
    !Array.isArray(report.observations) ||
    report.observations.length > HELM_LINT_MAX_OBSERVATIONS
  )
    fail();

  const checked = new Set<string>();
  for (const id of report.checkedCheckIds) {
    if (!checkId(id) || !expected.has(id) || checked.has(id)) fail();
    checked.add(id);
  }
  if (report.status === 'failed') return empty('failed');
  if (report.truncated || checked.size !== expected.size) return empty('incomplete');

  const unique = new Map<string, (typeof base.findings)[number]>();
  const locations = new Map<string, string>();
  let conflict = false;
  for (const item of report.observations) {
    if (
      !item ||
      !checked.has(item.checkId) ||
      (item.severity !== 'warning' && item.severity !== 'error') ||
      !identifier(item.code) ||
      !Number.isSafeInteger(item.line) ||
      item.line < 1 ||
      (item.column !== undefined && (!Number.isSafeInteger(item.column) || item.column < 1))
    )
      fail();
    const column = item.column ?? null;
    const location = JSON.stringify([item.checkId, item.line, column]);
    const signature = JSON.stringify([item.severity, item.code]);
    const previous = locations.get(location);
    if (previous !== undefined && previous !== signature) conflict = true;
    locations.set(location, signature);
    const key = JSON.stringify([item.checkId, item.severity, item.code, item.line, column]);
    if (unique.has(key)) base.duplicatesRemoved++;
    else
      unique.set(key, {
        checkId: item.checkId,
        severity: item.severity,
        code: item.code,
        source: { templatePath: expected.get(item.checkId)!, line: item.line, column },
        evidenceLevel: 'static_tool',
      });
  }
  base.checkedCount = checked.size;
  if (conflict)
    return { ...base, findings: [], status: 'conflicting' as const, evidenceLevel: null };
  base.findings = [...unique.values()].sort(
    (a, b) =>
      compare(a.source.templatePath, b.source.templatePath) ||
      a.source.line - b.source.line ||
      (a.source.column ?? 0) - (b.source.column ?? 0) ||
      compare(a.code, b.code) ||
      compare(a.severity, b.severity),
  );
  return {
    ...base,
    status: base.findings.length ? ('findings' as const) : ('clean' as const),
    evidenceLevel: 'static_tool' as const,
  };
}
