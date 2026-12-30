/** Offline comparison of ordered index key definitions for surviving normalized indexes. */
import type { MigrationSource } from './migration-column-delta.js';

export interface IndexOrderDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly keyColumns?: readonly string[];
  readonly includedColumns?: readonly string[];
  readonly expressions?: readonly string[];
}

export interface IndexOrderInventory {
  readonly complete: boolean;
  readonly indexes: readonly IndexOrderDefinition[];
}

export interface IndexOrderRename {
  readonly schema: string;
  readonly table: string;
  readonly from: string;
  readonly to: string;
}

export interface MigrationIndexColumnOrderInput {
  readonly before: IndexOrderInventory;
  readonly after: IndexOrderInventory;
  readonly renames?: readonly IndexOrderRename[];
  readonly sources: readonly MigrationSource[];
}

export type IndexOrderInconclusiveReason =
  'expression-key' | 'missing-metadata' | 'ambiguous-identity' | 'ambiguous-rename';

export type IndexOrderPrefixChange = 'reordered' | 'replaced' | 'shortened';

export type MigrationIndexColumnOrderDiagnostic =
  | {
      readonly code: 'index-leading-prefix-lost';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly afterName?: string;
      readonly change: IndexOrderPrefixChange;
      readonly beforeKeyColumns: readonly string[];
      readonly afterKeyColumns: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-order-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-order-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: IndexOrderInconclusiveReason;
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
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

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly keyColumns: readonly string[];
  readonly includedColumns: readonly string[];
}

function indexKey(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

function hasControlOrInvalid(values: readonly unknown[]): boolean {
  return values.some((item) => !text(item));
}

function readInventory(
  value: IndexOrderInventory,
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
    MigrationIndexColumnOrderDiagnostic,
    { code: 'index-order-inconclusive' }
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

    let reason: IndexOrderInconclusiveReason | undefined;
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
      if (
        !Array.isArray(entry.keyColumns) ||
        entry.keyColumns.length === 0 ||
        hasControlOrInvalid(entry.keyColumns)
      ) {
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
        code: 'index-order-inconclusive',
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
          code: 'index-order-inconclusive',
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

    byKey.set(key, {
      schema: schema!,
      table: table!,
      name: name!,
      keyColumns: [...(entry.keyColumns as readonly string[])],
      includedColumns: [...((entry.includedColumns as readonly string[] | undefined) ?? [])],
    });
  }

  return { byKey, blockedKeys, inconclusive };
}

function sameMultiset(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const counts = new Map<string, number>();
  for (const item of left) counts.set(item, (counts.get(item) ?? 0) + 1);
  for (const item of right) {
    const count = counts.get(item);
    if (!count) return false;
    if (count === 1) counts.delete(item);
    else counts.set(item, count - 1);
  }
  return counts.size === 0;
}

function classifyPrefixLoss(
  beforeKeys: readonly string[],
  afterKeys: readonly string[],
): IndexOrderPrefixChange | undefined {
  const sharedLength = Math.min(beforeKeys.length, afterKeys.length);
  let prefixMatches = true;
  for (let i = 0; i < sharedLength; i++) {
    if (beforeKeys[i] !== afterKeys[i]) {
      prefixMatches = false;
      break;
    }
  }
  if (prefixMatches && afterKeys.length >= beforeKeys.length) return undefined;
  if (prefixMatches && afterKeys.length < beforeKeys.length) return 'shortened';
  if (sameMultiset(beforeKeys, afterKeys)) return 'reordered';
  return 'replaced';
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolveRenames(
  rawRenames: readonly IndexOrderRename[] | undefined,
  beforeKeys: Set<string>,
  afterKeys: Set<string>,
  sources: readonly MigrationSource[],
) {
  const fromTo = new Map<string, { schema: string; table: string; from: string; to: string }>();
  const ambiguous = new Map<
    string,
    Extract<MigrationIndexColumnOrderDiagnostic, { code: 'index-order-inconclusive' }>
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
        code: 'index-order-inconclusive',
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
        code: 'index-order-inconclusive',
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
 * Compares ordered key-column lists for surviving indexes in caller-normalized inventories.
 * Does not execute SQL, inspect query plans or claim a measured performance regression.
 */
export function compareMigrationIndexColumnOrder(input: MigrationIndexColumnOrderInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexColumnOrderDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);

  const diagnostics: MigrationIndexColumnOrderDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'index-order-inventory-incomplete', side, sources });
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
      JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.name ?? '', a.reason]),
      JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.name ?? '', b.reason]),
    ),
  );
  diagnostics.push(...inconclusive);

  if (input.before.complete && input.after.complete) {
    const findings: Extract<
      MigrationIndexColumnOrderDiagnostic,
      { code: 'index-leading-prefix-lost' }
    >[] = [];

    for (const [bKey, bIndex] of before.byKey) {
      if (before.blockedKeys.has(bKey) || renameResult.blockedBefore.has(bKey)) continue;

      const rename = renameResult.fromTo.get(bKey);
      const aKey = rename ? indexKey(rename.schema, rename.table, rename.to) : bKey;
      if (after.blockedKeys.has(aKey) || renameResult.blockedAfter.has(aKey)) continue;

      const aIndex = after.byKey.get(aKey);
      if (!aIndex) continue;

      const change = classifyPrefixLoss(bIndex.keyColumns, aIndex.keyColumns);
      if (!change) continue;

      findings.push({
        code: 'index-leading-prefix-lost',
        schema: bIndex.schema,
        table: bIndex.table,
        name: bIndex.name,
        ...(rename ? { afterName: rename.to } : {}),
        change,
        beforeKeyColumns: bIndex.keyColumns,
        afterKeyColumns: aIndex.keyColumns,
        sources,
      });
    }

    findings.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.schema, a.table, a.name, a.afterName ?? '']),
        JSON.stringify([b.schema, b.table, b.name, b.afterName ?? '']),
      ),
    );
    diagnostics.push(...findings);
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
