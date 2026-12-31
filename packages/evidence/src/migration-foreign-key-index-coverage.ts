/** Offline comparison of foreign key lookup index coverage on caller-normalized inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface ForeignKeyReference {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
}

export interface LookupIndexDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly keyColumns?: readonly string[];
  readonly includedColumns?: readonly string[];
  readonly partial?: boolean;
  readonly expressions?: readonly string[];
  readonly verified?: boolean;
}

export interface ForeignKeyIndexSnapshot {
  readonly complete: boolean;
  readonly foreignKeys: readonly ForeignKeyReference[];
  readonly indexes: readonly LookupIndexDefinition[];
}

export interface MigrationForeignKeyIndexCoverageInput {
  readonly before: ForeignKeyIndexSnapshot;
  readonly after: ForeignKeyIndexSnapshot;
  readonly sources: readonly MigrationSource[];
}

export type ForeignKeyIndexCoverageUncertainReason =
  'partial-index' | 'expression-index' | 'unverified-index';

export type ForeignKeyIndexCoverageDiagnostic =
  | {
      readonly code: 'foreign-key-index-coverage-lost';
      readonly foreignKey: ForeignKeyReference;
      readonly beforeSupportingIndexes: readonly string[];
      readonly afterSupportingIndexes: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-index-coverage-uncertain';
      readonly foreignKey: ForeignKeyReference;
      readonly side: 'before' | 'after' | 'both';
      readonly reasons: readonly ForeignKeyIndexCoverageUncertainReason[];
      readonly indexes: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-index-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const MAX_DIAGNOSTICS = 10000;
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

function foreignKeyKey(fk: ForeignKeyReference): string {
  return JSON.stringify([fk.schema, fk.table, fk.constraint]);
}

function indexKey(index: Pick<LookupIndexDefinition, 'schema' | 'table' | 'name'>): string {
  return JSON.stringify([index.schema, index.table, index.name]);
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
  readonly foreignKeys: Map<string, ForeignKeyReference>;
  readonly indexesByTable: Map<string, NormalizedIndex[]>;
}

function readSnapshot(snapshot: unknown): NormalizedSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error('invalid inventory');
  }
  const value = snapshot as ForeignKeyIndexSnapshot;
  if (
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    !Array.isArray(value.indexes) ||
    value.foreignKeys.length > LIMIT ||
    value.indexes.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }

  const foreignKeys = new Map<string, ForeignKeyReference>();
  for (let i = 0; i < value.foreignKeys.length; i++) {
    if (!(i in value.foreignKeys)) throw new Error('invalid foreign key');
    const raw = value.foreignKeys[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid foreign key');
    }
    const fk: ForeignKeyReference = {
      schema: validateText(raw.schema, 'invalid foreign key'),
      table: validateText(raw.table, 'invalid foreign key'),
      constraint: validateText(raw.constraint, 'invalid foreign key'),
      columns: validateStringArray(raw.columns, 'invalid foreign key', {
        allowEmpty: false,
        requireUnique: true,
      }),
    };
    const key = foreignKeyKey(fk);
    if (foreignKeys.has(key)) throw new Error('duplicate foreign key');
    foreignKeys.set(key, fk);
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
    if (raw.partial !== undefined && typeof raw.partial !== 'boolean') {
      throw new Error('invalid index');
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

    const entry: NormalizedIndex = {
      schema,
      table,
      name,
      keyColumns,
      partial: raw.partial === true,
      hasExpressions: expressions.length > 0,
      verified: raw.verified !== false,
    };
    const tKey = tableKey(schema, table);
    const bucket = indexesByTable.get(tKey);
    if (bucket) bucket.push(entry);
    else indexesByTable.set(tKey, [entry]);
  }

  return { complete: value.complete, foreignKeys, indexesByTable };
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

interface TableCoverage {
  readonly supporting: string[];
  readonly uncertainIndexes: string[];
  readonly uncertainReasons: Set<ForeignKeyIndexCoverageUncertainReason>;
}

function evaluateCoverage(
  fk: ForeignKeyReference,
  tableIndexes: readonly NormalizedIndex[],
): TableCoverage {
  const required = new Set(fk.columns);
  const supporting: string[] = [];
  const uncertainIndexes: string[] = [];
  const uncertainReasons = new Set<ForeignKeyIndexCoverageUncertainReason>();

  for (const index of tableIndexes) {
    const reasons: ForeignKeyIndexCoverageUncertainReason[] = [];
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

    // Coverage depends on an uncertain index when it cannot be ruled out:
    // - expression indexes may compute any column
    // - indexes without key columns cannot be checked
    // - otherwise, check whether its leading key columns cover the FK
    const potentiallyCovers =
      index.hasExpressions ||
      !index.keyColumns ||
      index.keyColumns.length === 0 ||
      leadingColumnsCover(index.keyColumns, required);

    if (potentiallyCovers) {
      uncertainIndexes.push(index.name);
      for (const reason of reasons) uncertainReasons.add(reason);
    }
  }

  supporting.sort(compareStrings);
  uncertainIndexes.sort(compareStrings);
  return { supporting, uncertainIndexes, uncertainReasons };
}

function sameColumns(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/**
 * Compares decoded foreign key and lookup index inventories offline for retained foreign keys.
 * Performs no database calls and makes no claim about measured query or migration performance.
 */
export function compareMigrationForeignKeyIndexCoverage(
  input: MigrationForeignKeyIndexCoverageInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly ForeignKeyIndexCoverageDiagnostic[];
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
      diagnostics: [{ code: 'foreign-key-index-inventory-incomplete', side, sources }],
    };
  }

  const retained: Array<{ readonly key: string; readonly fk: ForeignKeyReference }> = [];
  for (const [key, beforeFk] of before.foreignKeys) {
    const afterFk = after.foreignKeys.get(key);
    if (!afterFk) continue;
    if (!sameColumns(beforeFk.columns, afterFk.columns)) {
      throw new Error('conflicting foreign key');
    }
    retained.push({ key, fk: beforeFk });
  }
  retained.sort((a, b) => compareStrings(a.key, b.key));

  const diagnostics: ForeignKeyIndexCoverageDiagnostic[] = [];
  for (const { fk } of retained) {
    const tKey = tableKey(fk.schema, fk.table);
    const beforeCoverage = evaluateCoverage(fk, before.indexesByTable.get(tKey) ?? []);
    const afterCoverage = evaluateCoverage(fk, after.indexesByTable.get(tKey) ?? []);

    if (afterCoverage.supporting.length > 0) {
      continue;
    }

    const beforeUncertain =
      beforeCoverage.supporting.length === 0 && beforeCoverage.uncertainIndexes.length > 0;
    const afterUncertain = afterCoverage.uncertainIndexes.length > 0;

    if (beforeUncertain || afterUncertain) {
      const reasons = new Set<ForeignKeyIndexCoverageUncertainReason>();
      const indexes = new Set<string>();
      if (beforeUncertain) {
        for (const reason of beforeCoverage.uncertainReasons) reasons.add(reason);
        for (const name of beforeCoverage.uncertainIndexes) indexes.add(name);
      }
      if (afterUncertain) {
        for (const reason of afterCoverage.uncertainReasons) reasons.add(reason);
        for (const name of afterCoverage.uncertainIndexes) indexes.add(name);
      }
      const side =
        beforeUncertain && afterUncertain ? 'both' : beforeUncertain ? 'before' : 'after';
      diagnostics.push({
        code: 'foreign-key-index-coverage-uncertain',
        foreignKey: { ...fk, columns: [...fk.columns] },
        side,
        reasons: [...reasons].sort(compareStrings),
        indexes: [...indexes].sort(compareStrings),
        sources,
      });
    } else if (beforeCoverage.supporting.length > 0) {
      diagnostics.push({
        code: 'foreign-key-index-coverage-lost',
        foreignKey: { ...fk, columns: [...fk.columns] },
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
