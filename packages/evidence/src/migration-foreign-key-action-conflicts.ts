/** Offline comparison of normalized foreign key inventories for competing ON DELETE actions. */
export type ReferentialAction = 'NO ACTION' | 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'SET DEFAULT';

export type RetainingAction = 'SET NULL' | 'SET DEFAULT';

export interface ForeignKeyIdentity {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface ForeignKeyDefinition extends ForeignKeyIdentity {
  readonly onDelete: ReferentialAction;
  readonly onUpdate: ReferentialAction;
}

export interface ForeignKeyMapping {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface ForeignKeyActionDeclaration extends ForeignKeyIdentity {
  readonly onDelete: ReferentialAction;
}

export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationForeignKeyActionConflictInput {
  readonly before: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
  readonly sources: readonly MigrationSource[];
}

export type MigrationForeignKeyActionConflictDiagnostic =
  | {
      readonly code: 'conflicting-on-delete-actions';
      readonly mapping: ForeignKeyMapping;
      readonly foreignKeys: readonly [ForeignKeyActionDeclaration, ForeignKeyActionDeclaration];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-action-conflict-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';
const REFERENTIAL_ACTIONS = new Set<ReferentialAction>([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatePart(part: unknown): string {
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
  return part;
}

function validateColumns(value: unknown, requireUnique: boolean): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS)
    throw new Error('invalid identity');
  const seen = requireUnique ? new Set<string>() : undefined;
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const column = validatePart(value[i]);
    if (seen) {
      if (seen.has(column)) throw new Error('invalid identity');
      seen.add(column);
    }
    result.push(column);
  }
  return result;
}

function identity(value: ForeignKeyIdentity): ForeignKeyIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const schema = validatePart(value.schema);
  const table = validatePart(value.table);
  const constraint = validatePart(value.constraint);
  const columns = validateColumns(value.columns, true);
  const referencedSchema = validatePart(value.referencedSchema);
  const referencedTable = validatePart(value.referencedTable);
  const referencedColumns = validateColumns(value.referencedColumns, false);
  if (columns.length !== referencedColumns.length) throw new Error('invalid identity');
  return {
    schema,
    table,
    constraint,
    columns,
    referencedSchema,
    referencedTable,
    referencedColumns,
  };
}

function validateAction(value: unknown): ReferentialAction {
  if (typeof value !== 'string' || !REFERENTIAL_ACTIONS.has(value as ReferentialAction))
    throw new Error('invalid referential action');
  return value as ReferentialAction;
}

function isRetainingAction(action: ReferentialAction): action is RetainingAction {
  return action === 'SET NULL' || action === 'SET DEFAULT';
}

function nameKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([value.schema, value.table, value.constraint]);
}

function mappingKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([
    value.schema,
    value.table,
    value.columns,
    value.referencedSchema,
    value.referencedTable,
    value.referencedColumns,
  ]);
}

function toMapping(value: ForeignKeyIdentity): ForeignKeyMapping {
  return {
    schema: value.schema,
    table: value.table,
    columns: [...value.columns],
    referencedSchema: value.referencedSchema,
    referencedTable: value.referencedTable,
    referencedColumns: [...value.referencedColumns],
  };
}

function toDeclaration(value: ForeignKeyDefinition): ForeignKeyActionDeclaration {
  return {
    ...identity(value),
    onDelete: value.onDelete,
  };
}

function parseSources(inputSources: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(inputSources) || inputSources.length === 0 || inputSources.length > 100)
    throw new Error('invalid input');
  const sources = Array.from(inputSources, (source: MigrationSource) => {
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
  }).sort((a, b) => compareText(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

interface ParsedInventory {
  readonly complete: boolean;
  readonly byMapping: Map<string, ForeignKeyDefinition[]>;
}

function parseInventory(value: MigrationForeignKeyActionConflictInput['before']): ParsedInventory {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const seenNames = new Set<string>();
  const byMapping = new Map<string, ForeignKeyDefinition[]>();
  for (let i = 0; i < value.foreignKeys.length; i++) {
    const entry = value.foreignKeys[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid inventory');
    const id = identity(entry);
    const onDelete = validateAction(entry.onDelete);
    const onUpdate = validateAction(entry.onUpdate);
    const name = nameKey(id);
    if (seenNames.has(name)) throw new Error('conflicting identity');
    seenNames.add(name);
    const mapping = mappingKey(id);
    let group = byMapping.get(mapping);
    if (!group) {
      group = [];
      byMapping.set(mapping, group);
    }
    group.push({ ...id, onDelete, onUpdate });
  }
  for (const group of byMapping.values()) {
    group.sort((a, b) => compareText(a.constraint, b.constraint));
  }
  return { complete: value.complete, byMapping };
}

interface ConflictPair {
  readonly exactKey: string;
  readonly retainAction: RetainingAction;
  readonly cascade: ForeignKeyDefinition;
  readonly retaining: ForeignKeyDefinition;
}

function collectConflictPairs(entries: readonly ForeignKeyDefinition[]): ConflictPair[] {
  const cascades: ForeignKeyDefinition[] = [];
  const retainers: ForeignKeyDefinition[] = [];
  for (const entry of entries) {
    if (entry.onDelete === 'CASCADE') cascades.push(entry);
    else if (isRetainingAction(entry.onDelete)) retainers.push(entry);
  }
  if (cascades.length * retainers.length > MAX_DIAGNOSTICS)
    throw new Error('output limit exceeded');
  const pairs: ConflictPair[] = [];
  for (const cascade of cascades) {
    for (const retaining of retainers) {
      pairs.push({
        exactKey: JSON.stringify([cascade.constraint, retaining.constraint, retaining.onDelete]),
        retainAction: retaining.onDelete as RetainingAction,
        cascade,
        retaining,
      });
    }
  }
  pairs.sort(
    (a, b) =>
      compareText(a.cascade.constraint, b.cascade.constraint) ||
      compareText(a.retaining.constraint, b.retaining.constraint),
  );
  return pairs;
}

/**
 * Reports competing ON DELETE intent (CASCADE vs SET NULL / SET DEFAULT) introduced
 * on identical ordered child-to-parent column mappings. Does not predict database
 * trigger ordering or execute SQL.
 *
 * Source references and inventory completeness must be established by the caller.
 */
export function compareMigrationForeignKeyActionConflicts(
  input: MigrationForeignKeyActionConflictInput,
): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyActionConflictDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const sources = parseSources(input.sources);
  const before = parseInventory(input.before);
  const after = parseInventory(input.after);

  if (!before.complete || !after.complete) {
    return {
      conclusive: false,
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'foreign-key-action-conflict-inventory-incomplete',
          side:
            !before.complete && !after.complete ? 'both' : !before.complete ? 'before' : 'after',
          sources,
        },
      ],
    };
  }

  const mappingKeys = [...after.byMapping.keys()].sort(compareText);
  const diagnostics: MigrationForeignKeyActionConflictDiagnostic[] = [];

  for (const key of mappingKeys) {
    const afterPairs = collectConflictPairs(after.byMapping.get(key)!);
    if (afterPairs.length === 0) continue;

    const beforeEntries = before.byMapping.get(key);
    const beforePairs = beforeEntries ? collectConflictPairs(beforeEntries) : [];

    // First match exact (cascade constraint, retaining constraint, retaining action) pairs.
    const beforeByExact = new Set(beforePairs.map((pair) => pair.exactKey));
    const unmatchedBeforeCounts = new Map<RetainingAction, number>();
    const afterExactMatched = new Set<string>();

    for (const pair of afterPairs) {
      if (beforeByExact.has(pair.exactKey)) {
        afterExactMatched.add(pair.exactKey);
      }
    }

    for (const pair of beforePairs) {
      if (!afterExactMatched.has(pair.exactKey)) {
        unmatchedBeforeCounts.set(
          pair.retainAction,
          (unmatchedBeforeCounts.get(pair.retainAction) ?? 0) + 1,
        );
      }
    }

    for (const pair of afterPairs) {
      if (afterExactMatched.has(pair.exactKey)) continue;
      const available = unmatchedBeforeCounts.get(pair.retainAction) ?? 0;
      if (available > 0) {
        // Suppress pre-existing conflict pairs carried through constraint renames.
        unmatchedBeforeCounts.set(pair.retainAction, available - 1);
        continue;
      }
      diagnostics.push({
        code: 'conflicting-on-delete-actions',
        mapping: toMapping(pair.cascade),
        foreignKeys: [toDeclaration(pair.cascade), toDeclaration(pair.retaining)],
        sources,
      });
      if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
    }
  }

  return {
    conclusive: true,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
