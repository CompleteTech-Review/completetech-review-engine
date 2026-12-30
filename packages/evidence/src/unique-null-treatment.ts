/** Offline comparison of explicit NULLS DISTINCT treatment changes on unchanged unique keys. */
import type { MigrationSource } from './migration-column-delta.js';

export type UniqueNullsTreatment = 'nulls-distinct' | 'nulls-not-distinct';

export interface UniqueColumnNullability {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  readonly nullable?: boolean;
}

export interface UniqueNullConstraintDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly columns?: readonly string[];
  readonly nullsTreatment?: UniqueNullsTreatment;
  readonly partial?: boolean;
  readonly expressions?: readonly string[];
}

export interface UniqueNullTreatmentInventory {
  readonly complete: boolean;
  readonly tables: readonly { readonly schema: string; readonly table: string }[];
  readonly columns: readonly UniqueColumnNullability[];
  readonly constraints: readonly UniqueNullConstraintDefinition[];
}

export interface UniqueNullTreatmentInput {
  readonly before: UniqueNullTreatmentInventory;
  readonly after: UniqueNullTreatmentInventory;
  readonly sources: readonly MigrationSource[];
}

export type UniqueNullTreatmentDiagnostic =
  | {
      readonly code: 'unique-null-treatment-tightened';
      readonly schema: string;
      readonly table: string;
      readonly columns: readonly string[];
      readonly nullableColumns: readonly string[];
      readonly from: 'nulls-distinct';
      readonly to: 'nulls-not-distinct';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-null-treatment-relaxed';
      readonly schema: string;
      readonly table: string;
      readonly columns: readonly string[];
      readonly nullableColumns: readonly string[];
      readonly from: 'nulls-not-distinct';
      readonly to: 'nulls-distinct';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-null-treatment-uncertain';
      readonly reason:
        | 'missing-nulls-treatment'
        | 'conflicting-nulls-treatment'
        | 'missing-nullability'
        | 'conflicting-nullability'
        | 'nullability-changed';
      readonly side?: 'before' | 'after';
      readonly schema: string;
      readonly table: string;
      readonly columns: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-null-treatment-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-null-treatment-unsupported';
      readonly side: 'before' | 'after';
      readonly reason:
        'partial-index' | 'expression-key' | 'unresolved-identity' | 'duplicate-column';
      readonly schema?: string;
      readonly table?: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10_000;
const MAX_COLUMNS_PER_KEY = 64;
const VERSION = '1.0.0';

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function isNullsTreatment(value: unknown): value is UniqueNullsTreatment {
  return value === 'nulls-distinct' || value === 'nulls-not-distinct';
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
  }).sort((a, b) => compareText(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

function tableKey(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function columnKey(schema: string, table: string, column: string): string {
  return JSON.stringify([schema, table, column]);
}

function membershipKey(schema: string, table: string, columns: readonly string[]): string {
  return JSON.stringify([schema, table, columns]);
}

type NullabilityState = 'nullable' | 'not-null' | 'missing' | 'conflict';

type TreatmentState = UniqueNullsTreatment | 'missing' | 'conflict';

interface AggregatedConstraint {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
  treatment: TreatmentState;
}

interface ParsedInventory {
  readonly tables: Set<string>;
  readonly nullability: Map<string, NullabilityState>;
  readonly keys: Map<string, AggregatedConstraint>;
  readonly unsupported: Extract<
    UniqueNullTreatmentDiagnostic,
    { code: 'unique-null-treatment-unsupported' }
  >[];
}

function mergeTreatment(
  current: TreatmentState,
  next: UniqueNullsTreatment | undefined,
): TreatmentState {
  if (current === 'conflict') return 'conflict';
  if (next === undefined) return current === 'missing' ? 'missing' : 'missing';
  if (current === 'missing') return next;
  return current === next ? current : 'conflict';
}

function mergeNullability(
  current: NullabilityState | undefined,
  next: boolean | undefined,
): NullabilityState {
  const incoming: NullabilityState =
    next === undefined ? 'missing' : next ? 'nullable' : 'not-null';
  if (!current) return incoming;
  if (current === 'conflict') return 'conflict';
  if (current === 'missing' || incoming === 'missing') return 'missing';
  return current === incoming ? current : 'conflict';
}

function readInventory(
  value: UniqueNullTreatmentInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
): ParsedInventory {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    !Array.isArray(value.columns) ||
    !Array.isArray(value.constraints)
  )
    throw new Error('invalid inventory');
  if (
    value.tables.length > LIMIT ||
    value.columns.length > LIMIT ||
    value.constraints.length > LIMIT
  )
    throw new Error('invalid inventory');

  const tables = new Set<string>();
  for (const table of value.tables) {
    if (!table || !text(table.schema) || !text(table.table)) throw new Error('invalid inventory');
    const key = tableKey(table.schema, table.table);
    if (tables.has(key)) throw new Error('invalid inventory');
    tables.add(key);
  }

  const nullability = new Map<string, NullabilityState>();
  for (const entry of value.columns) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !text(entry.schema) ||
      !text(entry.table) ||
      !text(entry.column)
    )
      throw new Error('invalid column');
    if (entry.nullable !== undefined && typeof entry.nullable !== 'boolean')
      throw new Error('invalid column');
    const key = columnKey(entry.schema, entry.table, entry.column);
    nullability.set(key, mergeNullability(nullability.get(key), entry.nullable));
  }

  const keys = new Map<string, AggregatedConstraint>();
  const unsupported: Extract<
    UniqueNullTreatmentDiagnostic,
    { code: 'unique-null-treatment-unsupported' }
  >[] = [];

  for (const constraint of value.constraints) {
    if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint))
      throw new Error('invalid constraint');
    if (constraint.partial !== undefined && typeof constraint.partial !== 'boolean')
      throw new Error('invalid constraint');
    if (
      constraint.expressions !== undefined &&
      (!Array.isArray(constraint.expressions) ||
        constraint.expressions.some((expr: unknown) => typeof expr !== 'string'))
    )
      throw new Error('invalid constraint');
    if (constraint.nullsTreatment !== undefined && !isNullsTreatment(constraint.nullsTreatment))
      throw new Error('invalid constraint');

    const schema = text(constraint.schema) ? constraint.schema : undefined;
    const table = text(constraint.table) ? constraint.table : undefined;
    const context = { ...(schema ? { schema } : {}), ...(table ? { table } : {}) };
    let reason:
      | Extract<
          UniqueNullTreatmentDiagnostic,
          { code: 'unique-null-treatment-unsupported' }
        >['reason']
      | undefined;

    if (!schema || !table || !text(constraint.name) || !Array.isArray(constraint.columns)) {
      reason = 'unresolved-identity';
    } else if (constraint.partial === true) {
      reason = 'partial-index';
    } else if ((constraint.expressions?.length ?? 0) > 0) {
      reason = 'expression-key';
    } else if (
      constraint.columns.length === 0 ||
      constraint.columns.length > MAX_COLUMNS_PER_KEY ||
      constraint.columns.some((column: unknown) => !text(column))
    ) {
      reason = 'unresolved-identity';
    } else if (new Set(constraint.columns).size !== constraint.columns.length) {
      reason = 'duplicate-column';
    }

    if (reason) {
      unsupported.push({
        code: 'unique-null-treatment-unsupported',
        side,
        reason,
        ...context,
        sources,
      });
      continue;
    }

    const columns = [...(constraint.columns as readonly string[])].sort(compareText);
    const key = membershipKey(schema!, table!, columns);
    const existing = keys.get(key);
    if (existing) {
      existing.treatment = mergeTreatment(existing.treatment, constraint.nullsTreatment);
    } else {
      keys.set(key, {
        schema: schema!,
        table: table!,
        columns,
        treatment: constraint.nullsTreatment ?? 'missing',
      });
    }
  }

  return { tables, nullability, keys, unsupported };
}

/**
 * Compares explicit NULLS DISTINCT treatment on unchanged ordinary unique keys
 * belonging to retained tables. Does not parse or execute SQL, inspect rows, or
 * predict existing data violations.
 */
export function compareUniqueNullTreatment(input: UniqueNullTreatmentInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly UniqueNullTreatmentDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);
  const diagnostics: UniqueNullTreatmentDiagnostic[] = [];

  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'unique-null-treatment-inventory-incomplete', side, sources });
  }

  const unsupported = [...before.unsupported, ...after.unsupported].sort((a, b) => {
    const left = JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.reason]);
    const right = JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.reason]);
    return compareText(left, right);
  });
  diagnostics.push(...unsupported);

  if (input.before.complete && input.after.complete) {
    const retained = new Set([...before.tables].filter((item) => after.tables.has(item)));
    const blockedTables = new Set<string>();
    let unresolvedIdentity = false;
    for (const item of [...before.unsupported, ...after.unsupported]) {
      if (item.reason === 'unresolved-identity') unresolvedIdentity = true;
      else if (item.schema && item.table) blockedTables.add(tableKey(item.schema, item.table));
    }

    if (!unresolvedIdentity) {
      const uncertain: Extract<
        UniqueNullTreatmentDiagnostic,
        { code: 'unique-null-treatment-uncertain' }
      >[] = [];
      const tightened: Extract<
        UniqueNullTreatmentDiagnostic,
        { code: 'unique-null-treatment-tightened' }
      >[] = [];
      const relaxed: Extract<
        UniqueNullTreatmentDiagnostic,
        { code: 'unique-null-treatment-relaxed' }
      >[] = [];

      const matchedKeys = [...before.keys.keys()]
        .filter((key) => after.keys.has(key))
        .sort(compareText);

      for (const key of matchedKeys) {
        const beforeKey = before.keys.get(key)!;
        const afterKey = after.keys.get(key)!;
        const tKey = tableKey(beforeKey.schema, beforeKey.table);
        if (!retained.has(tKey) || blockedTables.has(tKey)) continue;

        let treatmentUncertain = false;
        if (beforeKey.treatment === 'conflict' || beforeKey.treatment === 'missing') {
          uncertain.push({
            code: 'unique-null-treatment-uncertain',
            reason:
              beforeKey.treatment === 'conflict'
                ? 'conflicting-nulls-treatment'
                : 'missing-nulls-treatment',
            side: 'before',
            schema: beforeKey.schema,
            table: beforeKey.table,
            columns: beforeKey.columns,
            sources,
          });
          treatmentUncertain = true;
        }
        if (afterKey.treatment === 'conflict' || afterKey.treatment === 'missing') {
          uncertain.push({
            code: 'unique-null-treatment-uncertain',
            reason:
              afterKey.treatment === 'conflict'
                ? 'conflicting-nulls-treatment'
                : 'missing-nulls-treatment',
            side: 'after',
            schema: afterKey.schema,
            table: afterKey.table,
            columns: afterKey.columns,
            sources,
          });
          treatmentUncertain = true;
        }
        if (treatmentUncertain) continue;

        let hasConflict = false;
        let hasMissing = false;
        let hasChanged = false;
        const nullableColumns: string[] = [];

        for (const col of beforeKey.columns) {
          const cKey = columnKey(beforeKey.schema, beforeKey.table, col);
          const beforeNull = before.nullability.get(cKey) ?? 'missing';
          const afterNull = after.nullability.get(cKey) ?? 'missing';
          if (beforeNull === 'conflict' || afterNull === 'conflict') {
            hasConflict = true;
          } else if (beforeNull === 'missing' || afterNull === 'missing') {
            hasMissing = true;
          } else if (beforeNull !== afterNull) {
            hasChanged = true;
          } else if (beforeNull === 'nullable') {
            nullableColumns.push(col);
          }
        }

        if (hasConflict) {
          uncertain.push({
            code: 'unique-null-treatment-uncertain',
            reason: 'conflicting-nullability',
            schema: beforeKey.schema,
            table: beforeKey.table,
            columns: beforeKey.columns,
            sources,
          });
          continue;
        }
        if (hasMissing) {
          uncertain.push({
            code: 'unique-null-treatment-uncertain',
            reason: 'missing-nullability',
            schema: beforeKey.schema,
            table: beforeKey.table,
            columns: beforeKey.columns,
            sources,
          });
          continue;
        }

        if (beforeKey.treatment === afterKey.treatment) continue;

        if (hasChanged) {
          uncertain.push({
            code: 'unique-null-treatment-uncertain',
            reason: 'nullability-changed',
            schema: beforeKey.schema,
            table: beforeKey.table,
            columns: beforeKey.columns,
            sources,
          });
          continue;
        }

        if (nullableColumns.length === 0) continue;

        if (
          beforeKey.treatment === 'nulls-distinct' &&
          afterKey.treatment === 'nulls-not-distinct'
        ) {
          tightened.push({
            code: 'unique-null-treatment-tightened',
            schema: beforeKey.schema,
            table: beforeKey.table,
            columns: beforeKey.columns,
            nullableColumns,
            from: 'nulls-distinct',
            to: 'nulls-not-distinct',
            sources,
          });
        } else if (
          beforeKey.treatment === 'nulls-not-distinct' &&
          afterKey.treatment === 'nulls-distinct'
        ) {
          relaxed.push({
            code: 'unique-null-treatment-relaxed',
            schema: beforeKey.schema,
            table: beforeKey.table,
            columns: beforeKey.columns,
            nullableColumns,
            from: 'nulls-not-distinct',
            to: 'nulls-distinct',
            sources,
          });
        }
      }

      uncertain.sort((a, b) => {
        const left = JSON.stringify([a.schema, a.table, a.columns, a.side ?? '', a.reason]);
        const right = JSON.stringify([b.schema, b.table, b.columns, b.side ?? '', b.reason]);
        return compareText(left, right);
      });
      diagnostics.push(...uncertain, ...tightened, ...relaxed);
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
