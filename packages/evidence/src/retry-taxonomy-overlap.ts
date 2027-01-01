/** Offline detection of contradictory retryable/terminal classifications within one scoped operation. */
import {
  RETRY_POLICY_VALIDATOR_VERSION,
  validateRetryPolicies,
  type ErrorClassification,
  type RetrySource,
} from './retry-policy-validation.js';

export const RETRY_TAXONOMY_OVERLAP_VERSION = '1.0.0';

const LIMIT = 1_000;
const ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;

export type RetryTaxonomyTarget =
  | { readonly type: 'error'; readonly name: string }
  | { readonly type: 'group'; readonly name: string };

export interface RetryTaxonomyRule {
  readonly source?: RetrySource;
  readonly operation?: string;
  readonly target?: RetryTaxonomyTarget;
  readonly kind?: 'retryable' | 'terminal' | 'unknown';
}

export interface RetryErrorGroupMembership {
  readonly source?: RetrySource;
  readonly group: string;
  /** Caller-supplied finite list of concrete error identifiers; undefined means unknown membership. */
  readonly members?: readonly string[];
}

export interface RetryPrecedenceRule {
  readonly source?: RetrySource;
  readonly operation: string;
  readonly error: string;
  readonly winner: 'retryable' | 'terminal';
}

export interface RetryTaxonomyOverlapInput {
  readonly rules: readonly RetryTaxonomyRule[];
  readonly groups: readonly RetryErrorGroupMembership[];
  readonly precedence?: readonly RetryPrecedenceRule[];
}

export type RetryTaxonomyDiagnosticCode = 'conflicting-classification' | 'unknown';

export type RetryTaxonomyUnknownReason =
  | 'missing-source'
  | 'missing-operation'
  | 'missing-target'
  | 'missing-kind'
  | 'unknown-kind'
  | 'unknown-group-membership'
  | 'ambiguous-precedence';

export interface RetryTaxonomyDiagnostic {
  readonly code: RetryTaxonomyDiagnosticCode;
  readonly evidenceLevel: 'static_tool';
  readonly version: typeof RETRY_TAXONOMY_OVERLAP_VERSION;
  readonly validatorVersion: typeof RETRY_POLICY_VALIDATOR_VERSION;
  readonly sources: readonly RetrySource[];
  readonly operation?: string;
  readonly error?: string;
  readonly group?: string;
  readonly reason?: RetryTaxonomyUnknownReason;
}

export interface RetryTaxonomyOverlapResult {
  readonly version: typeof RETRY_TAXONOMY_OVERLAP_VERSION;
  readonly validatorVersion: typeof RETRY_POLICY_VALIDATOR_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly RetryTaxonomyDiagnostic[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > LIMIT) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

function sanitizeSource(value: unknown): RetrySource | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return invalid();
  const { repository, revision, path, line } = value;
  if (
    !isIdentifier(repository) ||
    !isIdentifier(revision) ||
    typeof path !== 'string' ||
    path.length > 512 ||
    !PATH_PATTERN.test(path) ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line <= 0
  ) {
    return invalid();
  }
  return { repository, revision, path, line };
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSources(a: RetrySource, b: RetrySource): number {
  return (
    compareStrings(a.repository, b.repository) ||
    compareStrings(a.revision, b.revision) ||
    compareStrings(a.path, b.path) ||
    a.line - b.line
  );
}

function sourceKey(source: RetrySource): string {
  return JSON.stringify([source.repository, source.revision, source.path, source.line]);
}

function dedupeAndSortSources(sources: readonly RetrySource[]): RetrySource[] {
  const unique = new Map<string, RetrySource>();
  for (const source of sources) {
    unique.set(sourceKey(source), source);
  }
  return [...unique.values()].sort(compareSources);
}

function identityKey(repository: string, revision: string): string {
  return JSON.stringify([repository, revision]);
}

function groupKey(repository: string, revision: string, group: string): string {
  return JSON.stringify([repository, revision, group]);
}

function scopedErrorKey(
  repository: string,
  revision: string,
  operation: string,
  error: string,
): string {
  return JSON.stringify([repository, revision, operation, error]);
}

function sourcesSortKey(sources: readonly RetrySource[]): string {
  return sources.map(sourceKey).join(',');
}

/**
 * Expands caller-supplied finite error groups per scoped `(repository, revision, operation)`
 * and delegates concrete conflict detection to `validateRetryPolicies`.
 */
export function analyzeRetryTaxonomyOverlap(
  input: RetryTaxonomyOverlapInput,
): RetryTaxonomyOverlapResult {
  if (!isRecord(input) || !isDenseArray(input.rules) || !isDenseArray(input.groups)) {
    return invalid();
  }
  const rawPrecedence = input.precedence === undefined ? [] : input.precedence;
  if (!isDenseArray(rawPrecedence)) return invalid();

  const diagnostics: RetryTaxonomyDiagnostic[] = [];
  const emitUnknown = (
    sources: readonly RetrySource[],
    reason: RetryTaxonomyUnknownReason,
    extra?: { operation?: string; error?: string; group?: string },
  ) => {
    diagnostics.push({
      code: 'unknown',
      evidenceLevel: 'static_tool',
      version: RETRY_TAXONOMY_OVERLAP_VERSION,
      validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
      sources: dedupeAndSortSources(sources),
      ...(extra?.operation !== undefined ? { operation: extra.operation } : {}),
      ...(extra?.error !== undefined ? { error: extra.error } : {}),
      ...(extra?.group !== undefined ? { group: extra.group } : {}),
      reason,
    });
  };

  // Validate and index caller-supplied finite group memberships by (repository, revision, group).
  const groupMembers = new Map<string, Set<string>>();
  const unknownGroups = new Set<string>();
  let totalGroupMembers = 0;
  for (const entry of input.groups) {
    if (!isRecord(entry) || !isIdentifier(entry.group)) return invalid();
    const source = sanitizeSource(entry.source);
    if (entry.members !== undefined) {
      if (!isDenseArray(entry.members)) return invalid();
      for (const member of entry.members) {
        if (!isIdentifier(member)) return invalid();
      }
      totalGroupMembers += entry.members.length;
      if (totalGroupMembers > LIMIT) return invalid();
    }
    if (!source) {
      emitUnknown([], 'missing-source', { group: entry.group });
      continue;
    }
    const key = groupKey(source.repository, source.revision, entry.group);
    if (entry.members === undefined) {
      unknownGroups.add(key);
      continue;
    }
    let set = groupMembers.get(key);
    if (!set) {
      set = new Set<string>();
      groupMembers.set(key, set);
    }
    for (const member of entry.members) {
      set.add(member as string);
    }
  }

  // Validate and index explicit precedence rules by (repository, revision, operation, error).
  const precedenceEntries = new Map<
    string,
    {
      winners: Set<'retryable' | 'terminal'>;
      sources: RetrySource[];
      operation: string;
      error: string;
    }
  >();
  for (const entry of rawPrecedence) {
    if (
      !isRecord(entry) ||
      !isIdentifier(entry.operation) ||
      !isIdentifier(entry.error) ||
      (entry.winner !== 'retryable' && entry.winner !== 'terminal')
    ) {
      return invalid();
    }
    const source = sanitizeSource(entry.source);
    if (!source) {
      emitUnknown([], 'missing-source', { operation: entry.operation, error: entry.error });
      continue;
    }
    const key = scopedErrorKey(source.repository, source.revision, entry.operation, entry.error);
    let record = precedenceEntries.get(key);
    if (!record) {
      record = {
        winners: new Set(),
        sources: [],
        operation: entry.operation,
        error: entry.error,
      };
      precedenceEntries.set(key, record);
    }
    record.winners.add(entry.winner);
    record.sources.push(source);
  }

  const resolvedWinners = new Map<string, 'retryable' | 'terminal'>();
  for (const [key, record] of precedenceEntries) {
    if (record.winners.size === 1) {
      const [winner] = record.winners;
      resolvedWinners.set(key, winner!);
    } else if (record.winners.size > 1) {
      emitUnknown(record.sources, 'ambiguous-precedence', {
        operation: record.operation,
        error: record.error,
      });
    }
  }

  // Validate rules and expand concrete error classifications per scoped (repository, revision, operation, error).
  const expanded = new Map<
    string,
    {
      repository: string;
      revision: string;
      operation: string;
      error: string;
      classifications: ErrorClassification[];
    }
  >();
  let totalExpanded = 0;

  for (const rule of input.rules) {
    if (!isRecord(rule)) return invalid();
    const source = sanitizeSource(rule.source);
    if (rule.operation !== undefined && !isIdentifier(rule.operation)) return invalid();
    if (
      rule.kind !== undefined &&
      rule.kind !== 'retryable' &&
      rule.kind !== 'terminal' &&
      rule.kind !== 'unknown'
    ) {
      return invalid();
    }

    let target: RetryTaxonomyTarget | undefined;
    if (rule.target !== undefined) {
      if (!isRecord(rule.target)) return invalid();
      if (
        (rule.target.type !== 'error' && rule.target.type !== 'group') ||
        !isIdentifier(rule.target.name)
      ) {
        return invalid();
      }
      target = { type: rule.target.type, name: rule.target.name };
    }

    const sources = source ? [source] : [];
    const context = {
      ...(rule.operation !== undefined ? { operation: rule.operation } : {}),
      ...(target?.type === 'error' ? { error: target.name } : {}),
      ...(target?.type === 'group' ? { group: target.name } : {}),
    };

    if (!source) {
      emitUnknown(sources, 'missing-source', context);
      continue;
    }
    if (rule.operation === undefined) {
      emitUnknown(sources, 'missing-operation', context);
      continue;
    }
    if (target === undefined) {
      emitUnknown(sources, 'missing-target', context);
      continue;
    }
    if (rule.kind === undefined) {
      emitUnknown(sources, 'missing-kind', context);
      continue;
    }
    if (rule.kind === 'unknown') {
      emitUnknown(sources, 'unknown-kind', context);
      continue;
    }

    let errors: string[];
    if (target.type === 'error') {
      errors = [target.name];
    } else {
      const gKey = groupKey(source.repository, source.revision, target.name);
      const members = groupMembers.get(gKey);
      if (unknownGroups.has(gKey) || members === undefined) {
        emitUnknown(sources, 'unknown-group-membership', {
          operation: rule.operation,
          group: target.name,
        });
        continue;
      }
      errors = [...members].sort(compareStrings);
    }

    for (const error of errors) {
      totalExpanded += 1;
      if (totalExpanded > LIMIT) return invalid();
      const key = scopedErrorKey(source.repository, source.revision, rule.operation, error);
      let bucket = expanded.get(key);
      if (!bucket) {
        bucket = {
          repository: source.repository,
          revision: source.revision,
          operation: rule.operation,
          error,
          classifications: [],
        };
        expanded.set(key, bucket);
      }
      bucket.classifications.push({ source, error, kind: rule.kind });
    }
  }

  // Pass each scoped (repository, revision, operation, error) through validateRetryPolicies.
  const sortedKeys = [...expanded.keys()].sort(compareStrings);
  for (const key of sortedKeys) {
    const bucket = expanded.get(key)!;
    const winner = resolvedWinners.get(key);
    const filtered = winner
      ? bucket.classifications.filter((entry) => entry.kind === winner)
      : bucket.classifications;

    const sortedClassifications = [...filtered].sort((a, b) => {
      const srcCmp = compareSources(a.source!, b.source!);
      if (srcCmp !== 0) return srcCmp;
      return compareStrings(a.kind, b.kind);
    });

    const validation = validateRetryPolicies({
      policies: [],
      classifications: sortedClassifications,
    });
    for (const diagnostic of validation.diagnostics) {
      if (diagnostic.code === 'conflicting-classification') {
        diagnostics.push({
          code: 'conflicting-classification',
          evidenceLevel: 'static_tool',
          version: RETRY_TAXONOMY_OVERLAP_VERSION,
          validatorVersion: validation.validatorVersion,
          operation: bucket.operation,
          error: bucket.error,
          sources: dedupeAndSortSources(diagnostic.sources),
        });
      }
    }
  }

  // Keep output strictly deterministic regardless of input order.
  diagnostics.sort((a, b) => {
    return (
      compareStrings(a.code, b.code) ||
      compareStrings(a.operation ?? '', b.operation ?? '') ||
      compareStrings(a.error ?? '', b.error ?? '') ||
      compareStrings(a.group ?? '', b.group ?? '') ||
      compareStrings(a.reason ?? '', b.reason ?? '') ||
      compareStrings(
        a.sources[0] ? identityKey(a.sources[0].repository, a.sources[0].revision) : '',
        b.sources[0] ? identityKey(b.sources[0].repository, b.sources[0].revision) : '',
      ) ||
      compareStrings(sourcesSortKey(a.sources), sourcesSortKey(b.sources))
    );
  });

  const hasUnknown = diagnostics.some((entry) => entry.code === 'unknown');
  return {
    version: RETRY_TAXONOMY_OVERLAP_VERSION,
    validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
    evidenceLevel: 'static_tool',
    status: hasUnknown ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
