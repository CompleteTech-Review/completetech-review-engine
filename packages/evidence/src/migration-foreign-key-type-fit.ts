/** Offline comparison of foreign key column type compatibility on caller-normalized inventories. */
export interface ForeignKeyIdentity {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface ForeignKeyTypeDefinition extends ForeignKeyIdentity {
  readonly columnTypes: readonly string[];
  readonly referencedColumnTypes: readonly string[];
}

export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationForeignKeyTypeFitSnapshot {
  readonly complete: boolean;
  readonly foreignKeys: readonly ForeignKeyTypeDefinition[];
}

export interface MigrationForeignKeyTypeFitInput {
  readonly before: MigrationForeignKeyTypeFitSnapshot;
  readonly after: MigrationForeignKeyTypeFitSnapshot;
  /** Caller-supplied map from normalized type name to compatibility group identifier. */
  readonly typeCompatibilityGroups: Readonly<Record<string, string>>;
  readonly sources: readonly MigrationSource[];
}

export interface ForeignKeyPairTypeState {
  readonly referencingType: string;
  readonly referencedType: string;
  readonly referencingGroup: string;
  readonly referencedGroup: string;
}

export interface ForeignKeyTypeFitDiagnostic {
  readonly code: 'foreign-key-type-incompatible';
  readonly foreignKey: ForeignKeyIdentity;
  /** Zero-indexed position within the ordered referencing and referenced column lists. */
  readonly position: number;
  readonly referencingColumn: string;
  readonly referencedColumn: string;
  readonly before: ForeignKeyPairTypeState;
  readonly after: ForeignKeyPairTypeState;
  readonly sources: readonly MigrationSource[];
}

export type ForeignKeyTypeFitInconclusiveReason =
  'incomplete-inventory' | 'ambiguous-identity' | 'missing-type-group';

export interface ForeignKeyTypeFitInconclusive {
  readonly code: ForeignKeyTypeFitInconclusiveReason;
  readonly detail: string;
  readonly foreignKey?: ForeignKeyIdentity;
  readonly position?: number;
  readonly missingTypes?: readonly string[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeyTypeFitResult {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly ForeignKeyTypeFitDiagnostic[];
  readonly inconclusive: readonly ForeignKeyTypeFitInconclusive[];
}

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_INCONCLUSIVE = 10000;
const MAX_COLUMNS = 64;
const MAX_TYPE_GROUPS = 10000;
const MAX_SOURCES = 100;
const VERSION = '1.0.0';

function validatePart(part: unknown, errorMessage = 'invalid identity'): string {
  if (
    typeof part !== 'string' ||
    !part.trim() ||
    part !== part.trim() ||
    part.length > 256 ||
    [...part].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  ) {
    throw new Error(errorMessage);
  }
  return part;
}

function validateStringArray(
  value: unknown,
  expectedLength: number | undefined,
  requireUnique: boolean,
  errorMessage: string,
): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS) {
    throw new Error(errorMessage);
  }
  if (expectedLength !== undefined && value.length !== expectedLength) {
    throw new Error(errorMessage);
  }
  const seen = requireUnique ? new Set<string>() : undefined;
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error(errorMessage);
    }
    const item = validatePart(value[i], errorMessage);
    if (seen) {
      if (seen.has(item)) throw new Error(errorMessage);
      seen.add(item);
    }
    result.push(item);
  }
  return result;
}

function validateForeignKey(value: ForeignKeyTypeDefinition): ForeignKeyTypeDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid identity');
  }
  const schema = validatePart(value.schema);
  const table = validatePart(value.table);
  const constraint = validatePart(value.constraint);
  const columns = validateStringArray(value.columns, undefined, true, 'invalid identity');
  const referencedSchema = validatePart(value.referencedSchema);
  const referencedTable = validatePart(value.referencedTable);
  const referencedColumns = validateStringArray(
    value.referencedColumns,
    columns.length,
    false,
    'invalid arity',
  );
  const columnTypes = validateStringArray(
    value.columnTypes,
    columns.length,
    false,
    'invalid arity',
  );
  const referencedColumnTypes = validateStringArray(
    value.referencedColumnTypes,
    referencedColumns.length,
    false,
    'invalid arity',
  );
  return {
    schema,
    table,
    constraint,
    columns,
    columnTypes,
    referencedSchema,
    referencedTable,
    referencedColumns,
    referencedColumnTypes,
  };
}

function stripTypes(value: ForeignKeyTypeDefinition): ForeignKeyIdentity {
  return {
    schema: value.schema,
    table: value.table,
    constraint: value.constraint,
    columns: [...value.columns],
    referencedSchema: value.referencedSchema,
    referencedTable: value.referencedTable,
    referencedColumns: [...value.referencedColumns],
  };
}

function nameKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([value.schema, value.table, value.constraint]);
}

function fullKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([
    value.schema,
    value.table,
    value.constraint,
    value.columns,
    value.referencedSchema,
    value.referencedTable,
    value.referencedColumns,
  ]);
}

function validateSources(raw: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SOURCES) {
    throw new Error('invalid input');
  }
  const sources: MigrationSource[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) throw new Error('invalid source');
    const source: MigrationSource = raw[i]!;
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    ) {
      throw new Error('invalid source');
    }
    sources.push({ path: source.path, line: source.line });
  }
  sources.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));

  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return sources;
}

function validateTypeGroups(raw: unknown): Map<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('invalid type compatibility groups');
  }
  const keys = Object.keys(raw);
  if (keys.length > MAX_TYPE_GROUPS) {
    throw new Error('invalid type compatibility groups');
  }
  const map = new Map<string, string>();
  const record = raw as Record<string, unknown>;
  for (const typeName of keys) {
    const validType = validatePart(typeName, 'invalid type compatibility groups');
    const validGroup = validatePart(record[typeName], 'invalid type compatibility groups');
    map.set(validType, validGroup);
  }
  return map;
}

interface ParsedInventory {
  readonly complete: boolean;
  readonly byName: Map<string, ForeignKeyTypeDefinition>;
  readonly ambiguous: Map<string, ForeignKeyIdentity>;
}

function parseInventory(value: MigrationForeignKeyTypeFitSnapshot): ParsedInventory {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  const byName = new Map<string, ForeignKeyTypeDefinition>();
  const ambiguous = new Map<string, ForeignKeyIdentity>();

  for (let i = 0; i < value.foreignKeys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.foreignKeys, i)) {
      throw new Error('invalid inventory');
    }
    const entry = validateForeignKey(value.foreignKeys[i]!);
    const key = nameKey(entry);
    if (ambiguous.has(key)) continue;
    if (byName.has(key)) {
      const first = byName.get(key)!;
      byName.delete(key);
      ambiguous.set(key, stripTypes(first));
      continue;
    }
    byName.set(key, entry);
  }

  return { complete: value.complete, byName, ambiguous };
}

function pushInconclusive(
  target: ForeignKeyTypeFitInconclusive[],
  item: ForeignKeyTypeFitInconclusive,
): void {
  target.push(item);
  if (target.length > MAX_INCONCLUSIVE) {
    throw new Error('output limit exceeded');
  }
}

/**
 * Compares surviving foreign keys across normalized before/after migration inventories
 * using only explicit caller-provided type compatibility groups. Does not infer casts,
 * execute SQL, or modify migrations.
 */
export function compareMigrationForeignKeyTypeFit(
  input: MigrationForeignKeyTypeFitInput,
): MigrationForeignKeyTypeFitResult {
  if (!input || typeof input !== 'object') {
    throw new Error('invalid input');
  }
  const sources = validateSources(input.sources);
  const typeGroups = validateTypeGroups(input.typeCompatibilityGroups);
  const before = parseInventory(input.before);
  const after = parseInventory(input.after);

  const inconclusive: ForeignKeyTypeFitInconclusive[] = [];
  if (!before.complete) {
    pushInconclusive(inconclusive, {
      code: 'incomplete-inventory',
      detail: 'before inventory is incomplete',
      sources,
    });
  }
  if (!after.complete) {
    pushInconclusive(inconclusive, {
      code: 'incomplete-inventory',
      detail: 'after inventory is incomplete',
      sources,
    });
  }

  if (inconclusive.length > 0) {
    return {
      conclusive: false,
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
      inconclusive,
    };
  }

  const allAmbiguousKeys = new Set<string>([...before.ambiguous.keys(), ...after.ambiguous.keys()]);
  for (const key of [...allAmbiguousKeys].sort()) {
    const foreignKey = before.ambiguous.get(key) ?? after.ambiguous.get(key)!;
    pushInconclusive(inconclusive, {
      code: 'ambiguous-identity',
      detail: 'duplicate foreign key identity within inventory',
      foreignKey,
      sources,
    });
  }

  const sortedBeforeNames = [...before.byName.keys()].sort();
  const diagnostics: ForeignKeyTypeFitDiagnostic[] = [];

  for (const key of sortedBeforeNames) {
    if (allAmbiguousKeys.has(key)) continue;
    const previous = before.byName.get(key)!;
    const next = after.byName.get(key);
    if (!next) continue;

    if (fullKey(previous) !== fullKey(next)) {
      pushInconclusive(inconclusive, {
        code: 'ambiguous-identity',
        detail: 'foreign key definition changed between revisions',
        foreignKey: stripTypes(previous),
        sources,
      });
      continue;
    }

    const foreignKey = stripTypes(previous);
    for (let position = 0; position < previous.columns.length; position++) {
      const prevRefType = previous.columnTypes[position]!;
      const prevTargetType = previous.referencedColumnTypes[position]!;
      const nextRefType = next.columnTypes[position]!;
      const nextTargetType = next.referencedColumnTypes[position]!;

      const prevRefGroup = typeGroups.get(prevRefType);
      const prevTargetGroup = typeGroups.get(prevTargetType);
      const nextRefGroup = typeGroups.get(nextRefType);
      const nextTargetGroup = typeGroups.get(nextTargetType);

      if (
        prevRefGroup === undefined ||
        prevTargetGroup === undefined ||
        nextRefGroup === undefined ||
        nextTargetGroup === undefined
      ) {
        const missingSet = new Set<string>();
        if (prevRefGroup === undefined) missingSet.add(prevRefType);
        if (prevTargetGroup === undefined) missingSet.add(prevTargetType);
        if (nextRefGroup === undefined) missingSet.add(nextRefType);
        if (nextTargetGroup === undefined) missingSet.add(nextTargetType);
        pushInconclusive(inconclusive, {
          code: 'missing-type-group',
          detail: 'missing type compatibility group for column pair',
          foreignKey,
          position,
          missingTypes: [...missingSet].sort(),
          sources,
        });
        continue;
      }

      const wasCompatible = prevRefGroup === prevTargetGroup;
      const isCompatible = nextRefGroup === nextTargetGroup;
      if (wasCompatible && !isCompatible) {
        diagnostics.push({
          code: 'foreign-key-type-incompatible',
          foreignKey,
          position,
          referencingColumn: previous.columns[position]!,
          referencedColumn: previous.referencedColumns[position]!,
          before: {
            referencingType: prevRefType,
            referencedType: prevTargetType,
            referencingGroup: prevRefGroup,
            referencedGroup: prevTargetGroup,
          },
          after: {
            referencingType: nextRefType,
            referencedType: nextTargetType,
            referencingGroup: nextRefGroup,
            referencedGroup: nextTargetGroup,
          },
          sources,
        });
        if (diagnostics.length > MAX_DIAGNOSTICS) {
          throw new Error('output limit exceeded');
        }
      }
    }
  }

  inconclusive.sort((a, b) => {
    const aKey = nameKey(a.foreignKey!);
    const bKey = nameKey(b.foreignKey!);
    return aKey < bKey ? -1 : aKey > bKey ? 1 : (a.position ?? -1) - (b.position ?? -1);
  });

  return {
    conclusive: inconclusive.length === 0,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
