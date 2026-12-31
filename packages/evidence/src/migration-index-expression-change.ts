/** Offline comparison of caller-normalized expression index key computations. */
import type { MigrationSource } from './migration-column-delta.js';

export type IndexExpressionKeyKind = 'column' | 'expression';

export interface IndexExpressionKey {
  readonly ordinal?: number;
  readonly kind?: IndexExpressionKeyKind;
  /** Stable identifier for a column key, never raw SQL. */
  readonly column?: string;
  /** Explicit opaque expression identity supplied by the caller's normalizer, never raw SQL. */
  readonly expressionId?: string;
  /** Optional column dependency identifiers referenced by an expression key. */
  readonly dependsOn?: readonly string[];
}

export interface IndexExpressionDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly method?: string;
  readonly keys?: readonly IndexExpressionKey[];
  /** Optional migration coordinate for this index definition. */
  readonly source?: MigrationSource;
}

export interface IndexExpressionInventory {
  readonly complete: boolean;
  readonly normalizationVersion?: string;
  readonly indexes: readonly IndexExpressionDefinition[];
}

export interface MigrationIndexExpressionChangeInput {
  readonly before: IndexExpressionInventory;
  readonly after: IndexExpressionInventory;
  readonly sources: readonly MigrationSource[];
}

export type IndexExpressionInconclusiveReason =
  | 'missing-metadata'
  | 'invalid-expression-id'
  | 'ambiguous-identity'
  | 'duplicate-ordinal'
  | 'normalization-version-mismatch';

export interface IndexExpressionKeySummary {
  readonly ordinal: number;
  readonly kind: IndexExpressionKeyKind;
  readonly id: string;
}

export type MigrationIndexExpressionChangeDiagnostic =
  | {
      readonly code: 'index-expression-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly ordinal: number;
      readonly beforeExpressionId: string;
      readonly afterExpressionId: string;
      readonly keyCount: number;
      readonly sameColumnDependencies: boolean;
      readonly sources: readonly MigrationSource[];
      readonly beforeSource?: MigrationSource;
      readonly afterSource?: MigrationSource;
    }
  | {
      readonly code: 'index-key-reordered';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeKeys: readonly IndexExpressionKeySummary[];
      readonly afterKeys: readonly IndexExpressionKeySummary[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-method-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeMethod: string;
      readonly afterMethod: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-dropped';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-key-kind-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly ordinal: number;
      readonly beforeKind: IndexExpressionKeyKind;
      readonly afterKind: IndexExpressionKeyKind;
      readonly beforeId: string;
      readonly afterId: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-expression-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-expression-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: IndexExpressionInconclusiveReason;
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly ordinal?: number;
      readonly beforeVersion?: string;
      readonly afterVersion?: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_KEYS = 64;
const MAX_DEPENDS_ON = 64;
const MAX_SOURCES = 100;
const VERSION = '1.0.0';

const EXPRESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const COLUMN_ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const NORMALIZATION_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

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

function stableId(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function normalizeSource(source: MigrationSource): MigrationSource {
  if (
    !source ||
    !text(source.path, 512) ||
    !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
    source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
    !Number.isSafeInteger(source.line) ||
    source.line < 1
  ) {
    throw new Error('invalid source');
  }
  return { path: source.path, line: source.line };
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid sources');
  const sources = Array.from(value, normalizeSource).sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line,
  );
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

function indexKey(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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

interface NormalizedKey {
  readonly ordinal: number;
  readonly kind: IndexExpressionKeyKind;
  readonly id: string;
  readonly dependsOn: readonly string[];
}

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly method?: string;
  readonly keys: readonly NormalizedKey[];
  readonly byOrdinal: ReadonlyMap<number, NormalizedKey>;
  readonly source?: MigrationSource;
}

function readInventory(
  value: IndexExpressionInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }

  const byKey = new Map<string, NormalizedIndex>();
  const duplicateKeys = new Set<string>();
  const blockedKeys = new Set<string>();
  const inconclusive: Extract<
    MigrationIndexExpressionChangeDiagnostic,
    { code: 'index-expression-inconclusive' }
  >[] = [];

  const normalizationVersion = stableId(value.normalizationVersion, NORMALIZATION_VERSION_PATTERN)
    ? value.normalizationVersion
    : undefined;
  if (!normalizationVersion) {
    inconclusive.push({
      code: 'index-expression-inconclusive',
      side,
      reason: 'missing-metadata',
      sources,
    });
  }

  for (const entry of value.indexes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid index');
    }

    const entrySource = entry.source !== undefined ? normalizeSource(entry.source) : undefined;
    const schema = text(entry.schema) ? entry.schema : undefined;
    const table = text(entry.table) ? entry.table : undefined;
    const name = text(entry.name) ? entry.name : undefined;
    const method =
      entry.method === undefined
        ? undefined
        : stableId(entry.method, COLUMN_ID_PATTERN)
          ? entry.method
          : undefined;
    const context = {
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      ...(name ? { name } : {}),
    };

    const blockAndReport = (reason: IndexExpressionInconclusiveReason, ordinal?: number): void => {
      if (schema && table && name) blockedKeys.add(indexKey(schema, table, name));
      inconclusive.push({
        code: 'index-expression-inconclusive',
        side,
        reason,
        ...context,
        ...(ordinal !== undefined ? { ordinal } : {}),
        sources,
      });
    };

    if (!schema || !table || !name) {
      blockAndReport('missing-metadata');
      continue;
    }

    if (entry.method !== undefined && !method) {
      blockAndReport('missing-metadata');
      continue;
    }

    if (!Array.isArray(entry.keys) || entry.keys.length === 0 || entry.keys.length > MAX_KEYS) {
      blockAndReport('missing-metadata');
      continue;
    }

    const byOrdinal = new Map<number, NormalizedKey>();
    const duplicateOrdinals = new Set<number>();
    let entryInvalid = false;

    for (const rawKey of entry.keys) {
      if (!rawKey || typeof rawKey !== 'object' || Array.isArray(rawKey)) {
        blockAndReport('missing-metadata');
        entryInvalid = true;
        break;
      }

      const ordinal =
        typeof rawKey.ordinal === 'number' &&
        Number.isSafeInteger(rawKey.ordinal) &&
        rawKey.ordinal >= 1 &&
        rawKey.ordinal <= LIMIT
          ? rawKey.ordinal
          : undefined;
      if (ordinal === undefined) {
        blockAndReport('missing-metadata');
        entryInvalid = true;
        break;
      }

      if (byOrdinal.has(ordinal) || duplicateOrdinals.has(ordinal)) {
        duplicateOrdinals.add(ordinal);
        blockAndReport('duplicate-ordinal', ordinal);
        entryInvalid = true;
        continue;
      }

      if (rawKey.kind === 'column') {
        if (!stableId(rawKey.column, COLUMN_ID_PATTERN)) {
          blockAndReport('missing-metadata', ordinal);
          entryInvalid = true;
          continue;
        }
        byOrdinal.set(ordinal, {
          ordinal,
          kind: 'column',
          id: rawKey.column,
          dependsOn: [],
        });
      } else if (rawKey.kind === 'expression') {
        if (!stableId(rawKey.expressionId, EXPRESSION_ID_PATTERN)) {
          blockAndReport('invalid-expression-id', ordinal);
          entryInvalid = true;
          continue;
        }
        if (rawKey.dependsOn !== undefined) {
          if (
            !Array.isArray(rawKey.dependsOn) ||
            rawKey.dependsOn.length > MAX_DEPENDS_ON ||
            rawKey.dependsOn.some((dep: unknown) => !stableId(dep, COLUMN_ID_PATTERN))
          ) {
            blockAndReport('missing-metadata', ordinal);
            entryInvalid = true;
            continue;
          }
        }
        byOrdinal.set(ordinal, {
          ordinal,
          kind: 'expression',
          id: rawKey.expressionId,
          dependsOn: rawKey.dependsOn ? [...rawKey.dependsOn] : [],
        });
      } else {
        blockAndReport('missing-metadata', ordinal);
        entryInvalid = true;
        continue;
      }
    }

    if (entryInvalid) continue;

    const key = indexKey(schema, table, name);
    if (byKey.has(key) || duplicateKeys.has(key)) {
      byKey.delete(key);
      blockedKeys.add(key);
      if (!duplicateKeys.has(key)) {
        duplicateKeys.add(key);
        inconclusive.push({
          code: 'index-expression-inconclusive',
          side,
          reason: 'ambiguous-identity',
          schema,
          table,
          name,
          sources,
        });
      }
      continue;
    }

    const keys = [...byOrdinal.values()].sort((a, b) => a.ordinal - b.ordinal);
    byKey.set(key, {
      schema,
      table,
      name,
      ...(method ? { method } : {}),
      keys,
      byOrdinal,
      ...(entrySource ? { source: entrySource } : {}),
    });
  }

  return { normalizationVersion, byKey, blockedKeys, inconclusive };
}

function keyIdentity(key: NormalizedKey): string {
  return JSON.stringify([key.kind, key.id]);
}

function isPureReordering(
  beforeKeys: readonly NormalizedKey[],
  afterKeys: readonly NormalizedKey[],
): boolean {
  if (beforeKeys.length !== afterKeys.length) return false;
  let sameOrder = true;
  for (let i = 0; i < beforeKeys.length; i++) {
    const b = beforeKeys[i]!;
    const a = afterKeys[i]!;
    if (b.ordinal !== a.ordinal || b.kind !== a.kind || b.id !== a.id) {
      sameOrder = false;
      break;
    }
  }
  if (sameOrder) return false;
  return sameMultiset(beforeKeys.map(keyIdentity), afterKeys.map(keyIdentity));
}

function summarizeKeys(keys: readonly NormalizedKey[]): readonly IndexExpressionKeySummary[] {
  return keys.map((key) => ({
    ordinal: key.ordinal,
    kind: key.kind,
    id: key.id,
  }));
}

/**
 * Compares explicit caller-normalized expression identities for surviving indexes.
 * Does not parse SQL, execute expressions, connect to a database or prove a query plan regression.
 */
export function compareMigrationIndexExpressionChanges(
  input: MigrationIndexExpressionChangeInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexExpressionChangeDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);

  const diagnostics: MigrationIndexExpressionChangeDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'index-expression-inventory-incomplete', side, sources });
  }

  const versionMismatch =
    before.normalizationVersion !== undefined &&
    after.normalizationVersion !== undefined &&
    before.normalizationVersion !== after.normalizationVersion;

  const inconclusive: Extract<
    MigrationIndexExpressionChangeDiagnostic,
    { code: 'index-expression-inconclusive' }
  >[] = [...before.inconclusive, ...after.inconclusive];

  if (versionMismatch) {
    inconclusive.push({
      code: 'index-expression-inconclusive',
      side: 'both',
      reason: 'normalization-version-mismatch',
      beforeVersion: before.normalizationVersion!,
      afterVersion: after.normalizationVersion!,
      sources,
    });
  }

  inconclusive.sort((a, b) =>
    compareStrings(
      JSON.stringify([
        a.side,
        a.schema ?? '',
        a.table ?? '',
        a.name ?? '',
        a.ordinal ?? 0,
        a.reason,
      ]),
      JSON.stringify([
        b.side,
        b.schema ?? '',
        b.table ?? '',
        b.name ?? '',
        b.ordinal ?? 0,
        b.reason,
      ]),
    ),
  );
  diagnostics.push(...inconclusive);

  if (
    input.before.complete &&
    input.after.complete &&
    before.normalizationVersion !== undefined &&
    after.normalizationVersion !== undefined &&
    !versionMismatch
  ) {
    const findings: Exclude<
      MigrationIndexExpressionChangeDiagnostic,
      {
        code: 'index-expression-inventory-incomplete' | 'index-expression-inconclusive';
      }
    >[] = [];

    for (const [bKey, bIndex] of before.byKey) {
      if (before.blockedKeys.has(bKey) || after.blockedKeys.has(bKey)) continue;

      const aIndex = after.byKey.get(bKey);
      if (!aIndex) {
        findings.push({
          code: 'index-dropped',
          schema: bIndex.schema,
          table: bIndex.table,
          name: bIndex.name,
          sources,
        });
        continue;
      }

      if (
        bIndex.method !== undefined &&
        aIndex.method !== undefined &&
        bIndex.method !== aIndex.method
      ) {
        findings.push({
          code: 'index-method-changed',
          schema: bIndex.schema,
          table: bIndex.table,
          name: bIndex.name,
          beforeMethod: bIndex.method,
          afterMethod: aIndex.method,
          sources,
        });
      }

      if (isPureReordering(bIndex.keys, aIndex.keys)) {
        findings.push({
          code: 'index-key-reordered',
          schema: bIndex.schema,
          table: bIndex.table,
          name: bIndex.name,
          beforeKeys: summarizeKeys(bIndex.keys),
          afterKeys: summarizeKeys(aIndex.keys),
          sources,
        });
        continue;
      }

      for (const bEntry of bIndex.keys) {
        const aEntry = aIndex.byOrdinal.get(bEntry.ordinal);
        if (!aEntry) continue;

        if (bEntry.kind !== aEntry.kind) {
          findings.push({
            code: 'index-key-kind-changed',
            schema: bIndex.schema,
            table: bIndex.table,
            name: bIndex.name,
            ordinal: bEntry.ordinal,
            beforeKind: bEntry.kind,
            afterKind: aEntry.kind,
            beforeId: bEntry.id,
            afterId: aEntry.id,
            sources,
          });
          continue;
        }

        if (
          bEntry.kind === 'expression' &&
          aEntry.kind === 'expression' &&
          bEntry.id !== aEntry.id
        ) {
          findings.push({
            code: 'index-expression-changed',
            schema: bIndex.schema,
            table: bIndex.table,
            name: bIndex.name,
            ordinal: bEntry.ordinal,
            beforeExpressionId: bEntry.id,
            afterExpressionId: aEntry.id,
            keyCount: aIndex.keys.length,
            sameColumnDependencies: sameMultiset(bEntry.dependsOn, aEntry.dependsOn),
            sources,
            ...(bIndex.source ? { beforeSource: bIndex.source } : {}),
            ...(aIndex.source ? { afterSource: aIndex.source } : {}),
          });
        }
      }
    }

    findings.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.schema, a.table, a.name, 'ordinal' in a ? a.ordinal : 0, a.code]),
        JSON.stringify([b.schema, b.table, b.name, 'ordinal' in b ? b.ordinal : 0, b.code]),
      ),
    );
    diagnostics.push(...findings);
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
