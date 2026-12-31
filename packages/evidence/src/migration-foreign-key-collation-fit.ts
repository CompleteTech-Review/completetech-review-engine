/** Offline comparison of foreign key column collation compatibility on caller-normalized inventories. */
export interface ForeignKeyIdentity {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface ForeignKeyCollationDefinition extends ForeignKeyIdentity {
  readonly columnCollations: readonly string[];
  readonly referencedColumnCollations: readonly string[];
}

export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationForeignKeyCollationFitSnapshot {
  readonly complete: boolean;
  readonly foreignKeys: readonly ForeignKeyCollationDefinition[];
}

export interface CollationCompatibilityGroupEntry {
  readonly collation: string;
  readonly group: string;
}

export interface MigrationForeignKeyCollationFitInput {
  readonly before: MigrationForeignKeyCollationFitSnapshot;
  readonly after: MigrationForeignKeyCollationFitSnapshot;
  /** Caller-supplied mappings from normalized collation name to compatibility group identifier. */
  readonly collationCompatibilityGroups: readonly CollationCompatibilityGroupEntry[];
  readonly sources: readonly MigrationSource[];
}

export interface ForeignKeyPairCollationState {
  readonly referencingCollation: string;
  readonly referencedCollation: string;
  readonly referencingGroup: string;
  readonly referencedGroup: string;
}

export interface ForeignKeyCollationFitDiagnostic {
  readonly code: 'foreign-key-collation-incompatible';
  readonly foreignKey: ForeignKeyIdentity;
  /** Zero-indexed position within the ordered referencing and referenced column lists. */
  readonly position: number;
  readonly referencingColumn: string;
  readonly referencedColumn: string;
  readonly before: ForeignKeyPairCollationState;
  readonly after: ForeignKeyPairCollationState;
  readonly sources: readonly MigrationSource[];
}

export type ForeignKeyCollationFitInconclusiveReason =
  | 'incomplete-inventory'
  | 'ambiguous-identity'
  | 'missing-collation-group'
  | 'conflicting-collation-group';

export interface ForeignKeyCollationFitInconclusive {
  readonly code: ForeignKeyCollationFitInconclusiveReason;
  readonly detail: string;
  readonly foreignKey?: ForeignKeyIdentity;
  readonly position?: number;
  readonly missingCollations?: readonly string[];
  readonly conflictingCollations?: readonly string[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeyCollationFitResult {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly ForeignKeyCollationFitDiagnostic[];
  readonly inconclusive: readonly ForeignKeyCollationFitInconclusive[];
}

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_INCONCLUSIVE = 10000;
const MAX_COLUMNS = 64;
const MAX_COLLATION_GROUPS = 10000;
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

function validateForeignKey(value: ForeignKeyCollationDefinition): ForeignKeyCollationDefinition {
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
  const columnCollations = validateStringArray(
    value.columnCollations,
    columns.length,
    false,
    'invalid arity',
  );
  const referencedColumnCollations = validateStringArray(
    value.referencedColumnCollations,
    referencedColumns.length,
    false,
    'invalid arity',
  );
  return {
    schema,
    table,
    constraint,
    columns,
    columnCollations,
    referencedSchema,
    referencedTable,
    referencedColumns,
    referencedColumnCollations,
  };
}

function stripCollations(value: ForeignKeyCollationDefinition): ForeignKeyIdentity {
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

interface ParsedCollationGroups {
  readonly groups: Map<string, string>;
  readonly conflicts: Set<string>;
}

function validateCollationGroups(raw: unknown): ParsedCollationGroups {
  if (!Array.isArray(raw) || raw.length > MAX_COLLATION_GROUPS) {
    throw new Error('invalid collation compatibility groups');
  }
  const groups = new Map<string, string>();
  const conflicts = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      throw new Error('invalid collation compatibility groups');
    }
    const entry = raw[i] as unknown;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid collation compatibility groups');
    }
    const record = entry as Record<string, unknown>;
    const collation = validatePart(record.collation, 'invalid collation compatibility groups');
    const group = validatePart(record.group, 'invalid collation compatibility groups');
    if (conflicts.has(collation)) continue;
    const existing = groups.get(collation);
    if (existing !== undefined && existing !== group) {
      groups.delete(collation);
      conflicts.add(collation);
      continue;
    }
    groups.set(collation, group);
  }
  return { groups, conflicts };
}

interface ParsedInventory {
  readonly complete: boolean;
  readonly byName: Map<string, ForeignKeyCollationDefinition>;
  readonly ambiguous: Map<string, ForeignKeyIdentity>;
}

function parseInventory(value: MigrationForeignKeyCollationFitSnapshot): ParsedInventory {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  const byName = new Map<string, ForeignKeyCollationDefinition>();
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
      ambiguous.set(key, stripCollations(first));
      continue;
    }
    byName.set(key, entry);
  }

  return { complete: value.complete, byName, ambiguous };
}

function pushInconclusive(
  target: ForeignKeyCollationFitInconclusive[],
  item: ForeignKeyCollationFitInconclusive,
): void {
  target.push(item);
  if (target.length > MAX_INCONCLUSIVE) {
    throw new Error('output limit exceeded');
  }
}

/**
 * Compares surviving foreign keys across normalized before/after migration inventories
 * using only explicit caller-provided collation compatibility groups. Does not infer
 * compatibility from distinct or identical collation names, execute SQL, or modify migrations.
 */
export function compareMigrationForeignKeyCollationFit(
  input: MigrationForeignKeyCollationFitInput,
): MigrationForeignKeyCollationFitResult {
  if (!input || typeof input !== 'object') {
    throw new Error('invalid input');
  }
  const sources = validateSources(input.sources);
  const { groups: collationGroups, conflicts: conflictingGroups } = validateCollationGroups(
    input.collationCompatibilityGroups,
  );
  const before = parseInventory(input.before);
  const after = parseInventory(input.after);

  const inconclusive: ForeignKeyCollationFitInconclusive[] = [];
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
  const diagnostics: ForeignKeyCollationFitDiagnostic[] = [];

  for (const key of sortedBeforeNames) {
    if (allAmbiguousKeys.has(key)) continue;
    const previous = before.byName.get(key)!;
    const next = after.byName.get(key);
    if (!next) continue;

    if (fullKey(previous) !== fullKey(next)) {
      pushInconclusive(inconclusive, {
        code: 'ambiguous-identity',
        detail: 'foreign key definition changed between revisions',
        foreignKey: stripCollations(previous),
        sources,
      });
      continue;
    }

    const foreignKey = stripCollations(previous);
    for (let position = 0; position < previous.columns.length; position++) {
      const prevRefCollation = previous.columnCollations[position]!;
      const prevTargetCollation = previous.referencedColumnCollations[position]!;
      const nextRefCollation = next.columnCollations[position]!;
      const nextTargetCollation = next.referencedColumnCollations[position]!;

      const pairCollations = [
        prevRefCollation,
        prevTargetCollation,
        nextRefCollation,
        nextTargetCollation,
      ];
      const conflictingSet = new Set<string>();
      const missingSet = new Set<string>();
      for (const collation of pairCollations) {
        if (conflictingGroups.has(collation)) {
          conflictingSet.add(collation);
        } else if (!collationGroups.has(collation)) {
          missingSet.add(collation);
        }
      }

      if (conflictingSet.size > 0) {
        pushInconclusive(inconclusive, {
          code: 'conflicting-collation-group',
          detail: 'conflicting collation compatibility group for column pair',
          foreignKey,
          position,
          conflictingCollations: [...conflictingSet].sort(),
          sources,
        });
      }
      if (missingSet.size > 0) {
        pushInconclusive(inconclusive, {
          code: 'missing-collation-group',
          detail: 'missing collation compatibility group for column pair',
          foreignKey,
          position,
          missingCollations: [...missingSet].sort(),
          sources,
        });
      }
      if (conflictingSet.size > 0 || missingSet.size > 0) {
        continue;
      }

      const prevRefGroup = collationGroups.get(prevRefCollation)!;
      const prevTargetGroup = collationGroups.get(prevTargetCollation)!;
      const nextRefGroup = collationGroups.get(nextRefCollation)!;
      const nextTargetGroup = collationGroups.get(nextTargetCollation)!;

      const wasCompatible = prevRefGroup === prevTargetGroup;
      const isCompatible = nextRefGroup === nextTargetGroup;
      if (wasCompatible && !isCompatible) {
        diagnostics.push({
          code: 'foreign-key-collation-incompatible',
          foreignKey,
          position,
          referencingColumn: previous.columns[position]!,
          referencedColumn: previous.referencedColumns[position]!,
          before: {
            referencingCollation: prevRefCollation,
            referencedCollation: prevTargetCollation,
            referencingGroup: prevRefGroup,
            referencedGroup: prevTargetGroup,
          },
          after: {
            referencingCollation: nextRefCollation,
            referencedCollation: nextTargetCollation,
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
    const aKey = a.foreignKey ? nameKey(a.foreignKey) : '';
    const bKey = b.foreignKey ? nameKey(b.foreignKey) : '';
    if (aKey !== bKey) return aKey < bKey ? -1 : 1;
    const aPos = a.position ?? -1;
    const bPos = b.position ?? -1;
    if (aPos !== bPos) return aPos - bPos;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });

  return {
    conclusive: inconclusive.length === 0,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
