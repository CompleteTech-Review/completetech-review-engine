/** Offline comparison of insert dependency cycles under immediate, non-deferrable foreign keys. */
export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationForeignKeyCycleTable {
  readonly schema: string;
  readonly table: string;
}

export interface MigrationForeignKeyCycleConstraint {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly columns: readonly string[];
  readonly columnNullability: readonly ('nullable' | 'nonnullable' | 'unknown')[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
  /** Only not-deferrable constraints provide an unavoidable immediate insert edge. */
  readonly deferral: 'not-deferrable' | 'deferrable' | 'unknown';
  /** Caller confirms ordered source-to-target column correspondence. */
  readonly columnMapping: 'verified' | 'ambiguous';
}

export interface MigrationForeignKeyCycleSnapshot {
  readonly complete: boolean;
  readonly tables: readonly MigrationForeignKeyCycleTable[];
  readonly foreignKeys: readonly MigrationForeignKeyCycleConstraint[];
}

export interface MigrationForeignKeyDeferralFitInput {
  readonly before: MigrationForeignKeyCycleSnapshot;
  readonly after: MigrationForeignKeyCycleSnapshot;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeyCycleEdge {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly referencedSchema: string;
  readonly referencedTable: string;
}

export interface MigrationForeignKeyDeferralFitDiagnostic {
  readonly code: 'immediate-insert-cycle-introduced';
  readonly tables: readonly MigrationForeignKeyCycleTable[];
  /** Closed directed cycle; each edge points from the referencing table to its required parent. */
  readonly witness: readonly MigrationForeignKeyCycleEdge[];
  readonly sources: readonly MigrationSource[];
}

export type MigrationForeignKeyDeferralFitInconclusiveReason =
  | 'incomplete-inventory'
  | 'ambiguous-column-mapping'
  | 'unknown-column-nullability'
  | 'unknown-deferral';

export interface MigrationForeignKeyDeferralFitResult {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyDeferralFitDiagnostic[];
  readonly inconclusive: readonly {
    readonly code: MigrationForeignKeyDeferralFitInconclusiveReason;
    readonly side: 'before' | 'after' | 'both';
    readonly sources: readonly MigrationSource[];
  }[];
}

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const MAX_SOURCES = 100;
const VERSION = '1.0.0';

type Table = MigrationForeignKeyCycleTable;
type Constraint = MigrationForeignKeyCycleConstraint;
const text = (value: unknown, max = 256): value is string =>
  typeof value === 'string' &&
  !!value.trim() &&
  value === value.trim() &&
  value.length <= max &&
  ![...value].some((c) => {
    const n = c.charCodeAt(0);
    return n < 32 || (n >= 127 && n <= 159);
  });
const tableKey = (value: Table) => JSON.stringify([value.schema, value.table]);
const constraintKey = (value: Constraint) =>
  JSON.stringify([value.schema, value.table, value.name]);
function validateSources(raw: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_SOURCES)
    throw new Error('invalid sources');
  const result = raw
    .map((source) => {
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
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid sources');
  return result;
}
function normalizeTable(raw: unknown): Table {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid table');
  const item = raw as Record<string, unknown>;
  if (!text(item.schema) || !text(item.table)) throw new Error('invalid table');
  return { schema: item.schema, table: item.table };
}
function normalizeConstraint(raw: unknown): Constraint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid foreign key');
  const item = raw as Record<string, unknown>;
  if (
    !text(item.schema) ||
    !text(item.table) ||
    !text(item.name) ||
    !text(item.referencedSchema) ||
    !text(item.referencedTable) ||
    !['not-deferrable', 'deferrable', 'unknown'].includes(item.deferral as string) ||
    !['verified', 'ambiguous'].includes(item.columnMapping as string)
  )
    throw new Error('invalid foreign key');
  if (
    !Array.isArray(item.columns) ||
    !Array.isArray(item.referencedColumns) ||
    !Array.isArray(item.columnNullability) ||
    item.columns.length < 1 ||
    item.columns.length > MAX_COLUMNS ||
    item.columns.length !== item.referencedColumns.length ||
    item.columns.length !== item.columnNullability.length
  )
    throw new Error('invalid foreign key columns');
  const columns = item.columns.map((x) => {
    if (!text(x)) throw new Error('invalid foreign key columns');
    return x;
  });
  const referencedColumns = item.referencedColumns.map((x) => {
    if (!text(x)) throw new Error('invalid foreign key columns');
    return x;
  });
  const columnNullability = item.columnNullability.map((x) => {
    if (!['nullable', 'nonnullable', 'unknown'].includes(x as string))
      throw new Error('invalid foreign key nullability');
    return x as Constraint['columnNullability'][number];
  });
  if (
    new Set(columns).size !== columns.length ||
    new Set(referencedColumns).size !== referencedColumns.length
  )
    throw new Error('duplicate foreign key column');
  return {
    schema: item.schema,
    table: item.table,
    name: item.name,
    columns,
    columnNullability,
    referencedSchema: item.referencedSchema,
    referencedTable: item.referencedTable,
    referencedColumns,
    deferral: item.deferral as Constraint['deferral'],
    columnMapping: item.columnMapping as Constraint['columnMapping'],
  };
}
function inventory(raw: MigrationForeignKeyCycleSnapshot) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    typeof raw.complete !== 'boolean' ||
    !Array.isArray(raw.tables) ||
    !Array.isArray(raw.foreignKeys) ||
    raw.tables.length > LIMIT ||
    raw.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const tables = raw.tables
    .map(normalizeTable)
    .sort((a, b) => tableKey(a).localeCompare(tableKey(b)));
  if (new Set(tables.map(tableKey)).size !== tables.length) throw new Error('duplicate table');
  const known = new Set(tables.map(tableKey));
  const constraints = raw.foreignKeys
    .map(normalizeConstraint)
    .sort((a, b) => constraintKey(a).localeCompare(constraintKey(b)));
  if (new Set(constraints.map(constraintKey)).size !== constraints.length)
    throw new Error('duplicate foreign key identity');
  for (const fk of constraints)
    if (
      !known.has(tableKey(fk)) ||
      !known.has(tableKey({ schema: fk.referencedSchema, table: fk.referencedTable }))
    )
      throw new Error('foreign key references unknown table');
  return { tables, constraints };
}
function components(tables: readonly Table[], edges: readonly Constraint[]): Table[][] {
  const byKey = new Map(tables.map((table) => [tableKey(table), table]));
  const adjacency = new Map<string, string[]>(tables.map((table) => [tableKey(table), []]));
  for (const edge of edges)
    adjacency
      .get(tableKey(edge))!
      .push(tableKey({ schema: edge.referencedSchema, table: edge.referencedTable }));
  for (const values of adjacency.values()) values.sort();
  let nextIndex = 0;
  const index = new Map<string, number>(),
    low = new Map<string, number>(),
    stack: string[] = [],
    onStack = new Set<string>(),
    result: Table[][] = [];
  const visit = (node: string) => {
    index.set(node, nextIndex);
    low.set(node, nextIndex++);
    stack.push(node);
    onStack.add(node);
    for (const target of adjacency.get(node) ?? []) {
      if (!index.has(target)) {
        visit(target);
        low.set(node, Math.min(low.get(node)!, low.get(target)!));
      } else if (onStack.has(target)) low.set(node, Math.min(low.get(node)!, index.get(target)!));
    }
    if (low.get(node) === index.get(node)) {
      const members: Table[] = [];
      let item: string;
      do {
        item = stack.pop()!;
        onStack.delete(item);
        members.push(byKey.get(item)!);
      } while (item !== node);
      members.sort((a, b) => tableKey(a).localeCompare(tableKey(b)));
      result.push(members);
    }
  };
  for (const node of [...byKey.keys()].sort()) if (!index.has(node)) visit(node);
  return result;
}
function witness(
  members: readonly Table[],
  edges: readonly Constraint[],
): MigrationForeignKeyCycleEdge[] {
  const allowed = new Set(members.map(tableKey));
  const candidates = edges
    .filter(
      (e) =>
        allowed.has(tableKey(e)) &&
        allowed.has(tableKey({ schema: e.referencedSchema, table: e.referencedTable })),
    )
    .sort((a, b) => constraintKey(a).localeCompare(constraintKey(b)));
  const adjacency = new Map<string, Constraint[]>();
  for (const edge of candidates) {
    const key = tableKey(edge);
    adjacency.set(key, [...(adjacency.get(key) ?? []), edge]);
  }
  for (const start of [...allowed].sort()) {
    const path: Constraint[] = [],
      active = new Set([start]);
    const search = (node: string): boolean => {
      for (const edge of adjacency.get(node) ?? []) {
        const target = tableKey({ schema: edge.referencedSchema, table: edge.referencedTable });
        path.push(edge);
        if (target === start) return true;
        if (!active.has(target)) {
          active.add(target);
          if (search(target)) return true;
          active.delete(target);
        }
        path.pop();
      }
      return false;
    };
    if (search(start))
      return path.map((e) => ({
        schema: e.schema,
        table: e.table,
        constraint: e.name,
        referencedSchema: e.referencedSchema,
        referencedTable: e.referencedTable,
      }));
  }
  return [];
}

/** Finds newly unavoidable insert cycles using only verified, nonnullable, non-deferrable edges. */
export function compareMigrationForeignKeyDeferralFit(
  input: MigrationForeignKeyDeferralFitInput,
): MigrationForeignKeyDeferralFitResult {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = validateSources(input.sources),
    before = inventory(input.before),
    after = inventory(input.after);
  const inconclusive: MigrationForeignKeyDeferralFitResult['inconclusive'][number][] = [];
  if (!input.before.complete || !input.after.complete)
    inconclusive.push({
      code: 'incomplete-inventory',
      side:
        !input.before.complete && !input.after.complete
          ? 'both'
          : !input.before.complete
            ? 'before'
            : 'after',
      sources,
    });
  for (const [side, data] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (data.constraints.some((fk) => fk.columnMapping === 'ambiguous'))
      inconclusive.push({ code: 'ambiguous-column-mapping', side, sources });
    if (data.constraints.some((fk) => fk.columnNullability.includes('unknown')))
      inconclusive.push({ code: 'unknown-column-nullability', side, sources });
    if (data.constraints.some((fk) => fk.deferral === 'unknown'))
      inconclusive.push({ code: 'unknown-deferral', side, sources });
  }
  const diagnostics: MigrationForeignKeyDeferralFitDiagnostic[] = [];
  if (inconclusive.length === 0) {
    const afterTables = new Set(after.tables.map(tableKey));
    const retained = before.tables.filter((table) => afterTables.has(tableKey(table)));
    const retainedKeys = new Set(retained.map(tableKey));
    const beforeEdges = before.constraints.filter(
      (fk) =>
        fk.deferral === 'not-deferrable' &&
        fk.columnMapping === 'verified' &&
        fk.columnNullability.every((n) => n === 'nonnullable') &&
        retainedKeys.has(tableKey(fk)) &&
        retainedKeys.has(tableKey({ schema: fk.referencedSchema, table: fk.referencedTable })),
    );
    const afterEdges = after.constraints.filter(
      (fk) =>
        fk.deferral === 'not-deferrable' &&
        fk.columnMapping === 'verified' &&
        fk.columnNullability.every((n) => n === 'nonnullable') &&
        retainedKeys.has(tableKey(fk)) &&
        retainedKeys.has(tableKey({ schema: fk.referencedSchema, table: fk.referencedTable })),
    );
    const beforeScc = components(retained, beforeEdges),
      afterScc = components(retained, afterEdges);
    const priorMembership = new Map<string, string>();
    for (const group of beforeScc)
      for (const table of group)
        priorMembership.set(tableKey(table), group.map(tableKey).join('|'));
    for (const group of afterScc) {
      const cyclic =
        group.length > 1 ||
        afterEdges.some(
          (edge) =>
            tableKey(edge) === tableKey(group[0]!) &&
            tableKey({ schema: edge.referencedSchema, table: edge.referencedTable }) ===
              tableKey(group[0]!),
        );
      if (
        !cyclic ||
        group.every(
          (table) => priorMembership.get(tableKey(table)) === group.map(tableKey).join('|'),
        )
      )
        continue;
      const proof = witness(group, afterEdges);
      if (proof.length)
        diagnostics.push({
          code: 'immediate-insert-cycle-introduced',
          tables: group,
          witness: proof,
          sources,
        });
    }
  }
  diagnostics.sort((a, b) =>
    a.tables.map(tableKey).join('|').localeCompare(b.tables.map(tableKey).join('|')),
  );
  inconclusive.sort((a, b) => a.code.localeCompare(b.code) || a.side.localeCompare(b.side));
  return {
    conclusive: inconclusive.length === 0,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
