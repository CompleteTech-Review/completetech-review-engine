/** Offline comparison of caller-normalized PostgreSQL partial index predicate states. */
import type { MigrationSource } from './migration-column-delta.js';

export type IndexPredicateState =
  | { readonly kind: 'unrestricted' }
  | { readonly kind: 'filtered'; readonly predicateId: string }
  | { readonly kind: 'unknown' };

export interface PartialIndexDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  /** Caller-normalized index uniqueness flag, if known. */
  readonly unique?: boolean;
  /** Caller-normalized predicate coverage state, if known. */
  readonly predicate?: IndexPredicateState;
}

export interface PartialIndexInventory {
  readonly complete: boolean;
  readonly indexes: readonly PartialIndexDefinition[];
}

export interface MigrationPartialIndexPredicateInput {
  readonly before: PartialIndexInventory;
  readonly after: PartialIndexInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationPartialIndexPredicateDiagnostic =
  | {
      readonly code: 'index-filter-added';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeUnique?: boolean;
      readonly afterUnique?: boolean;
      readonly afterPredicateId: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-filter-replaced';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeUnique?: boolean;
      readonly afterUnique?: boolean;
      readonly beforePredicateId: string;
      readonly afterPredicateId: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-filter-removed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeUnique?: boolean;
      readonly afterUnique?: boolean;
      readonly beforePredicateId: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'partial-index-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'partial-index-inconclusive';
      readonly side: 'before' | 'after';
      readonly reason: 'unresolved-identity' | 'missing-predicate-metadata' | 'ambiguous-duplicate';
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

type ResolvedPredicateState =
  { readonly kind: 'unrestricted' } | { readonly kind: 'filtered'; readonly predicateId: string };

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly unique?: boolean;
  readonly predicate: ResolvedPredicateState;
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

function parsePredicate(value: unknown): ResolvedPredicateState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as { readonly kind?: unknown; readonly predicateId?: unknown };
  if (candidate.kind === 'unrestricted') return { kind: 'unrestricted' };
  if (candidate.kind === 'filtered' && text(candidate.predicateId)) {
    return { kind: 'filtered', predicateId: candidate.predicateId };
  }
  return undefined;
}

function entrySignature(
  predicate: ResolvedPredicateState | undefined,
  unique: boolean | undefined,
): string {
  const uniquePart = typeof unique === 'boolean' ? String(unique) : 'missing';
  const predicatePart = predicate
    ? predicate.kind === 'unrestricted'
      ? 'unrestricted'
      : `filtered:${predicate.predicateId}`
    : 'unknown';
  return JSON.stringify([uniquePart, predicatePart]);
}

function processInventory(
  value: PartialIndexInventory,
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

  const entries = new Map<string, NormalizedIndex>();
  const signatures = new Map<string, string>();
  const blockedIds = new Set<string>();
  const missingPredicateIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  const unresolved = createUnresolvedScope();
  const inconclusive: Extract<
    MigrationPartialIndexPredicateDiagnostic,
    { code: 'partial-index-inconclusive' }
  >[] = [];

  for (const entry of value.indexes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid index');
    const schema = text(entry.schema) ? entry.schema : undefined;
    const table = text(entry.table) ? entry.table : undefined;
    const name = text(entry.name) ? entry.name : undefined;

    if (!schema || !table || !name) {
      recordUnresolved(unresolved, schema, table, name);
      inconclusive.push({
        code: 'partial-index-inconclusive',
        side,
        reason: 'unresolved-identity',
        ...(schema ? { schema } : {}),
        ...(table ? { table } : {}),
        ...(name ? { name } : {}),
        sources,
      });
      continue;
    }

    const id = identityKey(schema, table, name);
    const unique = typeof entry.unique === 'boolean' ? entry.unique : undefined;
    const predicate = parsePredicate(entry.predicate);
    const sig = entrySignature(predicate, unique);

    if (!predicate) {
      blockedIds.add(id);
      entries.delete(id);
      if (!missingPredicateIds.has(id)) {
        missingPredicateIds.add(id);
        inconclusive.push({
          code: 'partial-index-inconclusive',
          side,
          reason: 'missing-predicate-metadata',
          schema,
          table,
          name,
          sources,
        });
      }
    }

    const previousSig = signatures.get(id);
    if (previousSig === undefined) {
      signatures.set(id, sig);
      if (predicate && !blockedIds.has(id)) {
        entries.set(id, {
          schema,
          table,
          name,
          ...(typeof unique === 'boolean' ? { unique } : {}),
          predicate,
        });
      }
    } else if (previousSig !== sig) {
      blockedIds.add(id);
      entries.delete(id);
      if (!ambiguousIds.has(id)) {
        ambiguousIds.add(id);
        inconclusive.push({
          code: 'partial-index-inconclusive',
          side,
          reason: 'ambiguous-duplicate',
          schema,
          table,
          name,
          sources,
        });
      }
    }
  }

  return { entries, blockedIds, unresolved, inconclusive };
}

function uniquenessFields(prior: NormalizedIndex, next: NormalizedIndex) {
  return {
    ...(typeof prior.unique === 'boolean' ? { beforeUnique: prior.unique } : {}),
    ...(typeof next.unique === 'boolean' ? { afterUnique: next.unique } : {}),
  };
}

/**
 * Compares caller-normalized partial index predicate states for retained indexes.
 * Does not infer predicate implication, query performance, uniqueness violations, or emit SQL.
 */
export function compareMigrationPartialIndexPredicates(
  input: MigrationPartialIndexPredicateInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationPartialIndexPredicateDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = processInventory(input.before, 'before', sources);
  const after = processInventory(input.after, 'after', sources);
  const diagnostics: MigrationPartialIndexPredicateDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'partial-index-inventory-incomplete', side, sources });
  }

  diagnostics.push(
    ...[...before.inconclusive, ...after.inconclusive].sort((a, b) => {
      const left = JSON.stringify([a.schema ?? '', a.table ?? '', a.name ?? '', a.side, a.reason]);
      const right = JSON.stringify([b.schema ?? '', b.table ?? '', b.name ?? '', b.side, b.reason]);
      return left < right ? -1 : left > right ? 1 : 0;
    }),
  );

  if (input.before.complete && input.after.complete) {
    const sortedIds = [...before.entries.keys()].sort();
    for (const id of sortedIds) {
      if (before.blockedIds.has(id) || after.blockedIds.has(id)) continue;
      const prior = before.entries.get(id)!;
      if (matchesUnresolved(before.unresolved, prior) || matchesUnresolved(after.unresolved, prior))
        continue;
      const next = after.entries.get(id);
      if (!next) continue;

      if (prior.predicate.kind === 'unrestricted' && next.predicate.kind === 'filtered') {
        diagnostics.push({
          code: 'index-filter-added',
          schema: prior.schema,
          table: prior.table,
          name: prior.name,
          ...uniquenessFields(prior, next),
          afterPredicateId: next.predicate.predicateId,
          sources,
        });
      } else if (prior.predicate.kind === 'filtered' && next.predicate.kind === 'unrestricted') {
        diagnostics.push({
          code: 'index-filter-removed',
          schema: prior.schema,
          table: prior.table,
          name: prior.name,
          ...uniquenessFields(prior, next),
          beforePredicateId: prior.predicate.predicateId,
          sources,
        });
      } else if (
        prior.predicate.kind === 'filtered' &&
        next.predicate.kind === 'filtered' &&
        prior.predicate.predicateId !== next.predicate.predicateId
      ) {
        diagnostics.push({
          code: 'index-filter-replaced',
          schema: prior.schema,
          table: prior.table,
          name: prior.name,
          ...uniquenessFields(prior, next),
          beforePredicateId: prior.predicate.predicateId,
          afterPredicateId: next.predicate.predicateId,
          sources,
        });
      }
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
