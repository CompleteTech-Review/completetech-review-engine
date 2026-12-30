/** Offline comparison of caller-normalized declared unique constraint inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface UniqueConstraintDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly columns?: readonly string[];
  readonly partial?: boolean;
  readonly expressions?: readonly string[];
}

export interface UniqueConstraintInventory {
  readonly complete: boolean;
  readonly tables: readonly { readonly schema: string; readonly table: string }[];
  readonly constraints: readonly UniqueConstraintDefinition[];
}

export interface MigrationUniqueConstraintsInput {
  readonly before: UniqueConstraintInventory;
  readonly after: UniqueConstraintInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationUniqueConstraintDiagnostic =
  | {
      readonly code: 'unique-constraint-added';
      readonly schema: string;
      readonly table: string;
      readonly columns: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-constraint-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-constraint-unsupported';
      readonly side: 'before' | 'after';
      readonly reason:
        'partial-index' | 'expression-key' | 'unresolved-identity' | 'duplicate-column';
      readonly schema?: string;
      readonly table?: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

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
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

interface NormalizedConstraint {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
}

function inventory(
  value: UniqueConstraintInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    !Array.isArray(value.constraints)
  )
    throw new Error('invalid inventory');
  if (value.tables.length > LIMIT || value.constraints.length > LIMIT)
    throw new Error('invalid inventory');
  const tables = new Set<string>();
  for (const table of value.tables) {
    if (!table || !text(table.schema) || !text(table.table)) throw new Error('invalid inventory');
    const key = tableKey(table.schema, table.table);
    if (tables.has(key)) throw new Error('invalid inventory');
    tables.add(key);
  }
  const supported: NormalizedConstraint[] = [];
  const unsupported: Extract<
    MigrationUniqueConstraintDiagnostic,
    { code: 'unique-constraint-unsupported' }
  >[] = [];
  for (const constraint of value.constraints) {
    if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint))
      throw new Error('invalid constraint');
    const schema = text(constraint.schema) ? constraint.schema : undefined;
    const table = text(constraint.table) ? constraint.table : undefined;
    const context = { ...(schema ? { schema } : {}), ...(table ? { table } : {}) };
    let reason:
      | Extract<
          MigrationUniqueConstraintDiagnostic,
          { code: 'unique-constraint-unsupported' }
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
      constraint.columns.some((column: unknown) => !text(column))
    ) {
      reason = 'unresolved-identity';
    } else if (new Set(constraint.columns).size !== constraint.columns.length) {
      reason = 'duplicate-column';
    }
    if (reason) {
      unsupported.push({
        code: 'unique-constraint-unsupported',
        side,
        reason,
        ...context,
        sources,
      });
      continue;
    }
    const columns = [...(constraint.columns as readonly string[])].sort();
    supported.push({ schema: schema!, table: table!, columns });
  }
  return { supported, unsupported, tables };
}

function tableKey(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function membershipKey(value: NormalizedConstraint): string {
  return JSON.stringify([value.schema, value.table, value.columns]);
}

/** Compares declared uniqueness only; it does not inspect rows or execute SQL. */
export function compareMigrationUniqueConstraints(input: MigrationUniqueConstraintsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationUniqueConstraintDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before, 'before', sources);
  const after = inventory(input.after, 'after', sources);
  const diagnostics: MigrationUniqueConstraintDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'unique-constraint-inventory-incomplete', side, sources });
  }
  const unsupported = [...before.unsupported, ...after.unsupported].sort((a, b) => {
    const left = JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.reason]);
    const right = JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.reason]);
    return left < right ? -1 : left > right ? 1 : 0;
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
    const existingMembership = new Set(
      before.supported
        .filter((item) => retained.has(tableKey(item.schema, item.table)))
        .map(membershipKey),
    );
    const additions = new Map<string, NormalizedConstraint>();
    for (const item of after.supported) {
      const table = tableKey(item.schema, item.table);
      if (!retained.has(table) || blockedTables.has(table) || unresolvedIdentity) continue;
      const key = membershipKey(item);
      if (!existingMembership.has(key)) additions.set(key, item);
    }
    for (const item of [...additions.values()].sort((a, b) =>
      membershipKey(a) < membershipKey(b) ? -1 : membershipKey(a) > membershipKey(b) ? 1 : 0,
    )) {
      diagnostics.push({
        code: 'unique-constraint-added',
        schema: item.schema,
        table: item.table,
        columns: item.columns,
        sources,
      });
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
