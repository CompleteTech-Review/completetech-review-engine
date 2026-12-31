/** Offline comparison of caller-normalized primary key column ordinals. */
import type { MigrationSource } from './migration-column-delta.js';

interface KeyIdentity {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
}

export interface CompositePrimaryKey extends KeyIdentity {
  readonly source: MigrationSource;
  readonly columns: readonly {
    readonly name: string;
    /** One-based position within this key. Omit or supply null when unknown. */
    readonly ordinal?: number | null;
  }[];
}

interface Inventory {
  readonly complete: boolean;
  readonly primaryKeys: readonly CompositePrimaryKey[];
}

export interface MigrationCompositeKeyPermutationInput {
  readonly before: Inventory;
  readonly after: Inventory;
}

interface RetainedKey extends KeyIdentity {
  readonly beforeSource: MigrationSource;
  readonly afterSource: MigrationSource;
}

export type MigrationCompositeKeyPermutationDiagnostic =
  | (RetainedKey & {
      readonly code: 'primary-key-permuted';
      readonly beforeColumns: readonly string[];
      readonly afterColumns: readonly string[];
      readonly firstDivergentOrdinal: number;
      readonly unchangedPrefix: readonly string[];
    })
  | (RetainedKey & {
      readonly code: 'primary-key-order-unknown';
      readonly side: 'before' | 'after' | 'both';
    });

const MAX_KEYS = 10_000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';

function identifier(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 256 ||
    !value.trim() ||
    [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    throw new Error('invalid identifier');
  return value;
}

function location(value: MigrationSource): MigrationSource {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid source');
  const { path, line } = value;
  if (
    typeof path !== 'string' ||
    path.length > 512 ||
    !/^[A-Za-z0-9_./-]+$/.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..') ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    throw new Error('invalid source');
  return { path, line };
}

function normalizeColumns(columns: CompositePrimaryKey['columns']) {
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > MAX_COLUMNS)
    throw new Error('invalid primary key columns');

  const members = new Set<string>();
  const order: string[] = [];
  let resolved = true;
  for (const column of columns) {
    if (!column || typeof column !== 'object' || Array.isArray(column))
      throw new Error('invalid primary key column');
    const name = identifier(column.name);
    members.add(name);
    const { ordinal } = column;
    if (ordinal === undefined || ordinal === null) {
      resolved = false;
      continue;
    }
    if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new Error('invalid ordinal');
    // Only a bijection onto 1..N gives a complete order, independent of arrival order.
    if (ordinal > columns.length || order[ordinal - 1] !== undefined) {
      resolved = false;
      continue;
    }
    order[ordinal - 1] = name;
  }
  if (members.size !== columns.length) return { members: null, order: null };
  return { members, order: resolved ? order : null };
}

interface NormalizedKey extends KeyIdentity {
  readonly source: MigrationSource;
  readonly members: ReadonlySet<string> | null;
  readonly order: readonly string[] | null;
}

function inventory(value: Inventory): Map<string, NormalizedKey> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.primaryKeys) ||
    value.primaryKeys.length > MAX_KEYS
  )
    throw new Error('invalid inventory');

  const keys = new Map<string, NormalizedKey>();
  for (const key of value.primaryKeys) {
    if (!key || typeof key !== 'object' || Array.isArray(key))
      throw new Error('invalid primary key');
    const schema = identifier(key.schema);
    const table = identifier(key.table);
    const id = JSON.stringify([schema, table]);
    if (keys.has(id)) throw new Error('duplicate primary key');
    keys.set(id, {
      schema,
      table,
      constraint: identifier(key.constraint),
      source: location(key.source),
      ...normalizeColumns(key.columns),
    });
  }
  return keys;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareMigrationCompositeKeyPermutation(
  input: MigrationCompositeKeyPermutationInput,
): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationCompositeKeyPermutationDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = inventory(input.before);
  const after = inventory(input.after);
  const provenance = { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' } as const;
  const diagnostics: MigrationCompositeKeyPermutationDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete)
    return { conclusive: false, provenance, diagnostics };

  let conclusive = true;
  for (const [tableId, previous] of before) {
    const current = after.get(tableId);
    if (!current || previous.constraint !== current.constraint) continue;
    const oldMembers = previous.members;
    const newMembers = current.members;
    if (
      oldMembers &&
      newMembers &&
      (oldMembers.size !== newMembers.size || [...oldMembers].some((name) => !newMembers.has(name)))
    )
      continue;

    const key = {
      schema: previous.schema,
      table: previous.table,
      constraint: previous.constraint,
      beforeSource: previous.source,
      afterSource: current.source,
    };
    const beforeColumns = previous.order;
    const afterColumns = current.order;
    if (!beforeColumns || !afterColumns) {
      conclusive = false;
      diagnostics.push({
        ...key,
        code: 'primary-key-order-unknown',
        side: beforeColumns ? 'after' : afterColumns ? 'before' : 'both',
      });
      continue;
    }

    const first = beforeColumns.findIndex((name, index) => name !== afterColumns[index]);
    if (first === -1) continue;
    diagnostics.push({
      ...key,
      code: 'primary-key-permuted',
      beforeColumns,
      afterColumns,
      firstDivergentOrdinal: first + 1,
      unchangedPrefix: beforeColumns.slice(0, first),
    });
  }
  diagnostics.sort(
    (a, b) =>
      compareText(a.schema, b.schema) ||
      compareText(a.table, b.table) ||
      compareText(a.constraint, b.constraint),
  );
  return { conclusive, provenance, diagnostics };
}
