/** Offline comparison of effective collation per ordered text key on retained normalized indexes. */
import type { MigrationSource } from './migration-column-delta.js';

export type IndexKeyCollationOrigin = 'explicit' | 'column' | 'default' | 'unknown';

export interface KnownIndexKeyCollation {
  readonly name: string;
  readonly origin: Exclude<IndexKeyCollationOrigin, 'unknown'>;
}

export interface IndexCollationKey {
  readonly column?: string;
  /** True (default when omitted) for text keys subject to collation comparison; false for non-text keys kept for positional alignment. */
  readonly isText?: boolean;
  /** Caller-resolved effective collation identifier; null or omitted inherits defaultCollation if present, otherwise remains unknown. */
  readonly collation?: string | null;
  /** Optional origin describing how the caller resolved the collation. */
  readonly origin?: IndexKeyCollationOrigin;
}

export interface IndexCollationDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly keys?: readonly IndexCollationKey[];
  readonly includedColumns?: readonly string[];
  readonly expressions?: readonly string[];
}

export interface IndexCollationInventory {
  readonly complete: boolean;
  /** Optional caller-resolved default collation used for text keys whose collation is null or omitted (unless origin is 'unknown'). */
  readonly defaultCollation?: string | null;
  readonly indexes: readonly IndexCollationDefinition[];
}

export interface IndexCollationRename {
  readonly schema: string;
  readonly table: string;
  readonly from: string;
  readonly to: string;
}

export interface MigrationIndexCollationDriftInput {
  readonly before: IndexCollationInventory;
  readonly after: IndexCollationInventory;
  readonly renames?: readonly IndexCollationRename[];
  readonly sources: readonly MigrationSource[];
}

export type IndexCollationInconclusiveReason =
  | 'expression-key'
  | 'missing-metadata'
  | 'ambiguous-identity'
  | 'ambiguous-rename'
  | 'key-order-changed'
  | 'ambiguous-alignment'
  | 'unknown-collation';

export type MigrationIndexCollationDriftDiagnostic =
  | {
      readonly code: 'index-key-collation-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly afterName?: string;
      readonly position: number;
      readonly column: string;
      readonly before: KnownIndexKeyCollation;
      readonly after: KnownIndexKeyCollation;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-collation-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-collation-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: IndexCollationInconclusiveReason;
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly afterName?: string;
      readonly position?: number;
      readonly column?: string;
      readonly before?: KnownIndexKeyCollation;
      readonly after?: KnownIndexKeyCollation;
      readonly sources: readonly MigrationSource[];
    };

type ResolvedCollation =
  | {
      readonly kind: 'known';
      readonly name: string;
      readonly origin: Exclude<IndexKeyCollationOrigin, 'unknown'>;
    }
  | { readonly kind: 'unknown' };

interface NormalizedKey {
  readonly column: string;
  readonly isText: boolean;
  readonly collation: ResolvedCollation;
}

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly keys: readonly NormalizedKey[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const VALID_ORIGINS = new Set<string>(['explicit', 'column', 'default', 'unknown']);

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

function indexKey(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

function hasControlOrInvalid(values: readonly unknown[]): boolean {
  return values.some((item) => !text(item));
}

function optionalCollation(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (!text(value)) return undefined;
  return value;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function readInventory(
  value: IndexCollationInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');

  const defaultCollation = optionalCollation(value.defaultCollation);
  if (defaultCollation === undefined) throw new Error('invalid inventory');

  const byKey = new Map<string, NormalizedIndex>();
  const duplicateKeys = new Set<string>();
  const blockedKeys = new Set<string>();
  const inconclusive: Extract<
    MigrationIndexCollationDriftDiagnostic,
    { code: 'index-collation-inconclusive' }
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

    let reason: IndexCollationInconclusiveReason | undefined;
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
      if (!Array.isArray(entry.keys) || entry.keys.length === 0) {
        reason = 'missing-metadata';
      } else if (
        entry.includedColumns !== undefined &&
        (!Array.isArray(entry.includedColumns) || hasControlOrInvalid(entry.includedColumns))
      ) {
        reason = 'missing-metadata';
      }
    }

    const normalizedKeys: NormalizedKey[] = [];
    if (!reason) {
      for (const rawKey of entry.keys!) {
        if (!rawKey || typeof rawKey !== 'object' || Array.isArray(rawKey)) {
          reason = 'missing-metadata';
          break;
        }
        if (!text(rawKey.column)) {
          reason = 'missing-metadata';
          break;
        }
        if (rawKey.isText !== undefined && typeof rawKey.isText !== 'boolean') {
          reason = 'missing-metadata';
          break;
        }
        if (rawKey.origin !== undefined && !VALID_ORIGINS.has(rawKey.origin)) {
          reason = 'missing-metadata';
          break;
        }
        const rawCollation = optionalCollation(rawKey.collation);
        if (rawCollation === undefined) {
          reason = 'missing-metadata';
          break;
        }

        const isText = rawKey.isText ?? true;
        let collation: ResolvedCollation;
        if (!isText || rawKey.origin === 'unknown') {
          collation = { kind: 'unknown' };
        } else if (rawCollation !== null) {
          collation = {
            kind: 'known',
            name: rawCollation,
            origin: rawKey.origin ?? 'explicit',
          };
        } else if (defaultCollation !== null) {
          collation = { kind: 'known', name: defaultCollation, origin: 'default' };
        } else {
          collation = { kind: 'unknown' };
        }

        normalizedKeys.push({ column: rawKey.column, isText, collation });
      }
    }

    if (reason) {
      if (schema && table && name) blockedKeys.add(indexKey(schema, table, name));
      inconclusive.push({
        code: 'index-collation-inconclusive',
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
          code: 'index-collation-inconclusive',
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
      keys: normalizedKeys,
    });
  }

  return { byKey, blockedKeys, inconclusive };
}

function resolveRenames(
  rawRenames: readonly IndexCollationRename[] | undefined,
  beforeKeys: Set<string>,
  afterKeys: Set<string>,
  sources: readonly MigrationSource[],
) {
  const fromTo = new Map<string, { schema: string; table: string; from: string; to: string }>();
  const ambiguous = new Map<
    string,
    Extract<MigrationIndexCollationDriftDiagnostic, { code: 'index-collation-inconclusive' }>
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
        code: 'index-collation-inconclusive',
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
        code: 'index-collation-inconclusive',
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

function sameOrderedKeyIdentity(
  beforeKeys: readonly NormalizedKey[],
  afterKeys: readonly NormalizedKey[],
): boolean {
  if (beforeKeys.length !== afterKeys.length) return false;
  for (let i = 0; i < beforeKeys.length; i++) {
    if (beforeKeys[i]!.column !== afterKeys[i]!.column) return false;
  }
  return true;
}

/**
 * Compares caller-resolved effective collations per ordered text key on retained normalized indexes.
 * Does not connect to a database, look up locales, parse SQL or claim index corruption.
 */
export function compareMigrationIndexCollationDrift(input: MigrationIndexCollationDriftInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexCollationDriftDiagnostic[];
} {
  if (!input || typeof input !== 'object' || !Array.isArray(input.sources))
    throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);

  const diagnostics: MigrationIndexCollationDriftDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'index-collation-inventory-incomplete', side, sources });
  }

  const renameResult = resolveRenames(
    input.renames,
    new Set([...before.byKey.keys(), ...before.blockedKeys]),
    new Set([...after.byKey.keys(), ...after.blockedKeys]),
    sources,
  );

  const inconclusive: Extract<
    MigrationIndexCollationDriftDiagnostic,
    { code: 'index-collation-inconclusive' }
  >[] = [...before.inconclusive, ...after.inconclusive, ...renameResult.ambiguous.values()];

  const findings: Extract<
    MigrationIndexCollationDriftDiagnostic,
    { code: 'index-key-collation-changed' }
  >[] = [];

  if (input.before.complete && input.after.complete) {
    for (const [bKey, bIndex] of before.byKey) {
      if (before.blockedKeys.has(bKey) || renameResult.blockedBefore.has(bKey)) continue;

      const rename = renameResult.fromTo.get(bKey);
      const aKey = rename ? indexKey(rename.schema, rename.table, rename.to) : bKey;
      if (after.blockedKeys.has(aKey) || renameResult.blockedAfter.has(aKey)) continue;

      const aIndex = after.byKey.get(aKey);
      if (!aIndex) continue;

      const baseContext = {
        schema: bIndex.schema,
        table: bIndex.table,
        name: bIndex.name,
        ...(rename ? { afterName: rename.to } : {}),
      };

      if (!sameOrderedKeyIdentity(bIndex.keys, aIndex.keys)) {
        inconclusive.push({
          code: 'index-collation-inconclusive',
          side: 'both',
          reason: 'key-order-changed',
          ...baseContext,
          sources,
        });
        continue;
      }

      for (let i = 0; i < bIndex.keys.length; i++) {
        const bCol = bIndex.keys[i]!;
        const aCol = aIndex.keys[i]!;

        if (bCol.isText !== aCol.isText) {
          inconclusive.push({
            code: 'index-collation-inconclusive',
            side: 'both',
            reason: 'ambiguous-alignment',
            ...baseContext,
            position: i,
            column: bCol.column,
            sources,
          });
          continue;
        }

        if (!bCol.isText) continue;

        const prev = bCol.collation;
        const next = aCol.collation;

        if (prev.kind === 'unknown' || next.kind === 'unknown') {
          const side =
            prev.kind === 'unknown' && next.kind === 'unknown'
              ? 'both'
              : prev.kind === 'unknown'
                ? 'before'
                : 'after';
          inconclusive.push({
            code: 'index-collation-inconclusive',
            side,
            reason: 'unknown-collation',
            ...baseContext,
            position: i,
            column: bCol.column,
            ...(prev.kind === 'known' ? { before: { name: prev.name, origin: prev.origin } } : {}),
            ...(next.kind === 'known' ? { after: { name: next.name, origin: next.origin } } : {}),
            sources,
          });
        } else if (prev.name !== next.name) {
          findings.push({
            code: 'index-key-collation-changed',
            ...baseContext,
            position: i,
            column: bCol.column,
            before: { name: prev.name, origin: prev.origin },
            after: { name: next.name, origin: next.origin },
            sources,
          });
        }
      }
    }
  }

  inconclusive.sort((a, b) =>
    compareStrings(
      JSON.stringify([
        a.side,
        a.schema ?? '',
        a.table ?? '',
        a.name ?? '',
        a.afterName ?? '',
        a.reason,
        a.position ?? -1,
        a.column ?? '',
      ]),
      JSON.stringify([
        b.side,
        b.schema ?? '',
        b.table ?? '',
        b.name ?? '',
        b.afterName ?? '',
        b.reason,
        b.position ?? -1,
        b.column ?? '',
      ]),
    ),
  );
  findings.sort((a, b) =>
    compareStrings(
      JSON.stringify([a.schema, a.table, a.name, a.afterName ?? '', a.position, a.column]),
      JSON.stringify([b.schema, b.table, b.name, b.afterName ?? '', b.position, b.column]),
    ),
  );

  diagnostics.push(...inconclusive, ...findings);

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
