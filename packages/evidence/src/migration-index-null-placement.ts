/** Offline comparison of effective NULLS FIRST vs NULLS LAST placement on retained B-tree indexes. */
import type { MigrationSource } from './migration-column-delta.js';

export type IndexSortDirection = 'asc' | 'desc';

export type IndexNullPlacement = 'nulls_first' | 'nulls_last';

export type IndexNullPlacementForm = 'explicit' | 'default';

export interface IndexNullPlacementKey {
  readonly column?: string;
  readonly direction?: IndexSortDirection;
  readonly effectiveNullPlacement?: IndexNullPlacement;
  readonly nullPlacementForm?: IndexNullPlacementForm;
}

export interface IndexNullPlacementDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly method?: string;
  readonly keys?: readonly IndexNullPlacementKey[];
  readonly includedColumns?: readonly string[];
  readonly expressions?: readonly string[];
}

export interface IndexNullPlacementInventory {
  readonly complete: boolean;
  readonly indexes: readonly IndexNullPlacementDefinition[];
}

export interface MigrationIndexNullPlacementInput {
  readonly before: IndexNullPlacementInventory;
  readonly after: IndexNullPlacementInventory;
  readonly sources: readonly MigrationSource[];
}

export type IndexNullPlacementInconclusiveReason =
  | 'expression-key'
  | 'missing-metadata'
  | 'unknown-null-placement'
  | 'unsupported-method'
  | 'ambiguous-identity'
  | 'key-mismatch'
  | 'direction-mismatch';

export interface IndexNullPlacementChange {
  readonly ordinal: number;
  readonly column: string;
  readonly direction: IndexSortDirection;
  readonly beforeNullPlacement: IndexNullPlacement;
  readonly afterNullPlacement: IndexNullPlacement;
}

export type MigrationIndexNullPlacementDiagnostic =
  | {
      readonly code: 'index-null-placement-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly changes: readonly IndexNullPlacementChange[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-null-placement-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-null-placement-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: IndexNullPlacementInconclusiveReason;
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-null-placement-output-truncated';
      readonly omitted: number;
      readonly limit: number;
      readonly sources: readonly MigrationSource[];
    };

const MAX_INDEXES = 10000;
const MAX_KEYS_PER_INDEX = 64;
const MAX_INCLUDED_COLUMNS = 256;
const MAX_DIAGNOSTICS = 1000;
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

function isDirection(value: unknown): value is IndexSortDirection {
  return value === 'asc' || value === 'desc';
}

function isNullPlacement(value: unknown): value is IndexNullPlacement {
  return value === 'nulls_first' || value === 'nulls_last';
}

function isNullPlacementForm(value: unknown): value is IndexNullPlacementForm {
  return value === 'explicit' || value === 'default';
}

function hasControlOrInvalid(values: readonly unknown[]): boolean {
  return values.some((item) => !text(item));
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function indexKey(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

interface NormalizedKey {
  readonly column: string;
  readonly direction: IndexSortDirection;
  readonly effectiveNullPlacement: IndexNullPlacement;
}

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly keys: readonly NormalizedKey[];
}

function readInventory(
  value: IndexNullPlacementInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > MAX_INDEXES
  )
    throw new Error('invalid inventory');

  const byKey = new Map<string, NormalizedIndex>();
  const duplicateKeys = new Set<string>();
  const blockedKeys = new Set<string>();
  const inconclusive: Extract<
    MigrationIndexNullPlacementDiagnostic,
    { code: 'index-null-placement-inconclusive' }
  >[] = [];

  for (const entry of value.indexes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid index');

    if (
      entry.keys !== undefined &&
      Array.isArray(entry.keys) &&
      entry.keys.length > MAX_KEYS_PER_INDEX
    )
      throw new Error('invalid keys');
    if (
      entry.includedColumns !== undefined &&
      Array.isArray(entry.includedColumns) &&
      entry.includedColumns.length > MAX_INCLUDED_COLUMNS
    )
      throw new Error('invalid includedColumns');
    if (
      entry.expressions !== undefined &&
      Array.isArray(entry.expressions) &&
      entry.expressions.length > MAX_KEYS_PER_INDEX
    )
      throw new Error('invalid expressions');

    const schema = text(entry.schema) ? entry.schema : undefined;
    const table = text(entry.table) ? entry.table : undefined;
    const name = text(entry.name) ? entry.name : undefined;
    const context = {
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      ...(name ? { name } : {}),
    };

    let reason: IndexNullPlacementInconclusiveReason | undefined;
    let normalizedKeys: NormalizedKey[] | undefined;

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
      if (!text(entry.method)) {
        reason = 'missing-metadata';
      } else if (entry.method !== 'btree') {
        reason = 'unsupported-method';
      }
    }

    if (!reason) {
      if (
        entry.includedColumns !== undefined &&
        (!Array.isArray(entry.includedColumns) || hasControlOrInvalid(entry.includedColumns))
      ) {
        reason = 'missing-metadata';
      } else if (!Array.isArray(entry.keys) || entry.keys.length === 0) {
        reason = 'missing-metadata';
      } else {
        normalizedKeys = [];
        for (const item of entry.keys) {
          if (!item || typeof item !== 'object' || Array.isArray(item))
            throw new Error('invalid key');
          if (
            !text(item.column) ||
            !isDirection(item.direction) ||
            (item.nullPlacementForm !== undefined && !isNullPlacementForm(item.nullPlacementForm))
          ) {
            reason = 'missing-metadata';
            break;
          }
          if (!isNullPlacement(item.effectiveNullPlacement)) {
            reason = 'unknown-null-placement';
            break;
          }
          normalizedKeys.push({
            column: item.column,
            direction: item.direction,
            effectiveNullPlacement: item.effectiveNullPlacement,
          });
        }
      }
    }

    if (reason) {
      if (schema && table && name) blockedKeys.add(indexKey(schema, table, name));
      inconclusive.push({
        code: 'index-null-placement-inconclusive',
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
          code: 'index-null-placement-inconclusive',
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
      keys: normalizedKeys!,
    });
  }

  return { byKey, blockedKeys, inconclusive };
}

/**
 * Compares effective NULLS FIRST vs NULLS LAST placement across retained B-tree indexes.
 * Requires matching schema, table, index name, ordered key columns and sort directions.
 * Does not execute SQL, guess engine defaults, inspect query plans or predict performance.
 */
export function compareMigrationIndexNullPlacement(input: MigrationIndexNullPlacementInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexNullPlacementDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);

  const diagnostics: MigrationIndexNullPlacementDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'index-null-placement-inventory-incomplete', side, sources });
  }

  const inconclusive: Extract<
    MigrationIndexNullPlacementDiagnostic,
    { code: 'index-null-placement-inconclusive' }
  >[] = [...before.inconclusive, ...after.inconclusive];

  const findings: Extract<
    MigrationIndexNullPlacementDiagnostic,
    { code: 'index-null-placement-changed' }
  >[] = [];

  if (input.before.complete && input.after.complete) {
    for (const [key, bIndex] of before.byKey) {
      if (before.blockedKeys.has(key) || after.blockedKeys.has(key)) continue;

      const aIndex = after.byKey.get(key);
      if (!aIndex) continue;

      if (
        bIndex.keys.length !== aIndex.keys.length ||
        bIndex.keys.some((bKey, idx) => bKey.column !== aIndex.keys[idx]!.column)
      ) {
        inconclusive.push({
          code: 'index-null-placement-inconclusive',
          side: 'both',
          reason: 'key-mismatch',
          schema: bIndex.schema,
          table: bIndex.table,
          name: bIndex.name,
          sources,
        });
        continue;
      }

      if (bIndex.keys.some((bKey, idx) => bKey.direction !== aIndex.keys[idx]!.direction)) {
        inconclusive.push({
          code: 'index-null-placement-inconclusive',
          side: 'both',
          reason: 'direction-mismatch',
          schema: bIndex.schema,
          table: bIndex.table,
          name: bIndex.name,
          sources,
        });
        continue;
      }

      const changes: IndexNullPlacementChange[] = [];
      for (let i = 0; i < bIndex.keys.length; i++) {
        const bKey = bIndex.keys[i]!;
        const aKey = aIndex.keys[i]!;
        if (bKey.effectiveNullPlacement !== aKey.effectiveNullPlacement) {
          changes.push({
            ordinal: i + 1,
            column: bKey.column,
            direction: bKey.direction,
            beforeNullPlacement: bKey.effectiveNullPlacement,
            afterNullPlacement: aKey.effectiveNullPlacement,
          });
        }
      }

      if (changes.length > 0) {
        findings.push({
          code: 'index-null-placement-changed',
          schema: bIndex.schema,
          table: bIndex.table,
          name: bIndex.name,
          changes,
          sources,
        });
      }
    }
  }

  inconclusive.sort((a, b) =>
    compareStrings(
      JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.name ?? '', a.reason]),
      JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.name ?? '', b.reason]),
    ),
  );
  findings.sort((a, b) =>
    compareStrings(
      JSON.stringify([a.schema, a.table, a.name]),
      JSON.stringify([b.schema, b.table, b.name]),
    ),
  );
  diagnostics.push(...inconclusive, ...findings);

  const bounded =
    diagnostics.length > MAX_DIAGNOSTICS
      ? [
          ...diagnostics.slice(0, MAX_DIAGNOSTICS - 1),
          {
            code: 'index-null-placement-output-truncated' as const,
            omitted: diagnostics.length - (MAX_DIAGNOSTICS - 1),
            limit: MAX_DIAGNOSTICS,
            sources,
          },
        ]
      : diagnostics;

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics: bounded,
  };
}
