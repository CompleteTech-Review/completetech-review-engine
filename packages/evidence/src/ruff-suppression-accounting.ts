import { repositoryRelativePath } from './changed-lines.js';
import {
  compareRuffDiagnosticRegressions,
  type MappedFileCorrespondence,
  type RuffDiagnosticSnapshot,
} from './ruff-diagnostic-regressions.js';
import { NormalizationError, unsafeCharacters } from './sarif.js';

export const RUFF_SUPPRESSION_MAX_FILES = 5000;
export const RUFF_SUPPRESSION_MAX_RULES = 512;

export interface RuffSuppressionScope {
  readonly kind: 'file' | 'inline';
  readonly path: string;
  readonly line?: number;
  readonly ruleIds: readonly string[];
}

export interface RuffSuppressionReport {
  readonly snapshot: RuffDiagnosticSnapshot;
  readonly headSha: string;
  readonly files: readonly string[];
  readonly rules: readonly string[];
  readonly suppressionDisabled: boolean;
  /** Source-derived suppression locations supplied by the trusted caller. */
  readonly scopes: readonly RuffSuppressionScope[];
}

export interface RuffSuppressedDiagnostic {
  readonly ruleId: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly kind?: 'file' | 'inline';
  readonly occurrenceIndex: number;
}

export type RuffSuppressionResult =
  | {
      readonly comparable: true;
      readonly status: 'compared';
      readonly evidenceLevel: 'static_tool';
      readonly evidenceCeiling: 'static_tool';
      readonly suppressed: readonly RuffSuppressedDiagnostic[];
      readonly fixed: readonly RuffSuppressedDiagnostic[];
      readonly counts: { readonly suppressed: number; readonly fixed: number };
    }
  | {
      readonly comparable: false;
      readonly status: 'inconclusive';
      readonly reason:
        | 'failed_report'
        | 'partial_report'
        | 'not_executed'
        | 'provenance_mismatch'
        | 'roster_mismatch';
      readonly evidenceLevel: null;
      readonly evidenceCeiling: 'static_tool';
      readonly suppressed: readonly [];
      readonly fixed: readonly [];
      readonly counts: { readonly suppressed: 0; readonly fixed: 0 };
    };

function fail(reason: 'invalid_input' | 'invalid_provenance'): never {
  throw new NormalizationError(reason);
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function token(value: unknown, max = 256): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value ||
    unsafeCharacters(value)
  )
    return fail('invalid_input');
  return value;
}

function roster(value: unknown, max: number, paths: boolean): readonly string[] {
  if (!Array.isArray(value) || value.length > max) return fail('invalid_input');
  const items: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) return fail('invalid_input');
    const item = token(value[i], paths ? 4096 : 256);
    if (paths && repositoryRelativePath(item, 'invalid_input') !== item)
      return fail('invalid_input');
    items.push(item);
  }
  if (new Set(items).size !== items.length) return fail('invalid_input');
  return items.sort();
}

function checkReport(value: unknown, expectedDisabled: boolean): RuffSuppressionReport {
  if (!record(value) || value.suppressionDisabled !== expectedDisabled)
    return fail('invalid_input');
  const headSha = token(value.headSha);
  const files = roster(value.files, RUFF_SUPPRESSION_MAX_FILES, true);
  const rules = roster(value.rules, RUFF_SUPPRESSION_MAX_RULES, false);
  const scopes = value.scopes;
  if (!Array.isArray(scopes) || scopes.length > RUFF_SUPPRESSION_MAX_FILES * 4)
    return fail('invalid_input');
  for (let i = 0; i < scopes.length; i++) {
    if (!Object.hasOwn(scopes, i) || !record(scopes[i])) return fail('invalid_input');
    const scope = scopes[i];
    if (scope.kind !== 'file' && scope.kind !== 'inline') return fail('invalid_input');
    if (
      typeof scope.path !== 'string' ||
      repositoryRelativePath(scope.path, 'invalid_input') !== scope.path ||
      !files.includes(scope.path)
    )
      return fail('invalid_input');
    if (
      scope.kind === 'inline' &&
      (!Number.isSafeInteger(scope.line) || (scope.line as number) < 1)
    )
      return fail('invalid_input');
    if (scope.kind === 'file' && scope.line !== undefined) return fail('invalid_input');
    const scopeRules = roster(scope.ruleIds, RUFF_SUPPRESSION_MAX_RULES, false);
    if (scopeRules.some((rule) => !rules.includes(rule))) return fail('invalid_input');
  }
  if (
    !record(value.snapshot) ||
    !record(value.snapshot.report) ||
    !Array.isArray(value.snapshot.report.observations)
  )
    return fail('invalid_input');
  for (const observation of value.snapshot.report.observations) {
    if (
      !record(observation) ||
      !files.includes(String(observation.path)) ||
      !rules.includes(String(observation.ruleId))
    )
      return fail('invalid_input');
  }
  return {
    snapshot: value.snapshot as unknown as RuffDiagnosticSnapshot,
    headSha,
    files,
    rules,
    suppressionDisabled: expectedDisabled,
    scopes: scopes as RuffSuppressionScope[],
  };
}

type InconclusiveReason =
  'failed_report' | 'partial_report' | 'not_executed' | 'provenance_mismatch' | 'roster_mismatch';

function inconclusive(reason: InconclusiveReason): RuffSuppressionResult {
  return Object.freeze({
    comparable: false,
    status: 'inconclusive',
    reason,
    evidenceLevel: null,
    evidenceCeiling: 'static_tool',
    suppressed: Object.freeze([]) as readonly [],
    fixed: Object.freeze([]) as readonly [],
    counts: Object.freeze({ suppressed: 0, fixed: 0 }),
  });
}

/** Accounts for previously observed Ruff findings that disappear from an ordinary head run. */
export function accountRuffSuppressions(input: {
  readonly base: RuffDiagnosticSnapshot;
  readonly ordinaryHead: RuffSuppressionReport;
  readonly suppressionDisabledHead: RuffSuppressionReport;
  readonly correspondence: readonly MappedFileCorrespondence[];
}): RuffSuppressionResult {
  if (!record(input)) return fail('invalid_input');
  const ordinary = checkReport(input.ordinaryHead, false);
  const disabled = checkReport(input.suppressionDisabledHead, true);
  if (
    ordinary.headSha !== disabled.headSha ||
    ordinary.files.join('\0') !== disabled.files.join('\0') ||
    ordinary.rules.join('\0') !== disabled.rules.join('\0')
  )
    return inconclusive('roster_mismatch');

  const ordinaryComparison = compareRuffDiagnosticRegressions({
    base: input.base,
    head: ordinary.snapshot,
    correspondence: input.correspondence,
  });
  const disabledComparison = compareRuffDiagnosticRegressions({
    base: input.base,
    head: disabled.snapshot,
    correspondence: input.correspondence,
  });
  if (!ordinaryComparison.comparable || !disabledComparison.comparable) {
    const reason = !ordinaryComparison.comparable
      ? ordinaryComparison.reason
      : disabledComparison.comparable
        ? 'provenance_mismatch'
        : disabledComparison.reason;
    if (reason === 'failed_report' || reason === 'partial_report' || reason === 'not_executed')
      return inconclusive(reason);
    return inconclusive('provenance_mismatch');
  }
  if (
    ordinaryComparison.tool.version !== disabledComparison.tool.version ||
    ordinaryComparison.configDigest !== disabledComparison.configDigest
  )
    return inconclusive('provenance_mismatch');

  const key = (path: string, ruleId: string, start: number, end: number, occurrence: number) =>
    JSON.stringify([path, ruleId, start, end, occurrence]);
  const disabledResolved = new Set(
    disabledComparison.resolvedFromBase.map((o) =>
      key(o.path, o.ruleId, o.startLine, o.endLine, o.occurrenceIndex),
    ),
  );
  const mappings = input.correspondence;
  const scopes = [...ordinary.scopes].sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.kind, b.kind) ||
      (a.line ?? 0) - (b.line ?? 0),
  );
  const suppressed: RuffSuppressedDiagnostic[] = [];
  const fixed: RuffSuppressedDiagnostic[] = [];
  for (const prior of ordinaryComparison.resolvedFromBase) {
    const k = key(prior.path, prior.ruleId, prior.startLine, prior.endLine, prior.occurrenceIndex);
    const occurrenceIndex = prior.occurrenceIndex;
    const mapping = mappings.find((item) => item.basePath === prior.path);
    const range = mapping?.lineRanges.find(
      (item) => prior.startLine >= item.baseStart && prior.endLine <= item.baseEnd,
    );
    const mappedPath = range && mapping ? mapping.headPath : prior.path;
    const mappedStart = range
      ? prior.startLine + range.headStart - range.baseStart
      : prior.startLine;
    const mappedEnd = range ? prior.endLine + range.headStart - range.baseStart : prior.endLine;
    if (disabledResolved.has(k)) {
      fixed.push(
        Object.freeze({
          ruleId: prior.ruleId,
          path: mappedPath,
          startLine: mappedStart,
          endLine: mappedEnd,
          occurrenceIndex,
        }),
      );
      continue;
    }
    const scope = scopes.find(
      (candidate) =>
        candidate.path === mappedPath &&
        candidate.ruleIds.includes(prior.ruleId) &&
        (candidate.kind === 'file' || candidate.line === mappedStart),
    );
    if (scope)
      suppressed.push(
        Object.freeze({
          ruleId: prior.ruleId,
          path: mappedPath,
          startLine: mappedStart,
          endLine: mappedEnd,
          kind: scope.kind as 'file' | 'inline',
          occurrenceIndex,
        }),
      );
  }
  const sort = (a: RuffSuppressedDiagnostic, b: RuffSuppressedDiagnostic) =>
    compareStrings(a.path, b.path) ||
    compareStrings(a.ruleId, b.ruleId) ||
    a.startLine - b.startLine ||
    a.endLine - b.endLine ||
    a.occurrenceIndex - b.occurrenceIndex;
  suppressed.sort(sort);
  fixed.sort(sort);
  return Object.freeze({
    comparable: true,
    status: 'compared',
    evidenceLevel: 'static_tool',
    evidenceCeiling: 'static_tool',
    suppressed: Object.freeze(suppressed),
    fixed: Object.freeze(fixed),
    counts: Object.freeze({ suppressed: suppressed.length, fixed: fixed.length }),
  });
}
