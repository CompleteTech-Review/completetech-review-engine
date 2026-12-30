/** Offline comparison of uniqueness changes on caller-normalized retained standalone indexes. */
import type { MigrationSource } from './migration-column-delta.js';

export interface IndexUniquenessDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  /** Caller-normalized ordered key definitions (never echoed in diagnostics). */
  readonly keyDefinitions?: readonly string[];
  /** Optional caller-normalized partial index predicate identity (never echoed in diagnostics). */
  readonly predicate?: string | null;
  /** Explicit uniqueness flag; only true -> false is reported as lost uniqueness. */
  readonly unique?: boolean;
  /** Whether the index is backed by a constraint handled elsewhere. */
  readonly constraintBacked?: boolean;
  /** Optional PostgreSQL pg_index.indisvalid flag; false is excluded here. */
  readonly valid?: boolean;
  /** Source location for this index definition on its inventory side. */
  readonly source?: MigrationSource;
}

export interface IndexUniquenessInventory {
  readonly complete: boolean;
  readonly indexes: readonly IndexUniquenessDefinition[];
}

export interface MigrationIndexUniquenessInput {
  readonly before: IndexUniquenessInventory;
  readonly after: IndexUniquenessInventory;
}

export type IndexUniquenessInconclusiveReason = 'missing-metadata' | 'ambiguous-duplicate';

export type MigrationIndexUniquenessDiagnostic =
  | {
      readonly code: 'index-uniqueness-lost';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeSource: MigrationSource;
      readonly afterSource: MigrationSource;
    }
  | {
      readonly code: 'index-uniqueness-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
    }
  | {
      readonly code: 'index-uniqueness-inconclusive';
      readonly side: 'before' | 'after';
      readonly reason: IndexUniquenessInconclusiveReason;
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly source?: MigrationSource;
    };

const LIMIT = 10000;
const MAX_KEY_DEFINITIONS = 64;
const MAX_PREDICATE_LENGTH = 1024;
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

function validSource(value: unknown): MigrationSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as { path?: unknown; line?: unknown };
  if (
    !text(candidate.path, 512) ||
    !/^[A-Za-z0-9_./-]+$/.test(candidate.path) ||
    candidate.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
    !Number.isSafeInteger(candidate.line) ||
    (candidate.line as number) < 1
  ) {
    return undefined;
  }
  return { path: candidate.path, line: candidate.line as number };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly keySignature: string;
  readonly predicateSignature: string;
  readonly unique: boolean;
  readonly constraintBacked: boolean;
  readonly valid: boolean;
  readonly source: MigrationSource;
}

interface UnresolvedScope {
  hasGlobal: boolean;
  readonly schemas: Set<string>;
  readonly tables: Set<string>;
  readonly names: Set<string>;
  readonly schemaTables: Set<string>;
  readonly schemaNames: Set<string>;
  readonly tableNames: Set<string>;
}

function createUnresolvedScope(): UnresolvedScope {
  return {
    hasGlobal: false,
    schemas: new Set(),
    tables: new Set(),
    names: new Set(),
    schemaTables: new Set(),
    schemaNames: new Set(),
    tableNames: new Set(),
  };
}

function recordUnresolved(
  scope: UnresolvedScope,
  schema: string | undefined,
  table: string | undefined,
  name: string | undefined,
): void {
  if (schema && table) {
    scope.schemaTables.add(JSON.stringify([schema, table]));
  } else if (schema && name) {
    scope.schemaNames.add(JSON.stringify([schema, name]));
  } else if (table && name) {
    scope.tableNames.add(JSON.stringify([table, name]));
  } else if (schema) {
    scope.schemas.add(schema);
  } else if (table) {
    scope.tables.add(table);
  } else if (name) {
    scope.names.add(name);
  } else {
    scope.hasGlobal = true;
  }
}

function matchesUnresolved(scope: UnresolvedScope, item: NormalizedIndex): boolean {
  return (
    scope.hasGlobal ||
    scope.schemas.has(item.schema) ||
    scope.tables.has(item.table) ||
    scope.names.has(item.name) ||
    scope.schemaTables.has(JSON.stringify([item.schema, item.table])) ||
    scope.schemaNames.has(JSON.stringify([item.schema, item.name])) ||
    scope.tableNames.has(JSON.stringify([item.table, item.name]))
  );
}

function identityKey(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

function sourceKey(source: MigrationSource | undefined): string {
  return source ? JSON.stringify([source.path, source.line]) : '';
}

function entrySignature(item: {
  readonly keySignature: string;
  readonly predicateSignature: string;
  readonly unique: boolean;
  readonly constraintBacked: boolean;
  readonly valid: boolean;
  readonly source: MigrationSource;
}): string {
  return JSON.stringify([
    item.keySignature,
    item.predicateSignature,
    item.unique,
    item.constraintBacked,
    item.valid,
    item.source.path,
    item.source.line,
  ]);
}

function processInventory(value: IndexUniquenessInventory, side: 'before' | 'after') {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }

  const entries = new Map<string, NormalizedIndex>();
  const signatures = new Map<string, string>();
  const sourceById = new Map<string, MigrationSource | undefined>();
  const blockedIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  const missingMetaIds = new Set<string>();
  const unresolved = createUnresolvedScope();
  const unresolvedDiagnostics: Extract<
    MigrationIndexUniquenessDiagnostic,
    { code: 'index-uniqueness-inconclusive' }
  >[] = [];
  const metaById = new Map<
    string,
    { readonly schema: string; readonly table: string; readonly name: string }
  >();

  for (const entry of value.indexes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid index');
    }

    const schema = text(entry.schema) ? entry.schema : undefined;
    const table = text(entry.table) ? entry.table : undefined;
    const name = text(entry.name) ? entry.name : undefined;
    const source = validSource(entry.source);

    if (!schema || !table || !name) {
      recordUnresolved(unresolved, schema, table, name);
      unresolvedDiagnostics.push({
        code: 'index-uniqueness-inconclusive',
        side,
        reason: 'missing-metadata',
        ...(schema ? { schema } : {}),
        ...(table ? { table } : {}),
        ...(name ? { name } : {}),
        ...(source ? { source } : {}),
      });
      continue;
    }

    const id = identityKey(schema, table, name);
    metaById.set(id, { schema, table, name });

    if (!sourceById.has(id)) {
      sourceById.set(id, source);
    } else if (sourceKey(sourceById.get(id)) !== sourceKey(source)) {
      sourceById.set(id, undefined);
    }

    const validKeys =
      Array.isArray(entry.keyDefinitions) &&
      entry.keyDefinitions.length > 0 &&
      entry.keyDefinitions.length <= MAX_KEY_DEFINITIONS &&
      entry.keyDefinitions.every((item: unknown) => text(item));

    const validPredicate =
      entry.predicate === undefined ||
      entry.predicate === null ||
      text(entry.predicate, MAX_PREDICATE_LENGTH);

    const validUnique = typeof entry.unique === 'boolean';
    const validConstraintBacked =
      entry.constraintBacked === undefined || typeof entry.constraintBacked === 'boolean';
    const validFlag = entry.valid === undefined || typeof entry.valid === 'boolean';

    if (
      !source ||
      !validKeys ||
      !validPredicate ||
      !validUnique ||
      !validConstraintBacked ||
      !validFlag
    ) {
      blockedIds.add(id);
      entries.delete(id);
      missingMetaIds.add(id);
      continue;
    }

    const normalized: NormalizedIndex = {
      schema,
      table,
      name,
      keySignature: JSON.stringify(entry.keyDefinitions),
      predicateSignature:
        entry.predicate === undefined || entry.predicate === null
          ? ''
          : JSON.stringify(entry.predicate),
      unique: entry.unique as boolean,
      constraintBacked: entry.constraintBacked === true,
      valid: entry.valid !== false,
      source,
    };

    const sig = entrySignature(normalized);
    const previousSig = signatures.get(id);
    if (previousSig === undefined) {
      signatures.set(id, sig);
      if (!blockedIds.has(id)) {
        entries.set(id, normalized);
      }
    } else if (previousSig !== sig) {
      blockedIds.add(id);
      entries.delete(id);
      ambiguousIds.add(id);
    }
  }

  const inconclusive: Extract<
    MigrationIndexUniquenessDiagnostic,
    { code: 'index-uniqueness-inconclusive' }
  >[] = [...unresolvedDiagnostics];

  for (const id of missingMetaIds) {
    const meta = metaById.get(id)!;
    const source = sourceById.get(id);
    inconclusive.push({
      code: 'index-uniqueness-inconclusive',
      side,
      reason: 'missing-metadata',
      schema: meta.schema,
      table: meta.table,
      name: meta.name,
      ...(source ? { source } : {}),
    });
  }

  for (const id of ambiguousIds) {
    const meta = metaById.get(id)!;
    const source = sourceById.get(id);
    inconclusive.push({
      code: 'index-uniqueness-inconclusive',
      side,
      reason: 'ambiguous-duplicate',
      schema: meta.schema,
      table: meta.table,
      name: meta.name,
      ...(source ? { source } : {}),
    });
  }

  return { entries, blockedIds, unresolved, inconclusive };
}

/**
 * Compares uniqueness on retained standalone indexes in caller-normalized inventories.
 * Does not report removals, key replacements, invalid states, constraint-backed indexes,
 * database access, or duplicate rows in live data.
 */
export function compareMigrationIndexUniqueness(input: MigrationIndexUniquenessInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexUniquenessDiagnostic[];
} {
  if (!input || typeof input !== 'object') {
    throw new Error('invalid input');
  }

  const before = processInventory(input.before, 'before');
  const after = processInventory(input.after, 'after');
  const diagnostics: MigrationIndexUniquenessDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'index-uniqueness-inventory-incomplete', side });
  }

  const inconclusive = [...before.inconclusive, ...after.inconclusive].sort((a, b) =>
    compareStrings(
      JSON.stringify([
        a.schema ?? '',
        a.table ?? '',
        a.name ?? '',
        a.side,
        a.reason,
        a.source?.path ?? '',
        a.source?.line ?? 0,
      ]),
      JSON.stringify([
        b.schema ?? '',
        b.table ?? '',
        b.name ?? '',
        b.side,
        b.reason,
        b.source?.path ?? '',
        b.source?.line ?? 0,
      ]),
    ),
  );
  diagnostics.push(...inconclusive);

  if (input.before.complete && input.after.complete) {
    const findings: Extract<
      MigrationIndexUniquenessDiagnostic,
      { code: 'index-uniqueness-lost' }
    >[] = [];

    for (const [id, prior] of before.entries) {
      if (before.blockedIds.has(id) || after.blockedIds.has(id)) continue;
      if (
        matchesUnresolved(before.unresolved, prior) ||
        matchesUnresolved(after.unresolved, prior)
      ) {
        continue;
      }

      const next = after.entries.get(id);
      if (!next) continue;

      if (prior.constraintBacked || next.constraintBacked) continue;
      if (!prior.valid || !next.valid) continue;
      if (prior.keySignature !== next.keySignature) continue;
      if (prior.predicateSignature !== next.predicateSignature) continue;

      if (prior.unique && !next.unique) {
        findings.push({
          code: 'index-uniqueness-lost',
          schema: prior.schema,
          table: prior.table,
          name: prior.name,
          beforeSource: prior.source,
          afterSource: next.source,
        });
      }
    }

    findings.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.schema, a.table, a.name]),
        JSON.stringify([b.schema, b.table, b.name]),
      ),
    );
    diagnostics.push(...findings);
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
