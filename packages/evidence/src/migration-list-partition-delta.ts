/** Offline comparison of caller-normalized LIST partition routing for one typed key. */
import type { MigrationSource } from './migration-column-delta.js';

export interface ListPartitionChild {
  readonly schema: string;
  readonly table: string;
}
export type ListPartitionValue =
  | { readonly kind: 'value'; readonly value: string | number | boolean }
  | { readonly kind: 'sql-null' };
export interface MigrationListPartition {
  readonly child: ListPartitionChild;
  readonly values?: readonly ListPartitionValue[];
  readonly default?: boolean;
}
export interface ListPartitionInventory {
  readonly complete: boolean;
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  /** Caller supplied normalized SQL type identity; no casts or collation are inferred. */
  readonly keyType: string;
  readonly partitions: readonly MigrationListPartition[];
}
export interface MigrationListPartitionDeltaInput {
  readonly before: ListPartitionInventory;
  readonly after: ListPartitionInventory;
  readonly sources: readonly MigrationSource[];
}
export type ListPartitionWitness = ListPartitionValue;
export interface MigrationListPartitionDiagnostic {
  readonly code: 'list-value-lost' | 'list-value-reassigned';
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  readonly keyType: string;
  readonly witness: ListPartitionWitness;
  readonly previousRoute:
    { readonly kind: 'child'; readonly child: ListPartitionChild } | { readonly kind: 'default' };
  readonly nextRoute?:
    { readonly kind: 'child'; readonly child: ListPartitionChild } | { readonly kind: 'default' };
  readonly sources: readonly MigrationSource[];
}
export type MigrationListPartitionInconclusive =
  | { readonly code: 'inconclusive'; readonly reason: 'incomplete-inventory' }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'changed-parent-table' | 'changed-partition-key' | 'changed-key-type';
      readonly schema: string;
      readonly table: string;
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'ambiguous-child-identity' | 'conflicting-value-membership';
      readonly side: 'before' | 'after';
      readonly schema: string;
      readonly table: string;
      readonly child?: ListPartitionChild;
      readonly witness?: ListPartitionWitness;
    };

const LIMIT = 10000;
const VERSION = '1.0.0';
type Route = ListPartitionChild | { readonly kind: 'default' };
interface NormalizedInventory {
  complete: boolean;
  schema: string;
  table: string;
  partitionKey: string;
  keyType: string;
  values: Map<string, { witness: ListPartitionWitness; child: ListPartitionChild }>;
  children: Set<string>;
  duplicates: ListPartitionChild[];
  conflicts: ListPartitionWitness[];
  hasDefault: boolean;
}
const text = (v: unknown, max = 256): v is string =>
  typeof v === 'string' &&
  !!v &&
  v.trim() === v &&
  v.length <= max &&
  ![...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const childKey = (c: ListPartitionChild) => JSON.stringify([c.schema, c.table]);
function validateChild(v: unknown): ListPartitionChild {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    !text((v as ListPartitionChild).schema) ||
    !text((v as ListPartitionChild).table)
  )
    throw new Error('invalid child identity');
  return { schema: (v as ListPartitionChild).schema, table: (v as ListPartitionChild).table };
}
function valueKey(v: ListPartitionValue): string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('invalid list value');
  if (v.kind === 'sql-null') return '["sql-null"]';
  if (
    v.kind !== 'value' ||
    (typeof v.value !== 'string' && typeof v.value !== 'number' && typeof v.value !== 'boolean')
  )
    throw new Error('invalid list value');
  if (typeof v.value === 'number' && !Number.isFinite(v.value))
    throw new Error('invalid list value');
  if (typeof v.value === 'string' && v.value.length > 1024) throw new Error('invalid list value');
  return JSON.stringify(['value', typeof v.value, v.value]);
}
function sourceList(input: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 100)
    throw new Error('invalid sources');
  const out = input
    .map((s: MigrationSource) => {
      if (
        !s ||
        typeof s !== 'object' ||
        !text(s.path, 512) ||
        !/^[A-Za-z0-9_./-]+$/.test(s.path) ||
        s.path.split('/').some((p: string) => !p || p === '.' || p === '..') ||
        !Number.isSafeInteger(s.line) ||
        s.line < 1
      )
        throw new Error('invalid source');
      return { path: s.path, line: s.line };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < out.length; i++)
    if (out[i]!.path === out[i - 1]!.path && out[i]!.line === out[i - 1]!.line)
      throw new Error('invalid source');
  return out;
}
function normalize(v: ListPartitionInventory): NormalizedInventory {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    typeof v.complete !== 'boolean' ||
    !text(v.schema) ||
    !text(v.table) ||
    !text(v.partitionKey) ||
    !text(v.keyType) ||
    !Array.isArray(v.partitions) ||
    v.partitions.length > LIMIT
  )
    throw new Error('invalid inventory');
  const values = new Map<string, { witness: ListPartitionWitness; child: ListPartitionChild }>();
  const children = new Set<string>(),
    duplicateMap = new Map<string, ListPartitionChild>(),
    conflicts: ListPartitionWitness[] = [];
  let hasDefault = false;
  for (const p of v.partitions as readonly MigrationListPartition[]) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('invalid partition');
    const child = validateChild(p.child),
      ck = childKey(child);
    if (children.has(ck)) duplicateMap.set(ck, child);
    else children.add(ck);
    if (p.default === true) {
      if (hasDefault || p.values !== undefined) throw new Error('invalid default partition');
      hasDefault = true;
      continue;
    }
    if (p.default !== undefined && p.default !== false) throw new Error('invalid partition');
    if (!Array.isArray(p.values) || p.values.length > LIMIT) throw new Error('invalid list values');
    for (const witness of p.values) {
      const key = valueKey(witness);
      if (values.has(key)) {
        conflicts.push(witness);
        continue;
      }
      values.set(key, {
        witness:
          witness.kind === 'sql-null'
            ? { kind: 'sql-null' }
            : { kind: 'value', value: witness.value },
        child,
      });
    }
  }
  return {
    complete: v.complete,
    schema: v.schema,
    table: v.table,
    partitionKey: v.partitionKey,
    keyType: v.keyType,
    values,
    children,
    duplicates: [...duplicateMap.values()].sort((a, b) => childKey(a).localeCompare(childKey(b))),
    conflicts,
    hasDefault,
  };
}
function route(inv: NormalizedInventory, key: string): Route | undefined {
  return inv.values.get(key)?.child ?? (inv.hasDefault ? { kind: 'default' } : undefined);
}
const routeKey = (r: Route) => ('kind' in r ? 'default' : `child:${childKey(r)}`);
const routeValue = (r: Route) =>
  'kind' in r ? { kind: 'default' as const } : { kind: 'child' as const, child: r };

/** Compares normalized explicit LIST values, SQL NULL and default routing independently. */
export function compareMigrationListPartitionDelta(input: MigrationListPartitionDeltaInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationListPartitionDiagnostic[];
  readonly inconclusive: readonly MigrationListPartitionInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources),
    before = normalize(input.before),
    after = normalize(input.after);
  const provenance = { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' } as const;
  const diagnostics: MigrationListPartitionDiagnostic[] = [],
    inconclusive: MigrationListPartitionInconclusive[] = [];
  if (!before.complete || !after.complete)
    return {
      provenance,
      diagnostics,
      inconclusive: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    };
  if (before.schema !== after.schema || before.table !== after.table)
    return {
      provenance,
      diagnostics,
      inconclusive: [
        {
          code: 'inconclusive',
          reason: 'changed-parent-table',
          schema: before.schema,
          table: before.table,
        },
      ],
    };
  if (before.partitionKey !== after.partitionKey)
    return {
      provenance,
      diagnostics,
      inconclusive: [
        {
          code: 'inconclusive',
          reason: 'changed-partition-key',
          schema: before.schema,
          table: before.table,
        },
      ],
    };
  if (before.keyType !== after.keyType)
    return {
      provenance,
      diagnostics,
      inconclusive: [
        {
          code: 'inconclusive',
          reason: 'changed-key-type',
          schema: before.schema,
          table: before.table,
        },
      ],
    };
  for (const [side, inv] of [
    ['before', before],
    ['after', after],
  ] as const)
    for (const child of inv.duplicates)
      inconclusive.push({
        code: 'inconclusive',
        reason: 'ambiguous-child-identity',
        side,
        schema: inv.schema,
        table: inv.table,
        child,
      });
  for (const [side, inv] of [
    ['before', before],
    ['after', after],
  ] as const)
    for (const witness of inv.conflicts)
      inconclusive.push({
        code: 'inconclusive',
        reason: 'conflicting-value-membership',
        side,
        schema: inv.schema,
        table: inv.table,
        witness,
      });
  if (inconclusive.length) return { provenance, diagnostics, inconclusive };
  const all = new Map<string, ListPartitionWitness>();
  for (const inv of [before, after])
    for (const [key, item] of inv.values) all.set(key, item.witness);
  for (const [key, witness] of all) {
    const oldRoute = route(before, key),
      newRoute = route(after, key);
    if (!oldRoute) continue;
    if (!newRoute)
      diagnostics.push({
        code: 'list-value-lost',
        schema: before.schema,
        table: before.table,
        partitionKey: before.partitionKey,
        keyType: before.keyType,
        witness,
        previousRoute: routeValue(oldRoute),
        sources,
      });
    else if (routeKey(oldRoute) !== routeKey(newRoute))
      diagnostics.push({
        code: 'list-value-reassigned',
        schema: before.schema,
        table: before.table,
        partitionKey: before.partitionKey,
        keyType: before.keyType,
        witness,
        previousRoute: routeValue(oldRoute),
        nextRoute: routeValue(newRoute),
        sources,
      });
  }
  diagnostics.sort((a, b) => valueKey(a.witness).localeCompare(valueKey(b.witness)));
  return { provenance, diagnostics, inconclusive };
}
