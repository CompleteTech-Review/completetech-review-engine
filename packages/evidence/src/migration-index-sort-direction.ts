/** Offline comparison of effective sort direction and null placement on retained index keys. */
import type { MigrationSource } from './migration-column-delta.js';

export type IndexSortDirection = 'asc' | 'desc';
export type IndexNullPlacement = 'first' | 'last';

export interface IndexSortOrderingAttributes {
  readonly direction: IndexSortDirection;
  readonly nulls: IndexNullPlacement;
}

export interface IndexSortKeyColumn {
  readonly column?: string;
  readonly direction?: IndexSortDirection;
  readonly nulls?: IndexNullPlacement;
  readonly expression?: boolean;
}

export interface IndexSortDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly keyColumns?: readonly IndexSortKeyColumn[];
  readonly includedColumns?: readonly string[];
  readonly expressions?: readonly string[];
}

export interface IndexSortInventory {
  readonly complete: boolean;
  readonly indexes: readonly IndexSortDefinition[];
}

export interface IndexSortRename {
  readonly schema: string;
  readonly table: string;
  readonly from: string;
  readonly to: string;
}

export interface MigrationIndexSortDirectionInput {
  readonly before: IndexSortInventory;
  readonly after: IndexSortInventory;
  readonly renames?: readonly IndexSortRename[];
  readonly sources: readonly MigrationSource[];
}

export type IndexSortInconclusiveReason =
  | 'expression-key'
  | 'missing-metadata'
  | 'unresolved-ordering'
  | 'ambiguous-identity'
  | 'ambiguous-rename';

export type MigrationIndexSortDirectionDiagnostic =
  | {
      readonly code: 'index-sort-direction-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly afterName?: string;
      readonly position: number;
      readonly column: string;
      readonly before: IndexSortOrderingAttributes;
      readonly after: IndexSortOrderingAttributes;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-sort-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-sort-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: IndexSortInconclusiveReason;
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly position?: number;
      readonly column?: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function isSortDirection(value: unknown): value is IndexSortDirection {
  return value === 'asc' || value === 'desc';
}

function isNullPlacement(value: unknown): value is IndexNullPlacement {
  return value === 'first' || value === 'last';
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
      !text(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

interface NormalizedKeyColumn {
  readonly column: string;
  readonly direction?: IndexSortDirection;
  readonly nulls?: IndexNullPlacement;
}

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly keyColumns: readonly NormalizedKeyColumn[];
}

function indexKey(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

function hasControlOrInvalid(values: readonly unknown[]): boolean {
  return values.some((item) => !text(item));
}

function readInventory(
  value: IndexSortInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');

  const byKey = new Map<string, NormalizedIndex>();
  const duplicateKeys = new Set<string>();
  const blockedKeys = new Set<string>();
  const inconclusive: Extract<
    MigrationIndexSortDirectionDiagnostic,
    { code: 'index-sort-inconclusive' }
  >[] = [];

  for (const entry of value.indexes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid index');

    const schema = text(entry.schema) ? entry.schema : undefined;
    const table = text(entry.table) ? entry.table : undefined;
    const name = text(entry.name) ? entry.name : undefined;
    const context = {
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      ...(name ? { name } : {}),
    };

    let reason: IndexSortInconclusiveReason | undefined;
    if (!schema || !table || !name) {
      reason = 'missing-metadata';
    } else if (entry.expressions !== undefined) {
      if (!Array.isArray(entry.expressions) || hasControlOrInvalid(entry.expressions)) {
        reason = 'missing-metadata';
      } else if (entry.expressions.length > 0) {
        reason = 'expression-key';
      }
    }

    if (!reason) {
      if (!Array.isArray(entry.keyColumns) || entry.keyColumns.length === 0) {
        reason = 'missing-metadata';
      } else if (
        entry.includedColumns !== undefined &&
        (!Array.isArray(entry.includedColumns) || hasControlOrInvalid(entry.includedColumns))
      ) {
        reason = 'missing-metadata';
      }
    }

    if (reason) {
      if (schema && table && name) blockedKeys.add(indexKey(schema, table, name));
      inconclusive.push({
        code: 'index-sort-inconclusive',
        side,
        reason,
        ...context,
        sources,
      });
      continue;
    }

    const key = indexKey(schema!, table!, name!);
    if (byKey.has(key) || duplicateKeys.has(key)) {
      byKey.delete(key);
      blockedKeys.add(key);
      if (!duplicateKeys.has(key)) {
        duplicateKeys.add(key);
        inconclusive.push({
          code: 'index-sort-inconclusive',
          side,
          reason: 'ambiguous-identity',
          schema: schema!,
          table: table!,
          name: name!,
          sources,
        });
      }
      continue;
    }

    const rawKeys = entry.keyColumns as readonly IndexSortKeyColumn[];
    const normalizedKeys: NormalizedKeyColumn[] = [];
    let keyInvalid = false;

    for (let i = 0; i < rawKeys.length; i++) {
      const item = rawKeys[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        keyInvalid = true;
        inconclusive.push({
          code: 'index-sort-inconclusive',
          side,
          reason: 'missing-metadata',
          schema: schema!,
          table: table!,
          name: name!,
          position: i + 1,
          sources,
        });
        continue;
      }

      if (item.expression === true) {
        keyInvalid = true;
        inconclusive.push({
          code: 'index-sort-inconclusive',
          side,
          reason: 'expression-key',
          schema: schema!,
          table: table!,
          name: name!,
          position: i + 1,
          ...(text(item.column) ? { column: item.column } : {}),
          sources,
        });
        continue;
      }

      if (!text(item.column)) {
        keyInvalid = true;
        inconclusive.push({
          code: 'index-sort-inconclusive',
          side,
          reason: 'missing-metadata',
          schema: schema!,
          table: table!,
          name: name!,
          position: i + 1,
          sources,
        });
        continue;
      }

      const direction = isSortDirection(item.direction) ? item.direction : undefined;
      const nulls = isNullPlacement(item.nulls) ? item.nulls : undefined;

      if (!direction || !nulls) {
        inconclusive.push({
          code: 'index-sort-inconclusive',
          side,
          reason: 'unresolved-ordering',
          schema: schema!,
          table: table!,
          name: name!,
          position: i + 1,
          column: item.column,
          sources,
        });
      }

      normalizedKeys.push({
        column: item.column,
        ...(direction ? { direction } : {}),
        ...(nulls ? { nulls } : {}),
      });
    }

    if (keyInvalid) {
      blockedKeys.add(key);
      continue;
    }

    byKey.set(key, {
      schema: schema!,
      table: table!,
      name: name!,
      keyColumns: normalizedKeys,
    });
  }

  return { byKey, blockedKeys, inconclusive };
}

function sameKeySequence(
  beforeKeys: readonly NormalizedKeyColumn[],
  afterKeys: readonly NormalizedKeyColumn[],
): boolean {
  if (beforeKeys.length !== afterKeys.length) return false;
  for (let i = 0; i < beforeKeys.length; i++) {
    if (beforeKeys[i]!.column !== afterKeys[i]!.column) return false;
  }
  return true;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolveRenames(
  rawRenames: readonly IndexSortRename[] | undefined,
  beforeKeys: Set<string>,
  afterKeys: Set<string>,
  sources: readonly MigrationSource[],
) {
  const fromTo = new Map<string, { schema: string; table: string; from: string; to: string }>();
  const ambiguous = new Map<
    string,
    Extract<MigrationIndexSortDirectionDiagnostic, { code: 'index-sort-inconclusive' }>
  >();
  const blockedBefore = new Set<string>();
  const blockedAfter = new Set<string>();

  if (rawRenames === undefined) {
    return { fromTo, ambiguous, blockedBefore, blockedAfter };
  }
  if (!Array.isArray(rawRenames) || rawRenames.length > LIMIT) {
    throw new Error('invalid renames');
  }

  const normalized: { schema: string; table: string; from: string; to: string }[] = [];
  const fromCounts = new Map<string, number>();
  const toCounts = new Map<string, number>();

  for (const item of rawRenames) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid rename');
    }
    if (!text(item.schema) || !text(item.table) || !text(item.from) || !text(item.to)) {
      const key = JSON.stringify([item.schema ?? '', item.table ?? '', item.from ?? '']);
      ambiguous.set(key, {
        code: 'index-sort-inconclusive',
        side: 'both',
        reason: 'missing-metadata',
        ...(text(item.schema) ? { schema: item.schema } : {}),
        ...(text(item.table) ? { table: item.table } : {}),
        ...(text(item.from) ? { name: item.from } : {}),
        sources,
      });
      continue;
    }
    const rename = { schema: item.schema, table: item.table, from: item.from, to: item.to };
    normalized.push(rename);
    const fk = indexKey(rename.schema, rename.table, rename.from);
    const tk = indexKey(rename.schema, rename.table, rename.to);
    fromCounts.set(fk, (fromCounts.get(fk) ?? 0) + 1);
    toCounts.set(tk, (toCounts.get(tk) ?? 0) + 1);
  }

  const markAmbiguous = (schema: string, table: string, name: string) => {
    const key = indexKey(schema, table, name);
    blockedBefore.add(key);
    blockedAfter.add(key);
    if (!ambiguous.has(key)) {
      ambiguous.set(key, {
        code: 'index-sort-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema,
        table,
        name,
        sources,
      });
    }
  };

  for (const rename of normalized) {
    const fk = indexKey(rename.schema, rename.table, rename.from);
    const tk = indexKey(rename.schema, rename.table, rename.to);
    const isSelf = rename.from === rename.to;
    const collision =
      (fromCounts.get(fk) ?? 0) > 1 ||
      (toCounts.get(tk) ?? 0) > 1 ||
      (!isSelf && (beforeKeys.has(tk) || afterKeys.has(fk)));
    if (collision) {
      markAmbiguous(rename.schema, rename.table, rename.from);
      markAmbiguous(rename.schema, rename.table, rename.to);
    } else if (!isSelf) {
      fromTo.set(fk, rename);
    }
  }

  return { fromTo, ambiguous, blockedBefore, blockedAfter };
}

/**
 * Compares effective sort direction and null placement for retained indexes with matching
 * key-column sequences in caller-normalized inventories. Does not infer dialect defaults,
 * execute SQL, inspect query plans or claim a measured execution-plan change.
 */
export function compareMigrationIndexSortDirection(input: MigrationIndexSortDirectionInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexSortDirectionDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);

  const diagnostics: MigrationIndexSortDirectionDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'index-sort-inventory-incomplete', side, sources });
  }

  const renameResult = resolveRenames(
    input.renames,
    new Set([...before.byKey.keys(), ...before.blockedKeys]),
    new Set([...after.byKey.keys(), ...after.blockedKeys]),
    sources,
  );

  const inconclusive = [
    ...before.inconclusive,
    ...after.inconclusive,
    ...renameResult.ambiguous.values(),
  ].sort((a, b) =>
    compareStrings(
      JSON.stringify([
        a.side,
        a.schema ?? '',
        a.table ?? '',
        a.name ?? '',
        a.position ?? 0,
        a.reason,
      ]),
      JSON.stringify([
        b.side,
        b.schema ?? '',
        b.table ?? '',
        b.name ?? '',
        b.position ?? 0,
        b.reason,
      ]),
    ),
  );
  diagnostics.push(...inconclusive);

  if (input.before.complete && input.after.complete) {
    const findings: Extract<
      MigrationIndexSortDirectionDiagnostic,
      { code: 'index-sort-direction-changed' }
    >[] = [];

    for (const [bKey, bIndex] of before.byKey) {
      if (before.blockedKeys.has(bKey) || renameResult.blockedBefore.has(bKey)) continue;

      const rename = renameResult.fromTo.get(bKey);
      const aKey = rename ? indexKey(rename.schema, rename.table, rename.to) : bKey;
      if (after.blockedKeys.has(aKey) || renameResult.blockedAfter.has(aKey)) continue;

      const aIndex = after.byKey.get(aKey);
      if (!aIndex) continue;

      if (!sameKeySequence(bIndex.keyColumns, aIndex.keyColumns)) continue;

      for (let i = 0; i < bIndex.keyColumns.length; i++) {
        const bCol = bIndex.keyColumns[i]!;
        const aCol = aIndex.keyColumns[i]!;
        if (!bCol.direction || !bCol.nulls || !aCol.direction || !aCol.nulls) continue;
        if (bCol.direction === aCol.direction && bCol.nulls === aCol.nulls) continue;

        findings.push({
          code: 'index-sort-direction-changed',
          schema: bIndex.schema,
          table: bIndex.table,
          name: bIndex.name,
          ...(rename ? { afterName: rename.to } : {}),
          position: i + 1,
          column: bCol.column,
          before: { direction: bCol.direction, nulls: bCol.nulls },
          after: { direction: aCol.direction, nulls: aCol.nulls },
          sources,
        });
      }
    }

    findings.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.schema, a.table, a.name, a.afterName ?? '', a.position]),
        JSON.stringify([b.schema, b.table, b.name, b.afterName ?? '', b.position]),
      ),
    );
    diagnostics.push(...findings);
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
