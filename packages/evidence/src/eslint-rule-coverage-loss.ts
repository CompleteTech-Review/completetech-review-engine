import type { AnnotationScope } from './check-annotation-ingestion.js';
import { NormalizationError } from './sarif.js';

export const ESLINT_RULE_COVERAGE_LOSS_VERSION = '1.0.0';

const MAX_FILES = 100;
const MAX_REQUIRED_RULES = 100;
const MAX_INVENTORY_ENTRIES = 200;
const MAX_RULE_ENTRIES_PER_FILE = 200;
const MAX_PATH_LENGTH = 512;
const MAX_RULE_ID_LENGTH = 128;
const MAX_VERSION_LENGTH = 128;

const SEVERITIES = new Set<EslintRuleSeverity>(['off', 'warn', 'error']);
const RUN_STATES = new Set<EslintFileRunState>(['checked', 'ignored', 'incomplete', 'absent']);

export type EslintRuleSeverity = 'off' | 'warn' | 'error';

export type EslintFileRunState = 'checked' | 'ignored' | 'incomplete' | 'absent';

export type EslintEffectiveRuleState =
  'error' | 'warn' | 'off' | 'ignored' | 'incomplete' | 'absent' | 'ambiguous';

export type EslintRuleCoverageStatus =
  | 'coverage_lost'
  | 'warning_level_retained'
  | 'enabled'
  | 'coverage_restored'
  | 'remained_off'
  | 'file_ignored'
  | 'incomplete_inventory'
  | 'run_absent'
  | 'ambiguous_identity';

export interface EslintRuleSetting {
  readonly ruleId: string;
  readonly severity: EslintRuleSeverity;
}

export interface EslintFileRuleInventory {
  /** Canonical repository-relative POSIX path in that snapshot. */
  readonly path: string;
  readonly runState: EslintFileRunState;
  /** Effective rule severities supplied by the platform-owned inventory. */
  readonly rules: readonly EslintRuleSetting[];
  /** Optional diagnostic count emitted by the ESLint run for this file. */
  readonly diagnosticCount?: number;
}

export interface EslintRuleInventorySnapshot {
  readonly owner: 'platform';
  readonly scope: AnnotationScope;
  readonly toolVersion: string;
  readonly files: readonly EslintFileRuleInventory[];
}

export interface EslintFileCorrespondence {
  /** Stable logical identity linking a changed file across snapshots (including moves). */
  readonly fileId: string;
  readonly beforePath: string;
  readonly afterPath: string;
}

export interface EslintRuleCoverageTransition {
  readonly fileId: string;
  readonly beforePath: string;
  readonly afterPath: string;
  readonly ruleId: string;
  readonly beforeState: EslintEffectiveRuleState;
  readonly afterState: EslintEffectiveRuleState;
  readonly status: EslintRuleCoverageStatus;
  readonly coverageLost: boolean;
  readonly wasPreviouslyChecked: boolean;
  readonly downgradedToWarn: boolean;
  readonly afterDiagnosticCount: number | null;
}

export interface EslintRuleCoverageIssue {
  readonly code: 'ambiguous_file' | 'ambiguous_rule' | 'missing_rule' | 'unexpected_file';
  readonly side: 'before' | 'after';
  readonly fileId: string | null;
  readonly path: string;
  readonly ruleId: string | null;
}

export interface EslintRuleCoverageSummary {
  readonly filesCompared: number;
  readonly requiredRuleCount: number;
  readonly coverageLostCount: number;
  readonly warningLevelRetainedCount: number;
  readonly enabledCount: number;
  readonly coverageRestoredCount: number;
  readonly remainedOffCount: number;
  readonly fileIgnoredCount: number;
  readonly incompleteInventoryCount: number;
  readonly runAbsentCount: number;
  readonly ambiguousIdentityCount: number;
}

export interface EslintRuleCoverageLossResult {
  readonly validatorVersion: typeof ESLINT_RULE_COVERAGE_LOSS_VERSION;
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tier: 0;
  readonly tool: { readonly name: 'eslint'; readonly version: string };
  readonly beforeToolVersion: string;
  readonly afterToolVersion: string;
  readonly complete: boolean;
  readonly summary: EslintRuleCoverageSummary;
  readonly transitions: readonly EslintRuleCoverageTransition[];
  readonly issues: readonly EslintRuleCoverageIssue[];
}

const validScope = (scope: unknown): scope is AnnotationScope => {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return false;
  const candidate = scope as AnnotationScope;
  return (
    Number.isSafeInteger(candidate.installationId) &&
    candidate.installationId > 0 &&
    Number.isSafeInteger(candidate.repositoryId) &&
    candidate.repositoryId > 0 &&
    typeof candidate.headSha === 'string' &&
    /^[a-f0-9]{40}$/.test(candidate.headSha)
  );
};

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const validRuleId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_RULE_ID_LENGTH &&
  /^(@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(value);

const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_PATH_LENGTH &&
  /^[A-Za-z0-9_@.-]+(\/[A-Za-z0-9_@.-]+)*$/.test(value) &&
  value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');

const validVersion = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_VERSION_LENGTH;

interface IndexedFileEntry {
  readonly entry: EslintFileRuleInventory | null;
  readonly ambiguous: boolean;
  readonly rules: ReadonlyMap<string, EslintRuleSeverity | 'ambiguous'>;
}

function indexSnapshot(
  snapshot: unknown,
  side: 'before' | 'after',
  expectedPaths: ReadonlyMap<string, string>,
): {
  readonly validated: EslintRuleInventorySnapshot;
  readonly byPath: Map<string, IndexedFileEntry>;
  readonly issues: EslintRuleCoverageIssue[];
} {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new NormalizationError('invalid_input');
  }
  const candidate = snapshot as EslintRuleInventorySnapshot;
  if (candidate.owner !== 'platform') {
    throw new NormalizationError('invalid_provenance');
  }
  if (!validScope(candidate.scope) || !validVersion(candidate.toolVersion)) {
    throw new NormalizationError('invalid_input');
  }
  if (!Array.isArray(candidate.files)) {
    throw new NormalizationError('invalid_input');
  }
  if (candidate.files.length > MAX_INVENTORY_ENTRIES) {
    throw new NormalizationError('size_limit');
  }

  const grouped = new Map<string, EslintFileRuleInventory[]>();
  const issues: EslintRuleCoverageIssue[] = [];

  for (const file of candidate.files) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) {
      throw new NormalizationError('invalid_input');
    }
    if (!validPath(file.path) || !RUN_STATES.has(file.runState) || !Array.isArray(file.rules)) {
      throw new NormalizationError('invalid_input');
    }
    if (
      file.diagnosticCount !== undefined &&
      (!Number.isSafeInteger(file.diagnosticCount) || file.diagnosticCount < 0)
    ) {
      throw new NormalizationError('invalid_input');
    }
    if (file.rules.length > MAX_RULE_ENTRIES_PER_FILE) {
      throw new NormalizationError('size_limit');
    }
    for (const rule of file.rules) {
      if (
        !rule ||
        typeof rule !== 'object' ||
        Array.isArray(rule) ||
        !validRuleId(rule.ruleId) ||
        !SEVERITIES.has(rule.severity)
      ) {
        throw new NormalizationError('invalid_input');
      }
    }
    const list = grouped.get(file.path) ?? [];
    list.push(file);
    grouped.set(file.path, list);
  }

  const byPath = new Map<string, IndexedFileEntry>();
  for (const [path, entries] of grouped) {
    const fileId = expectedPaths.get(path) ?? null;
    if (fileId === null) {
      issues.push(
        Object.freeze({
          code: 'unexpected_file',
          side,
          fileId: null,
          path,
          ruleId: null,
        }),
      );
      continue;
    }
    if (entries.length > 1) {
      issues.push(
        Object.freeze({
          code: 'ambiguous_file',
          side,
          fileId,
          path,
          ruleId: null,
        }),
      );
      byPath.set(path, {
        entry: null,
        ambiguous: true,
        rules: new Map(),
      });
      continue;
    }

    const entry = entries[0]!;
    const rules = new Map<string, EslintRuleSeverity | 'ambiguous'>();
    for (const rule of entry.rules) {
      if (rules.has(rule.ruleId)) {
        rules.set(rule.ruleId, 'ambiguous');
      } else {
        rules.set(rule.ruleId, rule.severity);
      }
    }
    byPath.set(path, {
      entry,
      ambiguous: false,
      rules,
    });
  }

  return { validated: candidate, byPath, issues };
}

function resolveEffectiveState(
  indexed: IndexedFileEntry | undefined,
  ruleId: string,
  side: 'before' | 'after',
  fileId: string,
  path: string,
  issues: EslintRuleCoverageIssue[],
): EslintEffectiveRuleState {
  if (!indexed) return 'absent';
  if (indexed.ambiguous || !indexed.entry) return 'ambiguous';
  const { runState } = indexed.entry;
  if (runState === 'absent') return 'absent';
  if (runState === 'ignored') return 'ignored';

  const ruleState = indexed.rules.get(ruleId);
  if (ruleState === 'ambiguous') {
    issues.push(
      Object.freeze({
        code: 'ambiguous_rule',
        side,
        fileId,
        path,
        ruleId,
      }),
    );
    return 'ambiguous';
  }
  if (ruleState === undefined) {
    issues.push(
      Object.freeze({
        code: 'missing_rule',
        side,
        fileId,
        path,
        ruleId,
      }),
    );
    return 'incomplete';
  }
  if (runState === 'incomplete') {
    return 'incomplete';
  }
  return ruleState;
}

function classifyTransition(
  beforeState: EslintEffectiveRuleState,
  afterState: EslintEffectiveRuleState,
): EslintRuleCoverageStatus {
  if (beforeState === 'ambiguous' || afterState === 'ambiguous') return 'ambiguous_identity';
  if (afterState === 'ignored') return 'file_ignored';
  if (afterState === 'absent') return 'run_absent';
  if (afterState === 'incomplete') return 'incomplete_inventory';

  const wasEnabled = beforeState === 'error' || beforeState === 'warn';
  if (afterState === 'off') return wasEnabled ? 'coverage_lost' : 'remained_off';
  if (afterState === 'warn') return wasEnabled ? 'warning_level_retained' : 'coverage_restored';
  return wasEnabled ? 'enabled' : 'coverage_restored';
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareIssues(a: EslintRuleCoverageIssue, b: EslintRuleCoverageIssue): number {
  return (
    compareText(a.side, b.side) ||
    compareText(a.code, b.code) ||
    compareText(a.path, b.path) ||
    compareText(a.fileId ?? '', b.fileId ?? '') ||
    compareText(a.ruleId ?? '', b.ruleId ?? '')
  );
}

/**
 * Compares paired platform-owned effective ESLint rule inventories for changed files
 * using explicit file correspondence and a trusted set of required rule IDs.
 *
 * This helper is internal and deterministic. It does not load ESLint configuration,
 * interpret inline directives, run ESLint, or contact external services.
 */
export function detectEslintRuleCoverageLoss(input: {
  readonly before: EslintRuleInventorySnapshot;
  readonly after: EslintRuleInventorySnapshot;
  readonly correspondences: readonly EslintFileCorrespondence[];
  readonly requiredRuleIds: readonly string[];
}): EslintRuleCoverageLossResult {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.correspondences) ||
    !Array.isArray(input.requiredRuleIds)
  ) {
    throw new NormalizationError('invalid_input');
  }
  if (
    input.correspondences.length > MAX_FILES ||
    input.requiredRuleIds.length > MAX_REQUIRED_RULES
  ) {
    throw new NormalizationError('size_limit');
  }

  const seenFileIds = new Set<string>();
  const beforePathToFileId = new Map<string, string>();
  const afterPathToFileId = new Map<string, string>();
  const correspondences: EslintFileCorrespondence[] = [];

  for (const item of input.correspondences) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !validId(item.fileId) ||
      !validPath(item.beforePath) ||
      !validPath(item.afterPath)
    ) {
      throw new NormalizationError('invalid_input');
    }
    if (
      seenFileIds.has(item.fileId) ||
      beforePathToFileId.has(item.beforePath) ||
      afterPathToFileId.has(item.afterPath)
    ) {
      throw new NormalizationError('invalid_input');
    }
    seenFileIds.add(item.fileId);
    beforePathToFileId.set(item.beforePath, item.fileId);
    afterPathToFileId.set(item.afterPath, item.fileId);
    correspondences.push(item);
  }

  const requiredSet = new Set<string>();
  for (const ruleId of input.requiredRuleIds) {
    if (!validRuleId(ruleId) || requiredSet.has(ruleId)) {
      throw new NormalizationError('invalid_input');
    }
    requiredSet.add(ruleId);
  }

  const before = indexSnapshot(input.before, 'before', beforePathToFileId);
  const after = indexSnapshot(input.after, 'after', afterPathToFileId);

  if (
    before.validated.scope.installationId !== after.validated.scope.installationId ||
    before.validated.scope.repositoryId !== after.validated.scope.repositoryId
  ) {
    throw new NormalizationError('invalid_provenance');
  }

  const sortedCorrespondences = [...correspondences].sort((a, b) =>
    compareText(a.fileId, b.fileId),
  );
  const sortedRuleIds = [...requiredSet].sort(compareText);
  const issues: EslintRuleCoverageIssue[] = [...before.issues, ...after.issues];
  const transitions: EslintRuleCoverageTransition[] = [];

  const counts = {
    coverage_lost: 0,
    warning_level_retained: 0,
    enabled: 0,
    coverage_restored: 0,
    remained_off: 0,
    file_ignored: 0,
    incomplete_inventory: 0,
    run_absent: 0,
    ambiguous_identity: 0,
  };

  for (const file of sortedCorrespondences) {
    const beforeEntry = before.byPath.get(file.beforePath);
    const afterEntry = after.byPath.get(file.afterPath);
    const afterDiagnosticCount =
      afterEntry &&
      !afterEntry.ambiguous &&
      afterEntry.entry?.runState === 'checked' &&
      typeof afterEntry.entry.diagnosticCount === 'number'
        ? afterEntry.entry.diagnosticCount
        : null;

    for (const ruleId of sortedRuleIds) {
      const beforeState = resolveEffectiveState(
        beforeEntry,
        ruleId,
        'before',
        file.fileId,
        file.beforePath,
        issues,
      );
      const afterState = resolveEffectiveState(
        afterEntry,
        ruleId,
        'after',
        file.fileId,
        file.afterPath,
        issues,
      );
      const status = classifyTransition(beforeState, afterState);
      counts[status] += 1;

      const wasPreviouslyChecked = beforeState === 'error' || beforeState === 'warn';
      transitions.push(
        Object.freeze({
          fileId: file.fileId,
          beforePath: file.beforePath,
          afterPath: file.afterPath,
          ruleId,
          beforeState,
          afterState,
          status,
          coverageLost: status === 'coverage_lost',
          wasPreviouslyChecked,
          downgradedToWarn: beforeState === 'error' && afterState === 'warn',
          afterDiagnosticCount,
        }),
      );
    }
  }

  issues.sort(compareIssues);

  const complete =
    counts.file_ignored === 0 &&
    counts.incomplete_inventory === 0 &&
    counts.run_absent === 0 &&
    counts.ambiguous_identity === 0 &&
    issues.length === 0;

  return Object.freeze({
    validatorVersion: ESLINT_RULE_COVERAGE_LOSS_VERSION,
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tier: 0,
    tool: Object.freeze({ name: 'eslint', version: after.validated.toolVersion }),
    beforeToolVersion: before.validated.toolVersion,
    afterToolVersion: after.validated.toolVersion,
    complete,
    summary: Object.freeze({
      filesCompared: sortedCorrespondences.length,
      requiredRuleCount: sortedRuleIds.length,
      coverageLostCount: counts.coverage_lost,
      warningLevelRetainedCount: counts.warning_level_retained,
      enabledCount: counts.enabled,
      coverageRestoredCount: counts.coverage_restored,
      remainedOffCount: counts.remained_off,
      fileIgnoredCount: counts.file_ignored,
      incompleteInventoryCount: counts.incomplete_inventory,
      runAbsentCount: counts.run_absent,
      ambiguousIdentityCount: counts.ambiguous_identity,
    }),
    transitions: Object.freeze(transitions),
    issues: Object.freeze(issues),
  });
}
