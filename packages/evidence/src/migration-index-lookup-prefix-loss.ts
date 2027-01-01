/** Offline comparison of equality lookup leading-prefix coverage across eligible B-tree index inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface EqualityLookupPattern {
  readonly id: string;
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
}

export interface IndexLookupDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly method?: string;
  readonly keyColumns?: readonly string[];
  readonly includedColumns?: readonly string[];
  readonly partial?: boolean;
  readonly predicate?: string;
  readonly expressions?: readonly string[];
  readonly verified?: boolean;
}

export interface IndexLookupSnapshot {
  readonly complete: boolean;
  readonly lookups: readonly EqualityLookupPattern[];
  readonly indexes: readonly IndexLookupDefinition[];
}

export interface MigrationIndexLookupPrefixLossInput {
  readonly before: IndexLookupSnapshot;
  readonly after: IndexLookupSnapshot;
  readonly sources: readonly MigrationSource[];
}

export type IndexLookupPrefixUnknownReason =
  'partial-index' | 'expression-index' | 'unverified-index';

export type IndexLookupPrefixLossDiagnostic =
  | {
      readonly code: 'index-lookup-prefix-lost';
      readonly lookup: EqualityLookupPattern;
      readonly beforeSupportingIndexes: readonly string[];
      readonly afterSupportingIndexes: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-lookup-prefix-unknown';
      readonly lookup: EqualityLookupPattern;
      readonly side: 'before' | 'after' | 'both';
      readonly reasons: readonly IndexLookupPrefixUnknownReason[];
      readonly indexes: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-lookup-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const MAX_DIAGNOSTICS = 10000;
const MAX_PREDICATE_LENGTH = 1024;
const MAX_SOURCES = 100;
const VERSION = '1.0.0';

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validateText(value: unknown, label: string, max = 256): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error(label);
  }
  return value;
}

function validateStringArray(
  value: unknown,
  label: string,
  options: { readonly allowEmpty: boolean; readonly requireUnique: boolean },
): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_COLUMNS) throw new Error(label);
  if (!options.allowEmpty && value.length === 0) throw new Error(label);
  const seen = options.requireUnique ? new Set<string>() : undefined;
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) throw new Error(label);
    const entry = validateText(value[i], label);
    if (seen) {
      if (seen.has(entry)) throw new Error(label);
      seen.add(entry);
    }
    result.push(entry);
  }
  return result;
}

function validateSources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES) {
    throw new Error('invalid source');
  }
  const sources: MigrationSource[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) throw new Error('invalid source');
    const source = value[i] as MigrationSource | null | undefined;
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    ) {
      throw new Error('invalid source');
    }
    sources.push({ path: source.path, line: source.line });
  }
  sources.sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return sources;
}

function tableKey(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function lookupKey(lookup: Pick<EqualityLookupPattern, 'schema' | 'table' | 'id'>): string {
  return JSON.stringify([lookup.schema, lookup.table, lookup.id]);
}

function indexKey(index: Pick<IndexLookupDefinition, 'schema' | 'table' | 'name'>): string {
  return JSON.stringify([index.schema, index.table, index.name]);
}

function distinctColumns(columns: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const column of columns) {
    if (seen.has(column)) continue;
    seen.add(column);
    result.push(column);
  }
  return result;
}

function sameColumnSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  if (set.size !== right.length) return false;
  for (const column of right) {
    if (!set.has(column)) return false;
  }
  return true;
}

interface NormalizedLookup {
  readonly id: string;
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
}

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly keyColumns: readonly string[] | undefined;
  readonly partial: boolean;
  readonly hasExpressions: boolean;
  readonly verified: boolean;
}

interface NormalizedSnapshot {
  readonly complete: boolean;
  readonly lookups: Map<string, NormalizedLookup>;
  readonly indexesByTable: Map<string, NormalizedIndex[]>;
}

function readSnapshot(snapshot: unknown): NormalizedSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error('invalid inventory');
  }
  const value = snapshot as IndexLookupSnapshot;
  if (
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.lookups) ||
    !Array.isArray(value.indexes) ||
    value.lookups.length > LIMIT ||
    value.indexes.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }

  const lookups = new Map<string, NormalizedLookup>();
  for (let i = 0; i < value.lookups.length; i++) {
    if (!(i in value.lookups)) throw new Error('invalid lookup pattern');
    const raw = value.lookups[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid lookup pattern');
    }
    const id = validateText(raw.id, 'invalid lookup pattern');
    const schema = validateText(raw.schema, 'invalid lookup pattern');
    const table = validateText(raw.table, 'invalid lookup pattern');
    const validatedColumns = validateStringArray(raw.columns, 'invalid lookup pattern', {
      allowEmpty: false,
      requireUnique: false,
    });
    const entry: NormalizedLookup = {
      id,
      schema,
      table,
      columns: distinctColumns(validatedColumns),
    };
    const key = lookupKey(entry);
    if (lookups.has(key)) throw new Error('duplicate lookup pattern');
    lookups.set(key, entry);
  }

  const seenIndexes = new Set<string>();
  const indexesByTable = new Map<string, NormalizedIndex[]>();
  for (let i = 0; i < value.indexes.length; i++) {
    if (!(i in value.indexes)) throw new Error('invalid index');
    const raw = value.indexes[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid index');
    }
    const schema = validateText(raw.schema, 'invalid index');
    const table = validateText(raw.table, 'invalid index');
    const name = validateText(raw.name, 'invalid index');
    const method =
      raw.method === undefined ? 'btree' : validateText(raw.method, 'invalid index').toLowerCase();
    if (raw.partial !== undefined && typeof raw.partial !== 'boolean') {
      throw new Error('invalid index');
    }
    if (raw.predicate !== undefined) {
      validateText(raw.predicate, 'invalid index', MAX_PREDICATE_LENGTH);
    }
    if (raw.verified !== undefined && typeof raw.verified !== 'boolean') {
      throw new Error('invalid index');
    }
    const keyColumns =
      raw.keyColumns === undefined
        ? undefined
        : validateStringArray(raw.keyColumns, 'invalid index', {
            allowEmpty: true,
            requireUnique: false,
          });
    if (raw.includedColumns !== undefined) {
      validateStringArray(raw.includedColumns, 'invalid index', {
        allowEmpty: true,
        requireUnique: false,
      });
    }
    const expressions =
      raw.expressions === undefined
        ? []
        : validateStringArray(raw.expressions, 'invalid index', {
            allowEmpty: true,
            requireUnique: false,
          });
    const idxId = indexKey({ schema, table, name });
    if (seenIndexes.has(idxId)) throw new Error('duplicate index');
    seenIndexes.add(idxId);

    // Only ordinary B-tree indexes (default when method is omitted) are eligible.
    if (method !== 'btree') continue;

    const entry: NormalizedIndex = {
      schema,
      table,
      name,
      keyColumns,
      partial: raw.partial === true || raw.predicate !== undefined,
      hasExpressions: expressions.length > 0,
      verified: raw.verified !== false,
    };
    const tKey = tableKey(schema, table);
    const bucket = indexesByTable.get(tKey);
    if (bucket) bucket.push(entry);
    else indexesByTable.set(tKey, [entry]);
  }

  return { complete: value.complete, lookups, indexesByTable };
}

function leadingColumnsCover(
  keyColumns: readonly string[],
  requiredColumns: ReadonlySet<string>,
): boolean {
  if (keyColumns.length < requiredColumns.size) return false;
  const matched = new Set<string>();
  for (let i = 0; i < requiredColumns.size; i++) {
    const column = keyColumns[i]!;
    if (!requiredColumns.has(column)) return false;
    matched.add(column);
  }
  return matched.size === requiredColumns.size;
}

interface LookupCoverage {
  readonly supporting: string[];
  readonly unknownIndexes: string[];
  readonly unknownReasons: Set<IndexLookupPrefixUnknownReason>;
}

function evaluateCoverage(
  lookup: NormalizedLookup,
  tableIndexes: readonly NormalizedIndex[],
): LookupCoverage {
  const required = new Set(lookup.columns);
  const supporting: string[] = [];
  const unknownIndexes: string[] = [];
  const unknownReasons = new Set<IndexLookupPrefixUnknownReason>();

  for (const index of tableIndexes) {
    const reasons: IndexLookupPrefixUnknownReason[] = [];
    if (index.partial) reasons.push('partial-index');
    if (index.hasExpressions) reasons.push('expression-index');
    if (!index.verified || !index.keyColumns || index.keyColumns.length === 0) {
      if (!index.hasExpressions) reasons.push('unverified-index');
    }

    if (reasons.length === 0) {
      if (index.keyColumns && leadingColumnsCover(index.keyColumns, required)) {
        supporting.push(index.name);
      }
      continue;
    }

    // Coverage is unknown when an index cannot be ruled out:
    // - expression indexes may compute any column
    // - indexes without key columns cannot be checked
    // - otherwise, check whether its leading key columns cover the lookup
    const potentiallyCovers =
      index.hasExpressions ||
      !index.keyColumns ||
      index.keyColumns.length === 0 ||
      leadingColumnsCover(index.keyColumns, required);

    if (potentiallyCovers) {
      unknownIndexes.push(index.name);
      for (const reason of reasons) unknownReasons.add(reason);
    }
  }

  supporting.sort(compareStrings);
  unknownIndexes.sort(compareStrings);
  return { supporting, unknownIndexes, unknownReasons };
}

/**
 * Compares leading-prefix coverage of caller-supplied equality lookup patterns
 * across complete before and after inventories of eligible ordinary B-tree indexes.
 * Runs offline with no database calls, query planner assumptions or latency claims.
 */
export function compareMigrationIndexLookupPrefixLoss(input: MigrationIndexLookupPrefixLossInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly IndexLookupPrefixLossDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const sources = validateSources(input.sources);
  const before = readSnapshot(input.before);
  const after = readSnapshot(input.after);

  if (!before.complete || !after.complete) {
    const side =
      !before.complete && !after.complete ? 'both' : !before.complete ? 'before' : 'after';
    return {
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics: [{ code: 'index-lookup-inventory-incomplete', side, sources }],
    };
  }

  const retained: Array<{ readonly key: string; readonly lookup: NormalizedLookup }> = [];
  for (const [key, beforeLookup] of before.lookups) {
    const afterLookup = after.lookups.get(key);
    if (!afterLookup) continue;
    if (!sameColumnSet(beforeLookup.columns, afterLookup.columns)) {
      throw new Error('conflicting lookup pattern');
    }
    retained.push({ key, lookup: beforeLookup });
  }
  retained.sort((a, b) => compareStrings(a.key, b.key));

  const diagnostics: IndexLookupPrefixLossDiagnostic[] = [];
  for (const { lookup } of retained) {
    const tKey = tableKey(lookup.schema, lookup.table);
    const beforeCoverage = evaluateCoverage(lookup, before.indexesByTable.get(tKey) ?? []);
    const afterCoverage = evaluateCoverage(lookup, after.indexesByTable.get(tKey) ?? []);

    if (afterCoverage.supporting.length > 0) {
      continue;
    }

    const beforeUnknown =
      beforeCoverage.supporting.length === 0 && beforeCoverage.unknownIndexes.length > 0;
    const afterUnknown = afterCoverage.unknownIndexes.length > 0;

    if (beforeUnknown || afterUnknown) {
      const reasons = new Set<IndexLookupPrefixUnknownReason>();
      const indexes = new Set<string>();
      if (beforeUnknown) {
        for (const reason of beforeCoverage.unknownReasons) reasons.add(reason);
        for (const name of beforeCoverage.unknownIndexes) indexes.add(name);
      }
      if (afterUnknown) {
        for (const reason of afterCoverage.unknownReasons) reasons.add(reason);
        for (const name of afterCoverage.unknownIndexes) indexes.add(name);
      }
      const side = beforeUnknown && afterUnknown ? 'both' : beforeUnknown ? 'before' : 'after';
      diagnostics.push({
        code: 'index-lookup-prefix-unknown',
        lookup: { ...lookup, columns: [...lookup.columns] },
        side,
        reasons: [...reasons].sort(compareStrings),
        indexes: [...indexes].sort(compareStrings),
        sources,
      });
    } else if (beforeCoverage.supporting.length > 0) {
      diagnostics.push({
        code: 'index-lookup-prefix-lost',
        lookup: { ...lookup, columns: [...lookup.columns] },
        beforeSupportingIndexes: beforeCoverage.supporting,
        afterSupportingIndexes: afterCoverage.supporting,
        sources,
      });
    }

    if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
