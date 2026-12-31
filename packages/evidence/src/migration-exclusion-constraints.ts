/** Offline comparison of caller-normalized PostgreSQL exclusion constraints. */
import type { MigrationSource } from './migration-column-delta.js';

export interface ExclusionElement {
  readonly expressionIdentity?: string;
  readonly operatorIdentity?: string;
}

export interface ExclusionConstraintDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly elements?: readonly ExclusionElement[];
  /** Caller-canonical identity of the effective predicate; absent means unknown. */
  readonly predicateIdentity?: string;
}

export interface ExclusionConstraintInventory {
  readonly complete: boolean;
  readonly constraints: readonly ExclusionConstraintDefinition[];
}

export interface MigrationExclusionConstraintsInput {
  readonly before: ExclusionConstraintInventory;
  readonly after: ExclusionConstraintInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationExclusionConstraintDiagnostic =
  | {
      readonly code: 'exclusion-constraint-removed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'exclusion-constraint-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly changed: readonly ('elements' | 'predicate')[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'exclusion-constraint-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'exclusion-constraint-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: 'missing-metadata' | 'unknown-predicate' | 'ambiguous-identity';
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
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function sourcesOf(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100)
    throw new Error('invalid sources');
  const result = Array.from(value, (s) => {
    if (
      !s ||
      !text(s.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(s.path) ||
      s.path.split('/').some((p: string) => !p || p === '.' || p === '..') ||
      !Number.isSafeInteger(s.line) ||
      s.line < 1
    )
      throw new Error('invalid source');
    return { path: s.path, line: s.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}

type Identity = { schema: string; table: string; name: string };
type Normalized = Identity & {
  elements: readonly { expressionIdentity: string; operatorIdentity: string }[];
  predicateIdentity: string;
};
type Inconclusive = Extract<
  MigrationExclusionConstraintDiagnostic,
  { code: 'exclusion-constraint-inconclusive' }
>;
const key = (x: Identity) => JSON.stringify([x.schema, x.table, x.name]);
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function mayBeIdentity(diagnostic: Inconclusive, identity: Identity): boolean {
  return (
    (!diagnostic.schema || diagnostic.schema === identity.schema) &&
    (!diagnostic.table || diagnostic.table === identity.table) &&
    (!diagnostic.name || diagnostic.name === identity.name)
  );
}

function read(
  value: ExclusionConstraintInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.constraints) ||
    value.constraints.length > LIMIT
  )
    throw new Error('invalid inventory');
  const entries = new Map<string, Normalized>();
  const blocked = new Set<string>();
  const invalid: Inconclusive[] = [];
  const duplicates = new Set<string>();
  for (const item of value.constraints) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid constraint');
    const schema = text(item.schema) ? item.schema : undefined;
    const table = text(item.table) ? item.table : undefined;
    const name = text(item.name) ? item.name : undefined;
    const identity = schema && table && name ? { schema, table, name } : undefined;
    const where = {
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      ...(name ? { name } : {}),
    };
    let reason: Inconclusive['reason'] | undefined;
    const predicateIsMalformed =
      item.predicateIdentity !== undefined &&
      (typeof item.predicateIdentity !== 'string' ||
        item.predicateIdentity.length > 1024 ||
        [...item.predicateIdentity].some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        ));
    if (
      !identity ||
      !Array.isArray(item.elements) ||
      item.elements.length === 0 ||
      item.elements.some(
        (e: ExclusionElement) => !e || !text(e.expressionIdentity) || !text(e.operatorIdentity),
      ) ||
      predicateIsMalformed
    )
      reason = 'missing-metadata';
    else if (
      item.predicateIdentity === undefined ||
      (typeof item.predicateIdentity === 'string' && !item.predicateIdentity.trim())
    )
      reason = 'unknown-predicate';
    if (reason) {
      if (identity) blocked.add(key(identity));
      invalid.push({ code: 'exclusion-constraint-inconclusive', side, reason, ...where, sources });
      continue;
    }
    const id = key(identity!);
    if (entries.has(id) || duplicates.has(id)) {
      entries.delete(id);
      blocked.add(id);
      if (!duplicates.has(id))
        invalid.push({
          code: 'exclusion-constraint-inconclusive',
          side,
          reason: 'ambiguous-identity',
          ...identity!,
          sources,
        });
      duplicates.add(id);
      continue;
    }
    entries.set(id, {
      ...identity!,
      elements: item.elements!.map((e: ExclusionElement) => ({
        expressionIdentity: e.expressionIdentity!,
        operatorIdentity: e.operatorIdentity!,
      })),
      predicateIdentity: item.predicateIdentity!,
    });
  }
  return { entries, blocked, invalid };
}

/** Compares explicit identities and opaque canonical identities; never parses or executes SQL. */
export function compareMigrationExclusionConstraints(input: MigrationExclusionConstraintsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationExclusionConstraintDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourcesOf(input.sources);
  const before = read(input.before, 'before', sources);
  const after = read(input.after, 'after', sources);
  const diagnostics: MigrationExclusionConstraintDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'exclusion-constraint-inventory-incomplete', side, sources });
  }
  diagnostics.push(
    ...[...before.invalid, ...after.invalid].sort((a, b) =>
      order(
        JSON.stringify([a.schema ?? '', a.table ?? '', a.name ?? '', a.side, a.reason]),
        JSON.stringify([b.schema ?? '', b.table ?? '', b.name ?? '', b.side, b.reason]),
      ),
    ),
  );
  if (input.before.complete && input.after.complete) {
    const ids = [...new Set([...before.entries.keys(), ...after.entries.keys()])].sort();
    for (const id of ids) {
      if (before.blocked.has(id) || after.blocked.has(id)) continue;
      const prior = before.entries.get(id);
      const next = after.entries.get(id);
      const item = prior ?? next!;
      if (
        [...before.invalid, ...after.invalid].some((diagnostic) => mayBeIdentity(diagnostic, item))
      )
        continue;
      if (prior && !next)
        diagnostics.push({
          code: 'exclusion-constraint-removed',
          schema: item.schema,
          table: item.table,
          name: item.name,
          sources,
        });
      else if (prior && next) {
        const changed: ('elements' | 'predicate')[] = [];
        if (JSON.stringify(prior.elements) !== JSON.stringify(next.elements))
          changed.push('elements');
        if (prior.predicateIdentity !== next.predicateIdentity) changed.push('predicate');
        if (changed.length)
          diagnostics.push({
            code: 'exclusion-constraint-changed',
            schema: item.schema,
            table: item.table,
            name: item.name,
            changed,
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
