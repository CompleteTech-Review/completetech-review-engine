/** Offline comparison of explicit enum labels when a retained column switches enum types. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';
import type { EnumDefinition, EnumIdentity } from './migration-enum-label-loss.js';

export interface EnumColumnDefinition extends ColumnIdentity {
  readonly enumType: EnumIdentity;
}

export interface MigrationEnumColumnFitSnapshot {
  readonly complete: boolean;
  readonly columns: readonly EnumColumnDefinition[];
  readonly enums: readonly EnumDefinition[];
}

export interface MigrationEnumColumnFitInput {
  readonly before: MigrationEnumColumnFitSnapshot;
  readonly after: MigrationEnumColumnFitSnapshot;
  readonly renames: readonly { readonly from: ColumnIdentity; readonly to: ColumnIdentity }[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationEnumColumnFitDiagnostic {
  readonly code: 'enum-column-label-loss';
  readonly column: ColumnIdentity;
  readonly renamedTo?: ColumnIdentity;
  readonly beforeType: EnumIdentity;
  readonly afterType: EnumIdentity;
  readonly lostLabels: readonly string[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationEnumColumnFitResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationEnumColumnFitDiagnostic[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';

function part(value: unknown, max = 256): value is string {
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

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareColumnIdentity(a: ColumnIdentity, b: ColumnIdentity): number {
  return (
    compareStrings(a.schema, b.schema) ||
    compareStrings(a.table, b.table) ||
    compareStrings(a.column, b.column)
  );
}

function columnIdentity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (!part(schema) || !part(table) || !part(column)) throw new Error('invalid identity');
  return { schema, table, column };
}

function enumIdentity(value: EnumIdentity): EnumIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, type } = value;
  if (!part(schema) || !part(type)) throw new Error('invalid identity');
  return { schema, type };
}

function columnKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function enumKey(value: EnumIdentity): string {
  return JSON.stringify([value.schema, value.type]);
}

function parseSources(inputSources: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(inputSources) || inputSources.length === 0 || inputSources.length > 100)
    throw new Error('invalid input');
  const sources = Array.from(inputSources, (source: MigrationSource) => {
    if (
      !source ||
      !part(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

interface NormalizedSnapshot {
  readonly columns: Map<
    string,
    { readonly column: ColumnIdentity; readonly enumType: EnumIdentity }
  >;
  readonly enums: Map<string, Set<string>>;
}

function parseSnapshot(value: MigrationEnumColumnFitSnapshot): NormalizedSnapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT ||
    !Array.isArray(value.enums) ||
    value.enums.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');

  const enums = new Map<string, Set<string>>();
  let labelCount = 0;
  for (const entry of value.enums) {
    const id = enumIdentity(entry);
    if (!Array.isArray(entry.labels) || (labelCount += entry.labels.length) > LIMIT)
      throw new Error('invalid inventory');
    const labels = new Set<string>();
    for (const label of entry.labels) {
      if (!part(label) || labels.has(label)) throw new Error('invalid inventory');
      labels.add(label);
    }
    const idKey = enumKey(id);
    if (enums.has(idKey)) throw new Error('invalid inventory');
    enums.set(idKey, labels);
  }

  const columns = new Map<
    string,
    { readonly column: ColumnIdentity; readonly enumType: EnumIdentity }
  >();
  for (const entry of value.columns) {
    const column = columnIdentity(entry);
    const enumType = enumIdentity(entry.enumType);
    const idKey = columnKey(column);
    if (columns.has(idKey)) throw new Error('invalid inventory');
    if (!enums.has(enumKey(enumType))) throw new Error('missing enum definition');
    columns.set(idKey, { column, enumType });
  }

  return { columns, enums };
}

/** Source references, inventory completeness, and type assignments must be established by the caller. */
export function compareMigrationEnumColumnFit(
  input: MigrationEnumColumnFitInput,
): MigrationEnumColumnFitResult {
  if (!input || !Array.isArray(input.renames) || input.renames.length > LIMIT)
    throw new Error('invalid input');
  const sources = parseSources(input.sources);
  const before = parseSnapshot(input.before);
  const after = parseSnapshot(input.after);

  const renames = new Map<string, ColumnIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename) throw new Error('invalid rename');
    const from = columnIdentity(rename.from);
    const to = columnIdentity(rename.to);
    const fromKey = columnKey(from);
    const toKey = columnKey(to);
    if (
      from.schema !== to.schema ||
      from.table !== to.table ||
      fromKey === toKey ||
      !before.columns.has(fromKey) ||
      !after.columns.has(toKey) ||
      renames.has(fromKey) ||
      targets.has(toKey)
    )
      throw new Error('conflicting rename');
    renames.set(fromKey, to);
    targets.add(toKey);
  }
  for (const [k] of before.columns) {
    if (!renames.has(k) && after.columns.has(k) && targets.has(k))
      throw new Error('conflicting rename');
  }

  const diagnostics: MigrationEnumColumnFitDiagnostic[] = [];
  const sortedBefore = [...before.columns.entries()].sort(([, a], [, b]) =>
    compareColumnIdentity(a.column, b.column),
  );
  for (const [k, previous] of sortedBefore) {
    const renamedTo = renames.get(k);
    const next = after.columns.get(renamedTo ? columnKey(renamedTo) : k);
    if (!next) continue;

    const beforeTypeKey = enumKey(previous.enumType);
    const afterTypeKey = enumKey(next.enumType);
    if (beforeTypeKey === afterTypeKey) continue;

    const beforeLabels = before.enums.get(beforeTypeKey)!;
    const afterLabels = after.enums.get(afterTypeKey)!;
    const lostLabels = [...beforeLabels]
      .filter((label) => !afterLabels.has(label))
      .sort(compareStrings);
    if (lostLabels.length === 0) continue;

    diagnostics.push({
      code: 'enum-column-label-loss',
      column: { ...previous.column },
      ...(renamedTo ? { renamedTo: { ...renamedTo } } : {}),
      beforeType: { ...previous.enumType },
      afterType: { ...next.enumType },
      lostLabels,
      sources,
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
