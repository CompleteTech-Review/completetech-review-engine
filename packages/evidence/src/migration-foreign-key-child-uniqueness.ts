/** Offline comparison of child-side uniqueness for retained foreign keys. */
import type { MigrationSource } from './migration-column-delta.js';

export interface ChildForeignKey {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
}

export interface ChildUniqueKey {
  readonly schema: string;
  readonly table: string;
  readonly kind: 'primary' | 'unique';
  readonly columns?: readonly string[];
  readonly nullableColumns?: readonly string[];
  readonly metadataComplete: boolean;
  readonly partial?: boolean;
  readonly expressions?: readonly string[];
}

export interface ChildUniquenessSnapshot {
  readonly complete: boolean;
  readonly foreignKeys: readonly ChildForeignKey[];
  readonly keys: readonly ChildUniqueKey[];
}

export interface MigrationForeignKeyChildUniquenessInput {
  readonly before: ChildUniquenessSnapshot;
  readonly after: ChildUniquenessSnapshot;
  readonly sources: readonly MigrationSource[];
}

export type ChildUniquenessUncertainReason =
  'partial-key' | 'expression-key' | 'incomplete-key-metadata' | 'nullable-key-column';

export type MigrationForeignKeyChildUniquenessDiagnostic =
  | {
      readonly code: 'foreign-key-child-uniqueness-lost';
      readonly foreignKey: ChildForeignKey;
      readonly beforeSupportingKeys: readonly (readonly string[])[];
      readonly afterSupportingKeys: readonly (readonly string[])[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-child-uniqueness-uncertain';
      readonly foreignKey: ChildForeignKey;
      readonly side: 'before' | 'after' | 'both';
      readonly reasons: readonly ChildUniquenessUncertainReason[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-child-uniqueness-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const MAX_SOURCES = 100;
const MAX_DIAGNOSTICS = 10000;
const VERSION = '1.0.0' as const;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function text(value: unknown, label: string, max = 256): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error(label);
  return value;
}

function strings(value: unknown, label: string, allowEmpty = false): string[] {
  if (!Array.isArray(value) || value.length > MAX_COLUMNS || (!allowEmpty && value.length === 0))
    throw new Error(label);
  const result: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) throw new Error(label);
    const item = text(value[i], label);
    if (seen.has(item)) throw new Error(label);
    seen.add(item);
    result.push(item);
  }
  return result;
}

function sources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid source');
  const result: MigrationSource[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) throw new Error('invalid source');
    const source = value[i] as MigrationSource | null;
    if (
      !source ||
      typeof source !== 'object' ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((p) => !p || p === '.' || p === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    result.push({ path: source.path, line: source.line });
  }
  result.sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}

const tableKey = (schema: string, table: string): string => JSON.stringify([schema, table]);
const fkKey = (fk: ChildForeignKey): string => JSON.stringify([fk.schema, fk.table, fk.constraint]);
const columnSetKey = (columns: readonly string[]): string =>
  JSON.stringify([...columns].sort(compareStrings));

interface NormalizedKey {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[] | undefined;
  readonly nullableColumns: ReadonlySet<string>;
  readonly metadataComplete: boolean;
  readonly partial: boolean;
  readonly expression: boolean;
}

interface Snapshot {
  readonly complete: boolean;
  readonly foreignKeys: Map<string, ChildForeignKey>;
  readonly keysByTable: Map<string, NormalizedKey[]>;
}

function snapshot(value: unknown): Snapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid inventory');
  const raw = value as ChildUniquenessSnapshot;
  if (
    typeof raw.complete !== 'boolean' ||
    !Array.isArray(raw.foreignKeys) ||
    !Array.isArray(raw.keys) ||
    raw.foreignKeys.length > LIMIT ||
    raw.keys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const foreignKeys = new Map<string, ChildForeignKey>();
  for (let i = 0; i < raw.foreignKeys.length; i++) {
    if (!(i in raw.foreignKeys)) throw new Error('invalid foreign key');
    const item = raw.foreignKeys[i];
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid foreign key');
    const fk = {
      schema: text(item.schema, 'invalid foreign key'),
      table: text(item.table, 'invalid foreign key'),
      constraint: text(item.constraint, 'invalid foreign key'),
      columns: strings(item.columns, 'invalid foreign key'),
    };
    const key = fkKey(fk);
    if (foreignKeys.has(key)) throw new Error('duplicate foreign key');
    foreignKeys.set(key, fk);
  }
  const keysByTable = new Map<string, NormalizedKey[]>();
  for (let i = 0; i < raw.keys.length; i++) {
    if (!(i in raw.keys)) throw new Error('invalid key');
    const item = raw.keys[i];
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      (item.kind !== 'primary' && item.kind !== 'unique') ||
      typeof item.metadataComplete !== 'boolean' ||
      (item.partial !== undefined && typeof item.partial !== 'boolean')
    )
      throw new Error('invalid key');
    const schema = text(item.schema, 'invalid key');
    const table = text(item.table, 'invalid key');
    const cols = item.columns === undefined ? undefined : strings(item.columns, 'invalid key');
    const nullable =
      item.nullableColumns === undefined ? [] : strings(item.nullableColumns, 'invalid key', true);
    if (cols && nullable.some((column) => !cols.includes(column))) throw new Error('invalid key');
    const expressions =
      item.expressions === undefined ? [] : strings(item.expressions, 'invalid key', true);
    const key: NormalizedKey = {
      schema,
      table,
      columns: cols,
      nullableColumns: new Set(nullable),
      metadataComplete: item.metadataComplete,
      partial: item.partial === true,
      expression: expressions.length > 0,
    };
    const bucket = keysByTable.get(tableKey(schema, table));
    if (bucket) bucket.push(key);
    else keysByTable.set(tableKey(schema, table), [key]);
  }
  return { complete: raw.complete, foreignKeys, keysByTable };
}

interface Assessment {
  readonly supporting: readonly (readonly string[])[];
  readonly reasons: ReadonlySet<ChildUniquenessUncertainReason>;
}
function assess(fk: ChildForeignKey, keys: readonly NormalizedKey[]): Assessment {
  const fkColumns = new Set(fk.columns);
  const supporting: string[][] = [];
  const reasons = new Set<ChildUniquenessUncertainReason>();
  for (const key of keys) {
    const couldCover = !key.columns || key.columns.every((column) => fkColumns.has(column));
    if (!couldCover) continue;
    const uncertain: ChildUniquenessUncertainReason[] = [];
    if (key.partial) uncertain.push('partial-key');
    if (key.expression) uncertain.push('expression-key');
    if (!key.metadataComplete || !key.columns) uncertain.push('incomplete-key-metadata');
    if (key.columns && key.columns.some((column) => key.nullableColumns.has(column)))
      uncertain.push('nullable-key-column');
    if (uncertain.length) {
      for (const reason of uncertain) reasons.add(reason);
    } else if (key.columns) {
      supporting.push([...key.columns].sort(compareStrings));
    }
  }
  supporting.sort((a, b) => compareStrings(JSON.stringify(a), JSON.stringify(b)));
  return { supporting, reasons };
}

/** Compares normalized child keys offline; callers authenticate inventories and source references. */
export function compareMigrationForeignKeyChildUniqueness(
  input: MigrationForeignKeyChildUniquenessInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyChildUniquenessDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const refs = sources(input.sources);
  const before = snapshot(input.before);
  const after = snapshot(input.after);
  const provenance = { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' as const };
  if (!before.complete || !after.complete) {
    return {
      provenance,
      diagnostics: [
        {
          code: 'foreign-key-child-uniqueness-inventory-incomplete',
          side:
            !before.complete && !after.complete ? 'both' : !before.complete ? 'before' : 'after',
          sources: refs,
        },
      ],
    };
  }
  const retained: Array<{ key: string; fk: ChildForeignKey }> = [];
  for (const [key, oldFk] of before.foreignKeys) {
    const newFk = after.foreignKeys.get(key);
    if (!newFk) continue;
    if (columnSetKey(oldFk.columns) !== columnSetKey(newFk.columns))
      throw new Error('conflicting foreign key');
    retained.push({ key, fk: oldFk });
  }
  retained.sort((a, b) => compareStrings(a.key, b.key));
  const diagnostics: MigrationForeignKeyChildUniquenessDiagnostic[] = [];
  for (const { fk } of retained) {
    const table = tableKey(fk.schema, fk.table);
    const old = assess(fk, before.keysByTable.get(table) ?? []);
    const next = assess(fk, after.keysByTable.get(table) ?? []);
    if (next.supporting.length) continue;
    const oldUncertain = old.supporting.length === 0 && old.reasons.size > 0;
    const nextUncertain = next.reasons.size > 0;
    if (oldUncertain || nextUncertain) {
      const reasons = [...new Set([...(oldUncertain ? old.reasons : []), ...next.reasons])].sort(
        compareStrings,
      ) as ChildUniquenessUncertainReason[];
      diagnostics.push({
        code: 'foreign-key-child-uniqueness-uncertain',
        foreignKey: { ...fk, columns: [...fk.columns] },
        side: oldUncertain && nextUncertain ? 'both' : oldUncertain ? 'before' : 'after',
        reasons,
        sources: refs,
      });
    } else if (old.supporting.length) {
      diagnostics.push({
        code: 'foreign-key-child-uniqueness-lost',
        foreignKey: { ...fk, columns: [...fk.columns] },
        beforeSupportingKeys: old.supporting,
        afterSupportingKeys: next.supporting,
        sources: refs,
      });
    }
    if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
  }
  return { provenance, diagnostics };
}
