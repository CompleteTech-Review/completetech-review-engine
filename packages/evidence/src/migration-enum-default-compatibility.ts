/** Offline comparison of resolved enum defaults against caller supplied inventories. */
export interface EnumDefaultTypeIdentity {
  readonly schema: string;
  readonly type: string;
}
export interface EnumDefaultColumnIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}
export interface MigrationEnumDefaultSource {
  readonly path: string;
  readonly line: number;
}
export type ResolvedEnumDefault =
  { readonly kind: 'literal'; readonly value: string | null } | { readonly kind: 'unknown' };
export interface EnumDefaultDefinition extends EnumDefaultTypeIdentity {
  readonly labels: readonly string[];
  readonly complete: boolean;
}
export interface EnumDefaultColumn extends EnumDefaultColumnIdentity {
  readonly enum: EnumDefaultTypeIdentity;
  readonly default: ResolvedEnumDefault;
}
export interface MigrationEnumDefaultSide {
  readonly complete: boolean;
  readonly enums: readonly EnumDefaultDefinition[];
  readonly columns: readonly EnumDefaultColumn[];
}
export interface MigrationEnumDefaultInput {
  readonly before: MigrationEnumDefaultSide;
  readonly after: MigrationEnumDefaultSide;
  readonly sources: readonly MigrationEnumDefaultSource[];
}
export interface MigrationEnumDefaultDiagnostic {
  readonly code: 'default-outside-enum-domain';
  readonly column: EnumDefaultColumnIdentity;
  readonly enum: EnumDefaultTypeIdentity;
  readonly default: string;
  readonly sources: readonly MigrationEnumDefaultSource[];
}
export type MigrationEnumDefaultUnassessable =
  | { readonly code: 'incomplete-inventory'; readonly side: 'before' | 'after' }
  | { readonly code: 'incomplete-enum-labels'; readonly enum: EnumDefaultTypeIdentity }
  | { readonly code: 'unresolved-default'; readonly column: EnumDefaultColumnIdentity };

const LIMIT = 10000;
const VERSION = '1.0.0';

function part(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= 256 &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function typeIdentity(value: EnumDefaultTypeIdentity): EnumDefaultTypeIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !part(value.schema) ||
    !part(value.type)
  )
    throw new Error('invalid identity');
  return { schema: value.schema, type: value.type };
}

function columnIdentity(value: EnumDefaultColumnIdentity): EnumDefaultColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  if (!part(value.schema) || !part(value.table) || !part(value.column))
    throw new Error('invalid identity');
  return { schema: value.schema, table: value.table, column: value.column };
}

function typeKey(value: EnumDefaultTypeIdentity): string {
  return JSON.stringify([value.schema, value.type]);
}

function columnKey(value: EnumDefaultColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function side(value: MigrationEnumDefaultSide): {
  enums: Map<string, { identity: EnumDefaultTypeIdentity; labels: Set<string>; complete: boolean }>;
  columns: Map<string, EnumDefaultColumn>;
} {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.enums) ||
    value.enums.length > LIMIT ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  const enums = new Map<
    string,
    { identity: EnumDefaultTypeIdentity; labels: Set<string>; complete: boolean }
  >();
  let labelCount = 0;
  for (const entry of value.enums) {
    const id = typeIdentity(entry);
    if (
      typeof entry.complete !== 'boolean' ||
      !Array.isArray(entry.labels) ||
      (labelCount += entry.labels.length) > LIMIT
    )
      throw new Error('invalid inventory');
    const labels = new Set<string>();
    for (const label of entry.labels) {
      if (!part(label) || labels.has(label)) throw new Error('invalid inventory');
      labels.add(label);
    }
    const k = typeKey(id);
    if (enums.has(k)) throw new Error('invalid inventory');
    enums.set(k, { identity: id, labels, complete: entry.complete });
  }
  const columns = new Map<string, EnumDefaultColumn>();
  for (const entry of value.columns) {
    const id = columnIdentity(entry);
    const enumId = typeIdentity(entry.enum);
    const resolved = entry.default;
    if (
      !resolved ||
      typeof resolved !== 'object' ||
      Array.isArray(resolved) ||
      (resolved.kind !== 'unknown' &&
        (resolved.kind !== 'literal' || (resolved.value !== null && !part(resolved.value))))
    )
      throw new Error('invalid default');
    const k = columnKey(id);
    if (columns.has(k)) throw new Error('invalid inventory');
    columns.set(k, { ...id, enum: enumId, default: resolved });
  }
  return { enums, columns };
}

/** Compares static inventories only; callers establish their completeness and migration binding. */
export function compareMigrationEnumDefaults(input: MigrationEnumDefaultInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationEnumDefaultDiagnostic[];
  readonly unassessable: readonly MigrationEnumDefaultUnassessable[];
} {
  if (
    !input ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');
  const sources = input.sources
    .map((source) => {
      if (
        !source ||
        typeof source.path !== 'string' ||
        source.path.length > 512 ||
        !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
        source.path
          .split('/')
          .some((pathPart: string) => !pathPart || pathPart === '.' || pathPart === '..') ||
        !Number.isSafeInteger(source.line) ||
        source.line < 1
      )
        throw new Error('invalid source');
      return { path: source.path, line: source.line };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  const before = side(input.before);
  const after = side(input.after);
  const diagnostics: MigrationEnumDefaultDiagnostic[] = [];
  const unassessable: MigrationEnumDefaultUnassessable[] = [];
  if (!input.before.complete) unassessable.push({ code: 'incomplete-inventory', side: 'before' });
  if (!input.after.complete) unassessable.push({ code: 'incomplete-inventory', side: 'after' });
  if (!input.before.complete || !input.after.complete)
    return {
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics,
      unassessable,
    };

  for (const [k, previous] of [...before.columns].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const next = after.columns.get(k);
    if (!next) continue;
    if (previous.default.kind === 'unknown' || next.default.kind === 'unknown') {
      unassessable.push({ code: 'unresolved-default', column: columnIdentity(previous) });
      continue;
    }
    if (previous.default.value === null || next.default.value === null) continue;
    const oldEnum = before.enums.get(typeKey(previous.enum));
    const newEnum = after.enums.get(typeKey(next.enum));
    if (!oldEnum || !newEnum) {
      unassessable.push({ code: 'incomplete-enum-labels', enum: next.enum });
      continue;
    }
    if (!oldEnum.complete || !newEnum.complete) {
      unassessable.push({ code: 'incomplete-enum-labels', enum: newEnum.identity });
      continue;
    }
    if (oldEnum.labels.has(previous.default.value) && !newEnum.labels.has(next.default.value))
      diagnostics.push({
        code: 'default-outside-enum-domain',
        column: columnIdentity(next),
        enum: newEnum.identity,
        default: next.default.value,
        sources,
      });
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    unassessable,
  };
}
