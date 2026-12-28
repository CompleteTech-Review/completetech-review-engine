/** Offline comparison of caller-normalized complete schema inventories. */
export interface ColumnIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}
export interface ColumnDefinition extends ColumnIdentity {
  readonly nullable: boolean;
}
export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}
export interface MigrationColumnInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly renames: readonly { readonly from: ColumnIdentity; readonly to: ColumnIdentity }[];
  readonly sources: readonly MigrationSource[];
}
export interface MigrationColumnDiagnostic {
  readonly code: 'removed-column' | 'tightened-nullability';
  readonly column: ColumnIdentity;
  readonly renamedTo?: ColumnIdentity;
  readonly sources: readonly MigrationSource[];
}
const LIMIT = 10000;
const VERSION = '1.0.0';
function identity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  for (const part of [schema, table, column]) {
    if (
      typeof part !== 'string' ||
      !part.trim() ||
      part.length > 256 ||
      [...part].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      })
    )
      throw new Error('invalid identity');
  }
  return { schema, table, column };
}
function key(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}
function inventory(value: MigrationColumnInput['before']): Map<string, ColumnDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, ColumnDefinition>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (typeof entry.nullable !== 'boolean' || result.has(key(id)))
      throw new Error('invalid inventory');
    result.set(key(id), { ...id, nullable: entry.nullable });
  }
  return result;
}

/** Source references and inventory completeness must be established by the caller. */
export function compareMigrationColumns(input: MigrationColumnInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationColumnDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');
  const sources = Array.from(input.sources, (source: MigrationSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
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
  const before = inventory(input.before);
  const after = inventory(input.after);
  const renames = new Map<string, ColumnIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename) throw new Error('invalid rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const a = key(from),
      b = key(to);
    if (
      from.schema !== to.schema ||
      from.table !== to.table ||
      a === b ||
      !before.has(a) ||
      !after.has(b) ||
      renames.has(a) ||
      targets.has(b)
    )
      throw new Error('conflicting rename');
    renames.set(a, to);
    targets.add(b);
  }
  for (const [k] of before) {
    if (!renames.has(k) && after.has(k) && targets.has(k)) throw new Error('conflicting rename');
  }
  const diagnostics: MigrationColumnDiagnostic[] = [];
  for (const [k, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const renamedTo = renames.get(k);
    const next = after.get(renamedTo ? key(renamedTo) : k);
    const column = identity(previous);
    if (!next) diagnostics.push({ code: 'removed-column', column, sources });
    else if (previous.nullable && !next.nullable)
      diagnostics.push({
        code: 'tightened-nullability',
        column,
        ...(renamedTo ? { renamedTo } : {}),
        sources,
      });
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
