import { checkedRepositoryRoot, repositoryRelativePath } from './changed-lines.js';
import {
  selectFrameworkLintRules,
  type FrameworkRuleSelectionInput,
} from './framework-rule-selection.js';
import { unsafeCharacters } from './sarif.js';

export const FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS = Object.freeze({
  maxDepth: 16,
  maxNodes: 1024,
  maxStringLength: 4096,
  maxArrayLength: 256,
  maxObjectKeys: 256,
  maxBlocks: 512,
  maxRulesPerBlock: 512,
  maxFiles: 2000,
  maxMatchedBlocksPerFile: 512,
  maxIdentifierLength: 512,
});

export type OverridePrecedenceSeverity = 'off' | 'warn' | 'error';

export type OverridePrecedenceSeverityInput = OverridePrecedenceSeverity | 0 | 1 | 2;

export interface FrameworkLintRuleSetting {
  readonly ruleId: string;
  readonly severity: OverridePrecedenceSeverityInput;
  /** Complete explicit options payload when declared. Omitted differs from explicit null. */
  readonly options?: unknown;
}

export interface FrameworkLintConfigBlock {
  readonly blockId: string;
  /** Complete explicit rule settings declared by this configuration block. */
  readonly rules: readonly FrameworkLintRuleSetting[];
}

export interface FrameworkLintFileBlockMatches {
  readonly file: string;
  /** Normalized ordered block IDs matching this file (last applicable declaration wins). */
  readonly matchedBlockIds: readonly string[];
  /** When true, the file is excluded from precedence comparison. */
  readonly excluded?: boolean;
}

export interface FrameworkLintOverrideSnapshot {
  readonly ruleSelection: FrameworkRuleSelectionInput;
  readonly blocks: readonly FrameworkLintConfigBlock[];
  /** Per-file ordered block IDs supplied by a trusted source. Undefined signals missing data. */
  readonly fileMatches?: readonly FrameworkLintFileBlockMatches[] | undefined;
  readonly repositoryRoot?: string;
}

export interface FrameworkLintOverridePrecedenceInput {
  readonly before: FrameworkLintOverrideSnapshot;
  readonly after: FrameworkLintOverrideSnapshot;
}

export interface FrameworkLintOverrideConfigurationSummary {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
}

export type FrameworkLintOverrideChangeKind =
  'severity_changed' | 'options_changed' | 'severity_and_options_changed';

export interface FrameworkLintOverridePrecedenceChange {
  readonly file: string;
  readonly ruleId: string;
  readonly beforeWinningBlockId: string;
  readonly afterWinningBlockId: string;
  readonly beforeSeverity: OverridePrecedenceSeverity;
  readonly afterSeverity: OverridePrecedenceSeverity;
  readonly change: FrameworkLintOverrideChangeKind;
}

export type UnsupportedOverrideSettingReason =
  | 'depth_limit'
  | 'node_limit'
  | 'size_limit'
  | 'unsupported_type'
  | 'non_finite_number'
  | 'sparse_array'
  | 'circular_reference'
  | 'non_plain_object';

export interface FrameworkLintOverrideExclusion {
  readonly blockId: string;
  readonly ruleId: string;
  readonly reason: 'unsupported_value';
  readonly side: 'before' | 'after';
  readonly detail: UnsupportedOverrideSettingReason;
}

export interface FrameworkLintExcludedFile {
  readonly file: string;
  readonly reason: 'excluded';
}

export type FrameworkLintOverrideUnavailableReason =
  | 'repository_identity_unknown'
  | 'repository_config_invalid'
  | 'platform_config_unavailable'
  | 'configuration_missing'
  | 'configuration_ambiguous'
  | 'execution_mismatch'
  | 'match_data_missing';

export type FrameworkLintNotReorderOnlyReason =
  'block_membership_changed' | 'block_declaration_changed' | 'matched_block_membership_changed';

export type FrameworkLintOverridePrecedenceResult =
  | {
      readonly status: 'unavailable';
      readonly side: 'before' | 'after';
      readonly reason: FrameworkLintOverrideUnavailableReason;
    }
  | {
      readonly status: 'not_reorder_only';
      readonly source: 'static_tool';
      readonly evidenceLevel: 'static_tool';
      readonly before: FrameworkLintOverrideConfigurationSummary;
      readonly after: FrameworkLintOverrideConfigurationSummary;
      readonly reason: FrameworkLintNotReorderOnlyReason;
    }
  | {
      readonly status: 'incomplete';
      readonly source: 'static_tool';
      readonly evidenceLevel: 'static_tool';
      readonly before: FrameworkLintOverrideConfigurationSummary;
      readonly after: FrameworkLintOverrideConfigurationSummary;
      readonly changes: readonly FrameworkLintOverridePrecedenceChange[];
      readonly excluded: readonly FrameworkLintOverrideExclusion[];
      readonly excludedFiles: readonly FrameworkLintExcludedFile[];
      readonly unchangedCount: number;
      readonly equivalentWinnerChangeCount: number;
      readonly skippedRuleCount: number;
    }
  | {
      readonly status: 'compared';
      readonly source: 'static_tool';
      readonly evidenceLevel: 'static_tool';
      readonly before: FrameworkLintOverrideConfigurationSummary;
      readonly after: FrameworkLintOverrideConfigurationSummary;
      readonly changes: readonly FrameworkLintOverridePrecedenceChange[];
      readonly excluded: readonly FrameworkLintOverrideExclusion[];
      readonly excludedFiles: readonly FrameworkLintExcludedFile[];
      readonly unchangedCount: number;
      readonly equivalentWinnerChangeCount: number;
      readonly skippedRuleCount: number;
    };

const MISSING_OPTION = Symbol('missing_option');

type CanonicalJson =
  | typeof MISSING_OPTION
  | null
  | boolean
  | number
  | string
  | readonly CanonicalJson[]
  | { readonly [key: string]: CanonicalJson };

interface NormalizedRuleDeclaration {
  readonly ruleId: string;
  readonly severity: OverridePrecedenceSeverity;
  readonly hasOptions: boolean;
  readonly rawOptions: unknown;
}

interface NormalizedFileMatch {
  readonly file: string;
  readonly matchedBlockIds: readonly string[];
  readonly excluded: boolean;
}

type ValidationResult =
  | { readonly ok: true; readonly value: CanonicalJson }
  | { readonly ok: false; readonly detail: UnsupportedOverrideSettingReason };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateIdentifier(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value !== value.trim() ||
    value.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxIdentifierLength ||
    unsafeCharacters(value)
  ) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function normalizeSeverity(value: unknown): OverridePrecedenceSeverity {
  if (value === 'off' || value === 0) return 'off';
  if (value === 'warn' || value === 1) return 'warn';
  if (value === 'error' || value === 2) return 'error';
  throw new Error('Invalid rule severity');
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function validateAndCanonicalize(value: unknown, allowMissing: boolean): ValidationResult {
  if (allowMissing && value === MISSING_OPTION) {
    return { ok: true, value: MISSING_OPTION };
  }
  const seen = new WeakSet<object>();
  let nodes = 0;

  const visit = (current: unknown, depth: number): ValidationResult => {
    nodes += 1;
    if (nodes > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxNodes) {
      return { ok: false, detail: 'node_limit' };
    }
    if (current === null || typeof current === 'boolean') {
      return { ok: true, value: current };
    }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) {
        return { ok: false, detail: 'non_finite_number' };
      }
      return { ok: true, value: current === 0 ? 0 : current };
    }
    if (typeof current === 'string') {
      if (current.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxStringLength) {
        return { ok: false, detail: 'size_limit' };
      }
      return { ok: true, value: current };
    }
    if (typeof current !== 'object') {
      return { ok: false, detail: 'unsupported_type' };
    }
    if (seen.has(current)) {
      return { ok: false, detail: 'circular_reference' };
    }
    if (depth >= FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxDepth) {
      return { ok: false, detail: 'depth_limit' };
    }

    seen.add(current);
    try {
      if (Array.isArray(current)) {
        if (current.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxArrayLength) {
          return { ok: false, detail: 'size_limit' };
        }
        const result: CanonicalJson[] = [];
        for (let i = 0; i < current.length; i++) {
          if (!Object.hasOwn(current, i)) {
            return { ok: false, detail: 'sparse_array' };
          }
          const item = visit(current[i], depth + 1);
          if (!item.ok) return item;
          result.push(item.value);
        }
        return { ok: true, value: result };
      }

      if (!isPlainObject(current)) {
        return { ok: false, detail: 'non_plain_object' };
      }

      const keys = Object.keys(current).sort(compareText);
      if (keys.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxObjectKeys) {
        return { ok: false, detail: 'size_limit' };
      }
      const normalized: Record<string, CanonicalJson> = Object.create(null) as Record<
        string,
        CanonicalJson
      >;
      for (const key of keys) {
        if (key.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxStringLength) {
          return { ok: false, detail: 'size_limit' };
        }
        const child = visit(current[key], depth + 1);
        if (!child.ok) return child;
        normalized[key] = child.value;
      }
      return { ok: true, value: normalized };
    } finally {
      seen.delete(current);
    }
  };

  return visit(value, 0);
}

function canonicalEqual(a: CanonicalJson, b: CanonicalJson): boolean {
  if (a === MISSING_OPTION || b === MISSING_OPTION) {
    return a === b;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return a === b;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!canonicalEqual(a[i]!, b[i]!)) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const aRecord = a as { readonly [key: string]: CanonicalJson };
  const bRecord = b as { readonly [key: string]: CanonicalJson };
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i]!;
    if (key !== bKeys[i]) return false;
    if (!canonicalEqual(aRecord[key]!, bRecord[key]!)) return false;
  }
  return true;
}

function buildBlockMap(
  blocks: readonly FrameworkLintConfigBlock[],
  allowedRuleIds: ReadonlySet<string>,
): {
  readonly blocks: Map<string, Map<string, NormalizedRuleDeclaration>>;
  readonly skippedRuleCount: number;
} {
  if (!Array.isArray(blocks)) throw new Error('Invalid configuration blocks');
  if (blocks.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxBlocks) {
    throw new Error('Configuration block count exceeds limit');
  }
  const map = new Map<string, Map<string, NormalizedRuleDeclaration>>();
  let skippedRuleCount = 0;

  for (let i = 0; i < blocks.length; i++) {
    if (!Object.hasOwn(blocks, i)) throw new Error('Sparse configuration blocks array');
    const block = blocks[i];
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      throw new Error('Invalid configuration block');
    }
    const blockId = validateIdentifier(block.blockId, 'block ID');
    if (map.has(blockId)) throw new Error(`Duplicate configuration block ID: ${blockId}`);
    if (!Array.isArray(block.rules)) throw new Error(`Invalid rules array in block ${blockId}`);
    if (block.rules.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxRulesPerBlock) {
      throw new Error(`Rule count exceeds limit in block ${blockId}`);
    }

    const rules = new Map<string, NormalizedRuleDeclaration>();
    const seenRuleIds = new Set<string>();
    for (let j = 0; j < block.rules.length; j++) {
      if (!Object.hasOwn(block.rules, j)) {
        throw new Error(`Sparse rules array in block ${blockId}`);
      }
      const rule = block.rules[j];
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
        throw new Error(`Invalid rule setting in block ${blockId}`);
      }
      const ruleId = validateIdentifier(rule.ruleId, 'rule ID');
      const severity = normalizeSeverity(rule.severity);
      if (seenRuleIds.has(ruleId)) {
        throw new Error(`Duplicate rule setting for ${ruleId} in block ${blockId}`);
      }
      seenRuleIds.add(ruleId);
      if (!allowedRuleIds.has(ruleId)) {
        skippedRuleCount += 1;
        continue;
      }
      const hasOptions = Object.hasOwn(rule, 'options') && rule.options !== undefined;
      rules.set(ruleId, {
        ruleId,
        severity,
        hasOptions,
        rawOptions: hasOptions ? rule.options : MISSING_OPTION,
      });
    }
    map.set(blockId, rules);
  }
  return { blocks: map, skippedRuleCount };
}

function buildFileMatchMap(
  fileMatches: readonly FrameworkLintFileBlockMatches[],
  knownBlockIds: ReadonlySet<string>,
  repositoryRoot: string | undefined,
): Map<string, NormalizedFileMatch> {
  if (!Array.isArray(fileMatches)) throw new Error('Invalid file matches');
  if (fileMatches.length > FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxFiles) {
    throw new Error('File match count exceeds limit');
  }
  const root = checkedRepositoryRoot(repositoryRoot, 'invalid_input');
  const map = new Map<string, NormalizedFileMatch>();

  for (let i = 0; i < fileMatches.length; i++) {
    if (!Object.hasOwn(fileMatches, i)) throw new Error('Sparse file matches array');
    const entry = fileMatches[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Invalid file match entry');
    }
    const file = repositoryRelativePath(
      typeof entry.file === 'string' ? entry.file : '',
      'invalid_input',
      root,
    );
    if (map.has(file)) throw new Error(`Duplicate file match entry: ${file}`);
    if (!Array.isArray(entry.matchedBlockIds)) {
      throw new Error(`Invalid matchedBlockIds for file ${file}`);
    }
    if (
      entry.matchedBlockIds.length >
      FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxMatchedBlocksPerFile
    ) {
      throw new Error(`Matched block count exceeds limit for file ${file}`);
    }
    const seenBlocks = new Set<string>();
    const matchedBlockIds: string[] = [];
    for (let j = 0; j < entry.matchedBlockIds.length; j++) {
      if (!Object.hasOwn(entry.matchedBlockIds, j)) {
        throw new Error(`Sparse matchedBlockIds array for file ${file}`);
      }
      const blockId = validateIdentifier(entry.matchedBlockIds[j], 'matched block ID');
      if (!knownBlockIds.has(blockId)) {
        throw new Error(`Unknown matched block ID: ${blockId}`);
      }
      if (seenBlocks.has(blockId)) {
        throw new Error(`Duplicate matched block ID ${blockId} for file ${file}`);
      }
      seenBlocks.add(blockId);
      matchedBlockIds.push(blockId);
    }
    if (entry.excluded !== undefined && typeof entry.excluded !== 'boolean') {
      throw new Error(`Invalid excluded flag for file ${file}`);
    }
    map.set(file, {
      file,
      matchedBlockIds: Object.freeze(matchedBlockIds),
      excluded: entry.excluded === true,
    });
  }
  return map;
}

function sameKeySet(a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a.keys()) {
    if (!b.has(key)) return false;
  }
  return true;
}

function sameBlockIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const id of b) {
    if (!setA.has(id)) return false;
  }
  return true;
}

function resolveWinners(
  matchedBlockIds: readonly string[],
  blocks: ReadonlyMap<string, ReadonlyMap<string, NormalizedRuleDeclaration>>,
): Map<string, { readonly blockId: string; readonly declaration: NormalizedRuleDeclaration }> {
  const winners = new Map<
    string,
    { readonly blockId: string; readonly declaration: NormalizedRuleDeclaration }
  >();
  // Last applicable declaration wins for the supported override profile.
  for (const blockId of matchedBlockIds) {
    const declarations = blocks.get(blockId);
    if (!declarations) continue;
    for (const [ruleId, declaration] of declarations) {
      winners.set(ruleId, { blockId, declaration });
    }
  }
  return winners;
}

/**
 * Identify effective ESLint framework rule changes caused solely by reordering
 * matched configuration blocks between two trusted configuration snapshots.
 *
 * Never evaluates globs, loads configuration code, executes ESLint, registers
 * tools, or copies raw option values into the returned evidence.
 */
export function compareFrameworkLintOverridePrecedence(
  input: FrameworkLintOverridePrecedenceInput,
): FrameworkLintOverridePrecedenceResult {
  if (!input || typeof input !== 'object' || !input.before || !input.after) {
    throw new Error('Invalid override precedence input');
  }

  const beforeSelection = selectFrameworkLintRules(input.before.ruleSelection);
  if (beforeSelection.status === 'unavailable') {
    return Object.freeze({
      status: 'unavailable',
      side: 'before',
      reason: beforeSelection.reason,
    });
  }

  const afterSelection = selectFrameworkLintRules(input.after.ruleSelection);
  if (afterSelection.status === 'unavailable') {
    return Object.freeze({
      status: 'unavailable',
      side: 'after',
      reason: afterSelection.reason,
    });
  }

  if (input.before.fileMatches === undefined) {
    return Object.freeze({
      status: 'unavailable',
      side: 'before',
      reason: 'match_data_missing',
    });
  }

  if (input.after.fileMatches === undefined) {
    return Object.freeze({
      status: 'unavailable',
      side: 'after',
      reason: 'match_data_missing',
    });
  }

  const beforeSummary: FrameworkLintOverrideConfigurationSummary = Object.freeze({
    source: beforeSelection.source,
    configurationRef: beforeSelection.configurationRef,
  });
  const afterSummary: FrameworkLintOverrideConfigurationSummary = Object.freeze({
    source: afterSelection.source,
    configurationRef: afterSelection.configurationRef,
  });

  const beforeAllowed = new Set(beforeSelection.ruleIds);
  const afterAllowed = new Set(afterSelection.ruleIds);

  const beforeBlockData = buildBlockMap(input.before.blocks, beforeAllowed);
  const afterBlockData = buildBlockMap(input.after.blocks, afterAllowed);
  const skippedRuleCount = beforeBlockData.skippedRuleCount + afterBlockData.skippedRuleCount;

  const beforeBlocks = beforeBlockData.blocks;
  const afterBlocks = afterBlockData.blocks;

  const beforeFileMatches = buildFileMatchMap(
    input.before.fileMatches,
    new Set(beforeBlocks.keys()),
    input.before.repositoryRoot,
  );
  const afterFileMatches = buildFileMatchMap(
    input.after.fileMatches,
    new Set(afterBlocks.keys()),
    input.after.repositoryRoot,
  );

  // Verify complete block inventory membership matches.
  if (!sameKeySet(beforeBlocks, afterBlocks)) {
    return Object.freeze({
      status: 'not_reorder_only',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: beforeSummary,
      after: afterSummary,
      reason: 'block_membership_changed',
    });
  }

  // Canonicalize and verify complete rule declarations inside every block match.
  const canonicalOptions = new Map<string, Map<string, CanonicalJson>>();
  const excluded: FrameworkLintOverrideExclusion[] = [];

  for (const [blockId, beforeRules] of beforeBlocks) {
    const afterRules = afterBlocks.get(blockId)!;
    if (!sameKeySet(beforeRules, afterRules)) {
      return Object.freeze({
        status: 'not_reorder_only',
        source: 'static_tool',
        evidenceLevel: 'static_tool',
        before: beforeSummary,
        after: afterSummary,
        reason: 'block_declaration_changed',
      });
    }

    const blockCanonical = new Map<string, CanonicalJson>();
    for (const [ruleId, beforeDecl] of beforeRules) {
      const afterDecl = afterRules.get(ruleId)!;
      if (beforeDecl.severity !== afterDecl.severity) {
        return Object.freeze({
          status: 'not_reorder_only',
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          before: beforeSummary,
          after: afterSummary,
          reason: 'block_declaration_changed',
        });
      }

      const beforeCanonical = validateAndCanonicalize(
        beforeDecl.rawOptions,
        !beforeDecl.hasOptions,
      );
      if (!beforeCanonical.ok) {
        excluded.push(
          Object.freeze({
            blockId,
            ruleId,
            reason: 'unsupported_value',
            side: 'before',
            detail: beforeCanonical.detail,
          }),
        );
        continue;
      }

      const afterCanonical = validateAndCanonicalize(afterDecl.rawOptions, !afterDecl.hasOptions);
      if (!afterCanonical.ok) {
        excluded.push(
          Object.freeze({
            blockId,
            ruleId,
            reason: 'unsupported_value',
            side: 'after',
            detail: afterCanonical.detail,
          }),
        );
        continue;
      }

      if (!canonicalEqual(beforeCanonical.value, afterCanonical.value)) {
        return Object.freeze({
          status: 'not_reorder_only',
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          before: beforeSummary,
          after: afterSummary,
          reason: 'block_declaration_changed',
        });
      }

      blockCanonical.set(ruleId, beforeCanonical.value);
    }
    canonicalOptions.set(blockId, blockCanonical);
  }

  // Ensure every file present on one side has match data on the other side.
  for (const file of [...beforeFileMatches.keys()].sort(compareText)) {
    if (!afterFileMatches.has(file)) {
      return Object.freeze({
        status: 'unavailable',
        side: 'after',
        reason: 'match_data_missing',
      });
    }
  }
  for (const file of [...afterFileMatches.keys()].sort(compareText)) {
    if (!beforeFileMatches.has(file)) {
      return Object.freeze({
        status: 'unavailable',
        side: 'before',
        reason: 'match_data_missing',
      });
    }
  }

  const excludedRuleKeys = new Set(excluded.map((item) => `${item.blockId}\0${item.ruleId}`));
  const changes: FrameworkLintOverridePrecedenceChange[] = [];
  const excludedFiles: FrameworkLintExcludedFile[] = [];
  let unchangedCount = 0;
  let equivalentWinnerChangeCount = 0;

  for (const file of [...beforeFileMatches.keys()].sort(compareText)) {
    const beforeMatch = beforeFileMatches.get(file)!;
    const afterMatch = afterFileMatches.get(file)!;

    if (beforeMatch.excluded || afterMatch.excluded) {
      excludedFiles.push(Object.freeze({ file, reason: 'excluded' }));
      continue;
    }

    if (!sameBlockIdSet(beforeMatch.matchedBlockIds, afterMatch.matchedBlockIds)) {
      return Object.freeze({
        status: 'not_reorder_only',
        source: 'static_tool',
        evidenceLevel: 'static_tool',
        before: beforeSummary,
        after: afterSummary,
        reason: 'matched_block_membership_changed',
      });
    }

    const beforeWinners = resolveWinners(beforeMatch.matchedBlockIds, beforeBlocks);
    const afterWinners = resolveWinners(afterMatch.matchedBlockIds, afterBlocks);

    for (const ruleId of [...beforeWinners.keys()].sort(compareText)) {
      const beforeWinner = beforeWinners.get(ruleId)!;
      const afterWinner = afterWinners.get(ruleId)!;

      if (beforeWinner.blockId === afterWinner.blockId) {
        unchangedCount += 1;
        continue;
      }

      if (
        excludedRuleKeys.has(`${beforeWinner.blockId}\0${ruleId}`) ||
        excludedRuleKeys.has(`${afterWinner.blockId}\0${ruleId}`)
      ) {
        continue;
      }

      const beforeOpts = canonicalOptions.get(beforeWinner.blockId)!.get(ruleId)!;
      const afterOpts = canonicalOptions.get(afterWinner.blockId)!.get(ruleId)!;
      const severityEqual = beforeWinner.declaration.severity === afterWinner.declaration.severity;
      const optionsEqual = canonicalEqual(beforeOpts, afterOpts);

      if (severityEqual && optionsEqual) {
        equivalentWinnerChangeCount += 1;
        continue;
      }

      const change: FrameworkLintOverrideChangeKind =
        !severityEqual && !optionsEqual
          ? 'severity_and_options_changed'
          : !severityEqual
            ? 'severity_changed'
            : 'options_changed';

      changes.push(
        Object.freeze({
          file,
          ruleId,
          beforeWinningBlockId: beforeWinner.blockId,
          afterWinningBlockId: afterWinner.blockId,
          beforeSeverity: beforeWinner.declaration.severity,
          afterSeverity: afterWinner.declaration.severity,
          change,
        }),
      );
    }
  }

  return Object.freeze({
    status: excluded.length > 0 ? 'incomplete' : 'compared',
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    before: beforeSummary,
    after: afterSummary,
    changes: Object.freeze(changes),
    excluded: Object.freeze(
      [...excluded].sort(
        (a, b) => compareText(a.blockId, b.blockId) || compareText(a.ruleId, b.ruleId),
      ),
    ),
    excludedFiles: Object.freeze(excludedFiles),
    unchangedCount,
    equivalentWinnerChangeCount,
    skippedRuleCount,
  });
}
