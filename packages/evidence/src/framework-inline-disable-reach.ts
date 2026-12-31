import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';
import { projectFrameworkLintEvidence } from './framework-lint-evidence.js';
import { type FrameworkLintSuppressionLocation } from './framework-lint-suppression-delta.js';
import {
  TOOL_JSON_MAX_RESULTS,
  type JsonEvidenceOrigin,
  type NormalizedJsonResult,
} from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export const INLINE_DISABLE_REACH_MAX_ENTRIES = TOOL_JSON_MAX_RESULTS;
const MAX_IDENTIFIER_LENGTH = 512;

export type FrameworkInlineDirectiveKind = 'block_disable' | 'disable_next_line' | 'disable_line';

export type FrameworkInlineDirectiveScope =
  { readonly kind: 'all' } | { readonly kind: 'rules'; readonly ruleIds: readonly string[] };

/**
 * Caller-supplied structured inline disable directive metadata.
 * Excludes raw comment text and justification text.
 */
export interface FrameworkInlineDirective {
  readonly directiveId: string;
  readonly path: string;
  readonly toolVersion: string;
  readonly kind: FrameworkInlineDirectiveKind;
  readonly disableLine: number;
  readonly disableEndLine?: number | undefined;
  readonly enableLine?: number | undefined;
  readonly coveredStartLine: number;
  readonly coveredEndLine: number;
  readonly ruleScope: FrameworkInlineDirectiveScope;
}

/** Caller-supplied statement correspondence record across baseline and head snapshots. */
export interface FrameworkStatementLocation {
  readonly statementId: string;
  readonly path: string;
  readonly toolVersion: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** Caller-supplied suppression observation with optional explicit statement binding. */
export interface FrameworkInlineSuppressionObservation extends FrameworkLintSuppressionLocation {
  readonly statementId?: string | undefined;
}

export interface FrameworkInlineDisableReachSnapshotInput {
  readonly report?: Uint8Array | undefined;
  readonly changedFiles: readonly ChangedFile[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
  readonly ruleIds: readonly string[];
  readonly repositoryRoot?: string;
  readonly suppressions?: readonly FrameworkInlineSuppressionObservation[] | undefined;
  readonly directives?: readonly FrameworkInlineDirective[] | undefined;
  readonly statements?: readonly FrameworkStatementLocation[] | undefined;
}

export interface FrameworkInlineDisableReachInput {
  readonly baseline: FrameworkInlineDisableReachSnapshotInput;
  readonly head: FrameworkInlineDisableReachSnapshotInput;
}

export interface FrameworkInlineDisableReachSpan {
  readonly startLine: number;
  readonly endLine: number;
}

export interface FrameworkInlineDisableReachDirectiveLocation {
  readonly directiveId: string;
  readonly kind: FrameworkInlineDirectiveKind;
  readonly disableLine: number;
  readonly disableEndLine: number;
  readonly enableLine: number | null;
  readonly coveredStartLine: number;
  readonly coveredEndLine: number;
  readonly ruleScope: FrameworkInlineDirectiveScope;
}

export type InlineDisableReachExpansionReason =
  'earlier_disable_placement' | 'moved_enable_boundary' | 'both_boundaries_expanded';

export interface FrameworkInlineDisableReachExplanation {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly severity: 'high' | 'medium' | 'info';
  readonly change: ChangeMatch;
  readonly suppressionKind: string;
  readonly statementId: string;
  readonly expansionReason: InlineDisableReachExpansionReason;
  readonly baselineDiagnostic: FrameworkInlineDisableReachSpan;
  readonly headSuppression: FrameworkInlineDisableReachSpan;
  readonly baselineStatement: FrameworkInlineDisableReachSpan;
  readonly headStatement: FrameworkInlineDisableReachSpan;
  readonly baselineDirective: FrameworkInlineDisableReachDirectiveLocation;
  readonly headDirective: FrameworkInlineDisableReachDirectiveLocation;
}

export interface FrameworkInlineDisableReachUnexplainedSuppression {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly reason: 'no_matching_expanded_directive';
  readonly baselineDiagnostic: FrameworkInlineDisableReachSpan;
  readonly headSuppression: FrameworkInlineDisableReachSpan;
  readonly statementId: string | null;
}

export type InlineDisableReachAmbiguousReason =
  | 'missing_location'
  | 'multiple_active_diagnostics'
  | 'duplicate_suppression_rows'
  | 'duplicate_directive_id'
  | 'duplicate_statement_id'
  | 'directive_kind_changed'
  | 'directive_scope_changed'
  | 'overlapping_directive_scopes';

export interface FrameworkInlineDisableReachAmbiguousMatch {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly reason: InlineDisableReachAmbiguousReason;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly statementId: string | null;
  readonly candidateDirectiveIds: readonly string[];
}

export type FrameworkInlineDisableReachResult =
  | {
      readonly status: 'missing_evidence';
      readonly reason:
        | 'baseline_report_missing'
        | 'head_report_missing'
        | 'baseline_suppressions_missing'
        | 'head_suppressions_missing'
        | 'baseline_directives_missing'
        | 'head_directives_missing'
        | 'baseline_statements_missing'
        | 'head_statements_missing';
    }
  | {
      readonly status: 'tool_version_mismatch';
      readonly baselineToolVersion: string;
      readonly headToolVersion: string;
    }
  | {
      readonly status: 'rule_selection_changed';
      readonly baselineRuleIds: readonly string[];
      readonly headRuleIds: readonly string[];
    }
  | {
      readonly status: 'parse_errors';
      readonly toolVersion: string;
      readonly ruleIds: readonly string[];
      readonly baselineParseErrors: readonly NormalizedJsonResult[];
      readonly headParseErrors: readonly NormalizedJsonResult[];
    }
  | {
      readonly status: 'compared';
      readonly toolVersion: string;
      readonly ruleIds: readonly string[];
      readonly source: 'model' | 'static_tool' | 'test';
      readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced';
      readonly explainedByExpandedDirective: readonly FrameworkInlineDisableReachExplanation[];
      readonly unexplained: readonly FrameworkInlineDisableReachUnexplainedSuppression[];
      readonly ambiguous: readonly FrameworkInlineDisableReachAmbiguousMatch[];
    };

interface NormalizedDirective {
  readonly directiveId: string;
  readonly path: string;
  readonly toolVersion: string;
  readonly kind: FrameworkInlineDirectiveKind;
  readonly disableLine: number;
  readonly disableEndLine: number;
  readonly enableLine: number | null;
  readonly coveredStartLine: number;
  readonly coveredEndLine: number;
  readonly ruleScope: FrameworkInlineDirectiveScope;
}

interface NormalizedStatement {
  readonly statementId: string;
  readonly path: string;
  readonly toolVersion: string;
  readonly startLine: number;
  readonly endLine: number;
}

interface NormalizedSuppression {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly kind: string;
  readonly statementId: string | null;
}

function identifier(value: unknown, max = MAX_IDENTIFIER_LENGTH): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > max ||
    unsafeCharacters(value)
  )
    throw new NormalizationError('invalid_input');
  return value;
}

function lineInteger(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new NormalizationError('invalid_input');
  return value as number;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sameRuleSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

function normalizeRuleScope(scope: unknown): FrameworkInlineDirectiveScope {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope))
    throw new NormalizationError('invalid_input');
  const raw = scope as { kind?: unknown; ruleIds?: unknown };
  if (raw.kind === 'all') {
    return Object.freeze({ kind: 'all' });
  }
  if (raw.kind === 'rules') {
    if (!Array.isArray(raw.ruleIds)) throw new NormalizationError('invalid_input');
    const count = raw.ruleIds.length;
    if (count > TOOL_JSON_MAX_RESULTS) throw new NormalizationError('size_limit');
    if (count === 0) throw new NormalizationError('invalid_input');
    const unique = new Set<string>();
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(raw.ruleIds, i)) throw new NormalizationError('invalid_input');
      unique.add(identifier(raw.ruleIds[i]));
    }
    const sorted = [...unique].sort(compareStrings);
    return Object.freeze({ kind: 'rules', ruleIds: Object.freeze(sorted) });
  }
  throw new NormalizationError('invalid_input');
}

function sameRuleScope(
  a: FrameworkInlineDirectiveScope,
  b: FrameworkInlineDirectiveScope,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'all' || b.kind === 'all') return true;
  if (a.ruleIds.length !== b.ruleIds.length) return false;
  for (let i = 0; i < a.ruleIds.length; i++) {
    if (a.ruleIds[i] !== b.ruleIds[i]) return false;
  }
  return true;
}

function scopeCoversRule(scope: FrameworkInlineDirectiveScope, ruleId: string): boolean {
  if (scope.kind === 'all') return true;
  return scope.ruleIds.includes(ruleId);
}

function scopeIntersectsSelection(
  scope: FrameworkInlineDirectiveScope,
  selectedRuleIds: ReadonlySet<string>,
): boolean {
  if (scope.kind === 'all') return true;
  return scope.ruleIds.some((ruleId) => selectedRuleIds.has(ruleId));
}

function isSpanInside(
  startLine: number,
  endLine: number,
  intervalStart: number,
  intervalEnd: number,
): boolean {
  return startLine >= intervalStart && endLine <= intervalEnd;
}

function entityKey(path: string, toolVersion: string, id: string): string {
  return `${path}\0${toolVersion}\0${id}`;
}

function directiveLocationView(
  entry: NormalizedDirective,
): FrameworkInlineDisableReachDirectiveLocation {
  return Object.freeze({
    directiveId: entry.directiveId,
    kind: entry.kind,
    disableLine: entry.disableLine,
    disableEndLine: entry.disableEndLine,
    enableLine: entry.enableLine,
    coveredStartLine: entry.coveredStartLine,
    coveredEndLine: entry.coveredEndLine,
    ruleScope: entry.ruleScope,
  });
}

function classifyExpansion(
  baseStmt: NormalizedStatement,
  baseDir: NormalizedDirective,
): InlineDisableReachExpansionReason {
  const beforeStart = baseStmt.startLine < baseDir.coveredStartLine;
  const afterEnd = baseStmt.endLine > baseDir.coveredEndLine;
  if (beforeStart && afterEnd) return 'both_boundaries_expanded';
  if (beforeStart) return 'earlier_disable_placement';
  return 'moved_enable_boundary';
}

function normalizeDirectives(
  entries: readonly FrameworkInlineDirective[],
  repositoryRoot: string | undefined,
  toolVersion: string,
  selectedRuleIds: ReadonlySet<string>,
): Map<string, NormalizedDirective[]> {
  if (!Array.isArray(entries)) throw new NormalizationError('invalid_input');
  const count = entries.length;
  if (count > INLINE_DISABLE_REACH_MAX_ENTRIES) throw new NormalizationError('size_limit');
  const root = checkedRepositoryRoot(repositoryRoot, 'invalid_input');
  const byId = new Map<string, NormalizedDirective[]>();

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(entries, i)) throw new NormalizationError('invalid_input');
    const raw = entries[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new NormalizationError('invalid_input');

    const directiveId = identifier(raw.directiveId);
    const path = repositoryRelativePath(
      typeof raw.path === 'string' ? raw.path : '',
      'invalid_input',
      root,
    );
    const entryToolVersion = identifier(raw.toolVersion);
    if (
      raw.kind !== 'block_disable' &&
      raw.kind !== 'disable_next_line' &&
      raw.kind !== 'disable_line'
    ) {
      throw new NormalizationError('invalid_input');
    }
    const disableLine = lineInteger(raw.disableLine);
    const disableEndLine =
      raw.disableEndLine === undefined ? disableLine : lineInteger(raw.disableEndLine);
    if (disableEndLine < disableLine) throw new NormalizationError('invalid_input');
    const enableLine = raw.enableLine === undefined ? null : lineInteger(raw.enableLine);
    const coveredStartLine = lineInteger(raw.coveredStartLine);
    const coveredEndLine = lineInteger(raw.coveredEndLine);
    if (coveredEndLine < coveredStartLine) throw new NormalizationError('invalid_input');

    if (raw.kind === 'block_disable') {
      if (coveredStartLine < disableLine) throw new NormalizationError('invalid_input');
      if (enableLine !== null && (enableLine < disableEndLine || coveredEndLine > enableLine))
        throw new NormalizationError('invalid_input');
    } else if (raw.kind === 'disable_next_line') {
      if (enableLine !== null) throw new NormalizationError('invalid_input');
      if (coveredStartLine !== disableEndLine + 1 || coveredEndLine !== disableEndLine + 1)
        throw new NormalizationError('invalid_input');
    } else {
      if (enableLine !== null) throw new NormalizationError('invalid_input');
      if (coveredStartLine !== disableLine || coveredEndLine !== disableEndLine)
        throw new NormalizationError('invalid_input');
    }

    const ruleScope = normalizeRuleScope(raw.ruleScope);
    if (entryToolVersion !== toolVersion || !scopeIntersectsSelection(ruleScope, selectedRuleIds))
      continue;

    const key = entityKey(path, entryToolVersion, directiveId);
    let bucket = byId.get(key);
    if (!bucket) {
      bucket = [];
      byId.set(key, bucket);
    }
    bucket.push(
      Object.freeze({
        directiveId,
        path,
        toolVersion: entryToolVersion,
        kind: raw.kind,
        disableLine,
        disableEndLine,
        enableLine,
        coveredStartLine,
        coveredEndLine,
        ruleScope,
      }),
    );
  }
  return byId;
}

function normalizeStatements(
  entries: readonly FrameworkStatementLocation[],
  repositoryRoot: string | undefined,
  toolVersion: string,
): Map<string, NormalizedStatement[]> {
  if (!Array.isArray(entries)) throw new NormalizationError('invalid_input');
  const count = entries.length;
  if (count > INLINE_DISABLE_REACH_MAX_ENTRIES) throw new NormalizationError('size_limit');
  const root = checkedRepositoryRoot(repositoryRoot, 'invalid_input');
  const byId = new Map<string, NormalizedStatement[]>();

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(entries, i)) throw new NormalizationError('invalid_input');
    const raw = entries[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new NormalizationError('invalid_input');

    const statementId = identifier(raw.statementId);
    const path = repositoryRelativePath(
      typeof raw.path === 'string' ? raw.path : '',
      'invalid_input',
      root,
    );
    const entryToolVersion = identifier(raw.toolVersion);
    const startLine = lineInteger(raw.startLine);
    const endLine = lineInteger(raw.endLine);
    if (endLine < startLine) throw new NormalizationError('invalid_input');

    if (entryToolVersion !== toolVersion) continue;
    const key = entityKey(path, entryToolVersion, statementId);
    let bucket = byId.get(key);
    if (!bucket) {
      bucket = [];
      byId.set(key, bucket);
    }
    bucket.push(
      Object.freeze({
        statementId,
        path,
        toolVersion: entryToolVersion,
        startLine,
        endLine,
      }),
    );
  }
  return byId;
}

function normalizeSuppressionObservations(
  entries: readonly FrameworkInlineSuppressionObservation[],
  repositoryRoot: string | undefined,
  toolVersion: string,
  selectedRuleIds: ReadonlySet<string>,
): NormalizedSuppression[] {
  if (!Array.isArray(entries)) throw new NormalizationError('invalid_input');
  const count = entries.length;
  if (count > INLINE_DISABLE_REACH_MAX_ENTRIES) throw new NormalizationError('size_limit');
  const root = checkedRepositoryRoot(repositoryRoot, 'invalid_input');
  const normalized: NormalizedSuppression[] = [];

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(entries, i)) throw new NormalizationError('invalid_input');
    const raw = entries[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new NormalizationError('invalid_input');

    const path = repositoryRelativePath(
      typeof raw.path === 'string' ? raw.path : '',
      'invalid_input',
      root,
    );
    const entryToolVersion = identifier(raw.toolVersion);
    const ruleId = identifier(raw.ruleId);
    const startLine = lineInteger(raw.startLine);
    const endLine = lineInteger(raw.endLine);
    if (endLine < startLine) throw new NormalizationError('invalid_input');
    const kind = identifier(raw.kind);
    const statementId = raw.statementId === undefined ? null : identifier(raw.statementId);

    if (entryToolVersion !== toolVersion || !selectedRuleIds.has(ruleId)) continue;
    normalized.push(
      Object.freeze({
        path,
        toolVersion: entryToolVersion,
        ruleId,
        startLine,
        endLine,
        kind,
        statementId,
      }),
    );
  }
  return normalized;
}

function combineEvidenceLevel(
  a: 'model_inferred' | 'static_tool' | 'test_reproduced',
  b: 'model_inferred' | 'static_tool' | 'test_reproduced',
): 'model_inferred' | 'static_tool' | 'test_reproduced' {
  if (a === 'model_inferred' || b === 'model_inferred') return 'model_inferred';
  return a;
}

function combineSource(
  a: 'model' | 'static_tool' | 'test',
  b: 'model' | 'static_tool' | 'test',
): 'model' | 'static_tool' | 'test' {
  if (a === 'model' || b === 'model') return 'model';
  return a;
}

function sortExplanations(
  items: FrameworkInlineDisableReachExplanation[],
): FrameworkInlineDisableReachExplanation[] {
  return items.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.ruleId, b.ruleId) ||
      compareStrings(a.headDirective.directiveId, b.headDirective.directiveId) ||
      compareStrings(a.statementId, b.statementId) ||
      a.headSuppression.startLine - b.headSuppression.startLine ||
      a.headSuppression.endLine - b.headSuppression.endLine,
  );
}

function sortUnexplained(
  items: FrameworkInlineDisableReachUnexplainedSuppression[],
): FrameworkInlineDisableReachUnexplainedSuppression[] {
  return items.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.ruleId, b.ruleId) ||
      a.headSuppression.startLine - b.headSuppression.startLine ||
      a.headSuppression.endLine - b.headSuppression.endLine ||
      compareStrings(a.statementId ?? '', b.statementId ?? ''),
  );
}

function sortAmbiguous(
  items: FrameworkInlineDisableReachAmbiguousMatch[],
): FrameworkInlineDisableReachAmbiguousMatch[] {
  return items.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.ruleId, b.ruleId) ||
      compareStrings(a.reason, b.reason) ||
      (a.startLine ?? -1) - (b.startLine ?? -1) ||
      (a.endLine ?? -1) - (b.endLine ?? -1) ||
      compareStrings(a.statementId ?? '', b.statementId ?? '') ||
      compareStrings(a.candidateDirectiveIds.join('\0'), b.candidateDirectiveIds.join('\0')),
  );
}

/**
 * Explain newly suppressed framework lint diagnostics caused by an existing matched
 * inline disable directive spanning more code between baseline and head snapshots.
 *
 * This helper is pure, deterministic, and internal: it never runs ESLint, executes
 * customer configuration, guesses suppression causes without evidence, or copies
 * justification or comment text into outputs.
 */
export function compareFrameworkInlineDisableReach(
  input: FrameworkInlineDisableReachInput,
): FrameworkInlineDisableReachResult {
  if (!input || !input.baseline || !input.head) throw new NormalizationError('invalid_input');
  const { baseline, head } = input;

  if (baseline.report === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'baseline_report_missing' });
  if (head.report === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'head_report_missing' });
  if (baseline.suppressions === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'baseline_suppressions_missing' });
  if (head.suppressions === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'head_suppressions_missing' });
  if (baseline.directives === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'baseline_directives_missing' });
  if (head.directives === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'head_directives_missing' });
  if (baseline.statements === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'baseline_statements_missing' });
  if (head.statements === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'head_statements_missing' });

  const baselineEvidence = projectFrameworkLintEvidence(
    baseline.report,
    baseline.provenance,
    baseline.changedFiles,
    {
      origin: baseline.origin,
      ruleIds: baseline.ruleIds,
      ...(baseline.repositoryRoot === undefined ? {} : { repositoryRoot: baseline.repositoryRoot }),
    },
  );
  const headEvidence = projectFrameworkLintEvidence(
    head.report,
    head.provenance,
    head.changedFiles,
    {
      origin: head.origin,
      ruleIds: head.ruleIds,
      ...(head.repositoryRoot === undefined ? {} : { repositoryRoot: head.repositoryRoot }),
    },
  );

  if (baselineEvidence.tool.version !== headEvidence.tool.version) {
    return Object.freeze({
      status: 'tool_version_mismatch',
      baselineToolVersion: baselineEvidence.tool.version,
      headToolVersion: headEvidence.tool.version,
    });
  }

  if (!sameRuleSet(baseline.ruleIds, head.ruleIds)) {
    return Object.freeze({
      status: 'rule_selection_changed',
      baselineRuleIds: Object.freeze([...baseline.ruleIds]),
      headRuleIds: Object.freeze([...head.ruleIds]),
    });
  }

  const toolVersion = headEvidence.tool.version;
  const ruleIds = Object.freeze([...head.ruleIds].sort(compareStrings));
  const selectedRuleIds = new Set(ruleIds);

  if (baselineEvidence.parseErrors.length > 0 || headEvidence.parseErrors.length > 0) {
    return Object.freeze({
      status: 'parse_errors',
      toolVersion,
      ruleIds,
      baselineParseErrors: baselineEvidence.parseErrors,
      headParseErrors: headEvidence.parseErrors,
    });
  }

  const baselineSuppressions = normalizeSuppressionObservations(
    baseline.suppressions,
    baseline.repositoryRoot,
    toolVersion,
    selectedRuleIds,
  );
  const headSuppressions = normalizeSuppressionObservations(
    head.suppressions,
    head.repositoryRoot,
    toolVersion,
    selectedRuleIds,
  );
  const baselineDirectives = normalizeDirectives(
    baseline.directives,
    baseline.repositoryRoot,
    toolVersion,
    selectedRuleIds,
  );
  const headDirectives = normalizeDirectives(
    head.directives,
    head.repositoryRoot,
    toolVersion,
    selectedRuleIds,
  );
  const baselineStatements = normalizeStatements(
    baseline.statements,
    baseline.repositoryRoot,
    toolVersion,
  );
  const headStatements = normalizeStatements(head.statements, head.repositoryRoot, toolVersion);

  const explainedByExpandedDirective: FrameworkInlineDisableReachExplanation[] = [];
  const unexplained: FrameworkInlineDisableReachUnexplainedSuppression[] = [];
  const ambiguous: FrameworkInlineDisableReachAmbiguousMatch[] = [];

  const recordAmbiguous = (
    path: string,
    ruleId: string,
    reason: InlineDisableReachAmbiguousReason,
    startLine: number | null,
    endLine: number | null,
    statementId: string | null,
    candidateDirectiveIds: readonly string[] = [],
  ) => {
    ambiguous.push(
      Object.freeze({
        path,
        toolVersion,
        ruleId,
        reason,
        startLine,
        endLine,
        statementId,
        candidateDirectiveIds: Object.freeze([...candidateDirectiveIds].sort(compareStrings)),
      }),
    );
  };

  // Match directives with identical identity, path, toolVersion, kind, and normalized rule scope.
  const matchedDirectives: Array<{
    readonly baseline: NormalizedDirective;
    readonly head: NormalizedDirective;
  }> = [];
  const allDirectiveKeys = new Set<string>([
    ...baselineDirectives.keys(),
    ...headDirectives.keys(),
  ]);
  for (const key of [...allDirectiveKeys].sort(compareStrings)) {
    const baseList = baselineDirectives.get(key) ?? [];
    const headList = headDirectives.get(key) ?? [];
    if (baseList.length > 1 || headList.length > 1) {
      const sample = baseList[0] ?? headList[0]!;
      recordAmbiguous(
        sample.path,
        sample.ruleScope.kind === 'rules' ? sample.ruleScope.ruleIds[0]! : 'eslint',
        'duplicate_directive_id',
        sample.coveredStartLine,
        sample.coveredEndLine,
        null,
        [sample.directiveId],
      );
      continue;
    }
    if (baseList.length !== 1 || headList.length !== 1) continue;
    const baseDir = baseList[0]!;
    const headDir = headList[0]!;
    if (baseDir.kind !== headDir.kind) {
      recordAmbiguous(
        headDir.path,
        headDir.ruleScope.kind === 'rules' ? headDir.ruleScope.ruleIds[0]! : 'eslint',
        'directive_kind_changed',
        headDir.coveredStartLine,
        headDir.coveredEndLine,
        null,
        [headDir.directiveId],
      );
      continue;
    }
    if (!sameRuleScope(baseDir.ruleScope, headDir.ruleScope)) {
      recordAmbiguous(
        headDir.path,
        headDir.ruleScope.kind === 'rules' ? headDir.ruleScope.ruleIds[0]! : 'eslint',
        'directive_scope_changed',
        headDir.coveredStartLine,
        headDir.coveredEndLine,
        null,
        [headDir.directiveId],
      );
      continue;
    }
    matchedDirectives.push({ baseline: baseDir, head: headDir });
  }

  // Match retained statements with identical statementId, path, and toolVersion.
  const matchedStatements: Array<{
    readonly baseline: NormalizedStatement;
    readonly head: NormalizedStatement;
  }> = [];
  const allStatementKeys = new Set<string>([
    ...baselineStatements.keys(),
    ...headStatements.keys(),
  ]);
  for (const key of [...allStatementKeys].sort(compareStrings)) {
    const baseList = baselineStatements.get(key) ?? [];
    const headList = headStatements.get(key) ?? [];
    if (baseList.length > 1 || headList.length > 1) {
      const sample = baseList[0] ?? headList[0]!;
      recordAmbiguous(
        sample.path,
        'eslint',
        'duplicate_statement_id',
        sample.startLine,
        sample.endLine,
        sample.statementId,
      );
      continue;
    }
    if (baseList.length !== 1 || headList.length !== 1) continue;
    matchedStatements.push({ baseline: baseList[0]!, head: headList[0]! });
  }

  // Record unlocated baseline active diagnostics as ambiguous.
  const locatedBaselineActive: NormalizedJsonResult[] = [];
  for (const diag of baselineEvidence.diagnostics) {
    if (typeof diag.ruleId !== 'string' || diag.startLine === null || diag.endLine === null) {
      recordAmbiguous(
        diag.path,
        typeof diag.ruleId === 'string' ? diag.ruleId : 'eslint',
        'missing_location',
        diag.startLine,
        diag.endLine,
        null,
      );
      continue;
    }
    locatedBaselineActive.push(diag);
  }

  const locatedHeadActive = headEvidence.diagnostics.filter(
    (diag): diag is NormalizedJsonResult & { ruleId: string; startLine: number; endLine: number } =>
      typeof diag.ruleId === 'string' && diag.startLine !== null && diag.endLine !== null,
  );

  // For each retained statement and selected rule, inspect newly suppressed diagnostics.
  for (const pair of matchedStatements) {
    const { baseline: baseStmt, head: headStmt } = pair;
    for (const ruleId of ruleIds) {
      const baseAct = locatedBaselineActive.filter(
        (d) =>
          d.path === baseStmt.path &&
          d.ruleId === ruleId &&
          isSpanInside(d.startLine!, d.endLine!, baseStmt.startLine, baseStmt.endLine),
      );
      if (baseAct.length === 0) continue;

      const headAct = locatedHeadActive.filter(
        (d) =>
          d.path === headStmt.path &&
          d.ruleId === ruleId &&
          isSpanInside(d.startLine, d.endLine, headStmt.startLine, headStmt.endLine),
      );
      if (headAct.length > 0) continue;

      if (baseAct.length > 1) {
        recordAmbiguous(
          baseStmt.path,
          ruleId,
          'multiple_active_diagnostics',
          baseStmt.startLine,
          baseStmt.endLine,
          baseStmt.statementId,
        );
        continue;
      }

      const baseSup = baselineSuppressions.filter(
        (s) =>
          s.path === baseStmt.path &&
          s.ruleId === ruleId &&
          (s.statementId === null || s.statementId === baseStmt.statementId) &&
          isSpanInside(s.startLine, s.endLine, baseStmt.startLine, baseStmt.endLine),
      );
      const headSup = headSuppressions.filter(
        (s) =>
          s.path === headStmt.path &&
          s.ruleId === ruleId &&
          (s.statementId === null || s.statementId === headStmt.statementId) &&
          isSpanInside(s.startLine, s.endLine, headStmt.startLine, headStmt.endLine),
      );

      if (baseSup.length > 1 || headSup.length > 1) {
        recordAmbiguous(
          headStmt.path,
          ruleId,
          'duplicate_suppression_rows',
          headStmt.startLine,
          headStmt.endLine,
          headStmt.statementId,
        );
        continue;
      }

      if (baseSup.length !== 0 || headSup.length !== 1) continue;

      const active = baseAct[0]!;
      const suppression = headSup[0]!;

      const candidates = matchedDirectives.filter((dirPair) => {
        if (dirPair.head.path !== headStmt.path) return false;
        if (!scopeCoversRule(dirPair.head.ruleScope, ruleId)) return false;
        const wasCovered = isSpanInside(
          baseStmt.startLine,
          baseStmt.endLine,
          dirPair.baseline.coveredStartLine,
          dirPair.baseline.coveredEndLine,
        );
        const nowCovered = isSpanInside(
          headStmt.startLine,
          headStmt.endLine,
          dirPair.head.coveredStartLine,
          dirPair.head.coveredEndLine,
        );
        return !wasCovered && nowCovered;
      });

      if (candidates.length === 0) {
        unexplained.push(
          Object.freeze({
            path: headStmt.path,
            toolVersion,
            ruleId,
            reason: 'no_matching_expanded_directive',
            baselineDiagnostic: Object.freeze({
              startLine: active.startLine!,
              endLine: active.endLine!,
            }),
            headSuppression: Object.freeze({
              startLine: suppression.startLine,
              endLine: suppression.endLine,
            }),
            statementId: headStmt.statementId,
          }),
        );
        continue;
      }

      if (candidates.length > 1) {
        recordAmbiguous(
          headStmt.path,
          ruleId,
          'overlapping_directive_scopes',
          suppression.startLine,
          suppression.endLine,
          headStmt.statementId,
          candidates.map((c) => c.head.directiveId),
        );
        continue;
      }

      const matched = candidates[0]!;
      explainedByExpandedDirective.push(
        Object.freeze({
          path: headStmt.path,
          toolVersion,
          ruleId,
          severity: active.severity,
          change: active.change,
          suppressionKind: suppression.kind,
          statementId: headStmt.statementId,
          expansionReason: classifyExpansion(baseStmt, matched.baseline),
          baselineDiagnostic: Object.freeze({
            startLine: active.startLine!,
            endLine: active.endLine!,
          }),
          headSuppression: Object.freeze({
            startLine: suppression.startLine,
            endLine: suppression.endLine,
          }),
          baselineStatement: Object.freeze({
            startLine: baseStmt.startLine,
            endLine: baseStmt.endLine,
          }),
          headStatement: Object.freeze({
            startLine: headStmt.startLine,
            endLine: headStmt.endLine,
          }),
          baselineDirective: directiveLocationView(matched.baseline),
          headDirective: directiveLocationView(matched.head),
        }),
      );
    }
  }

  return Object.freeze({
    status: 'compared',
    toolVersion,
    ruleIds,
    source: combineSource(baselineEvidence.source, headEvidence.source),
    evidenceLevel: combineEvidenceLevel(baselineEvidence.evidenceLevel, headEvidence.evidenceLevel),
    explainedByExpandedDirective: Object.freeze(sortExplanations(explainedByExpandedDirective)),
    unexplained: Object.freeze(sortUnexplained(unexplained)),
    ambiguous: Object.freeze(sortAmbiguous(ambiguous)),
  });
}
