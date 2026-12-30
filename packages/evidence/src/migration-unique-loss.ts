/** Offline detection of weakened declared unique constraint guarantees on retained tables. */
import type { MigrationSource } from './migration-column-delta.js';
import type {
  MigrationUniqueConstraintsInput,
  UniqueConstraintInventory,
} from './migration-unique-constraints.js';

export type MigrationUniqueLossDiagnostic =
  | {
      readonly code: 'unique-constraint-weakened';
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
    }
  | {
      readonly code: 'unique-constraint-comparison-limit-exceeded';
      readonly schema: string;
      readonly table: string;
      readonly limit: number;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10_000;
const MAX_COMPARISONS = 50_000;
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

interface NormalizedConstraint {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
}

function tableKey(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function membershipKey(value: NormalizedConstraint): string {
  return JSON.stringify([value.schema, value.table, value.columns]);
}

function columnsKey(columns: readonly string[]): string {
  return JSON.stringify(columns);
}

/** Returns true when every column in sorted `candidate` appears in sorted `target`. */
function isSubset(candidate: readonly string[], target: readonly string[]): boolean {
  let i = 0;
  let j = 0;
  while (i < candidate.length && j < target.length) {
    const cmp = compareText(candidate[i]!, target[j]!);
    if (cmp === 0) {
      i++;
      j++;
    } else if (cmp > 0) {
      j++;
    } else {
      return false;
    }
  }
  return i === candidate.length;
}

function readInventory(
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
    MigrationUniqueLossDiagnostic,
    { code: 'unique-constraint-unsupported' }
  >[] = [];
  for (const constraint of value.constraints) {
    if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint))
      throw new Error('invalid constraint');
    const schema = text(constraint.schema) ? constraint.schema : undefined;
    const table = text(constraint.table) ? constraint.table : undefined;
    const context = { ...(schema ? { schema } : {}), ...(table ? { table } : {}) };
    let reason:
      | Extract<MigrationUniqueLossDiagnostic, { code: 'unique-constraint-unsupported' }>['reason']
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
    const columns = [...(constraint.columns as readonly string[])].sort(compareText);
    supported.push({ schema: schema!, table: table!, columns });
  }
  return { supported, unsupported, tables };
}

/**
 * Compares declared ordinary unique constraints on retained tables to detect
 * weakened uniqueness guarantees. Does not inspect rows, execute SQL, or infer
 * whether duplicate rows exist.
 */
export function compareMigrationUniqueLoss(input: MigrationUniqueConstraintsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationUniqueLossDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);
  const diagnostics: MigrationUniqueLossDiagnostic[] = [];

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
      const beforeByTable = new Map<string, Map<string, NormalizedConstraint>>();
      for (const item of before.supported) {
        const key = tableKey(item.schema, item.table);
        if (!retained.has(key) || blockedTables.has(key)) continue;
        let bucket = beforeByTable.get(key);
        if (!bucket) {
          bucket = new Map();
          beforeByTable.set(key, bucket);
        }
        bucket.set(columnsKey(item.columns), item);
      }

      const afterByTable = new Map<
        string,
        { exact: Set<string>; keys: (readonly string[])[]; seen: Set<string> }
      >();
      for (const item of after.supported) {
        const key = tableKey(item.schema, item.table);
        if (!retained.has(key) || blockedTables.has(key)) continue;
        let bucket = afterByTable.get(key);
        if (!bucket) {
          bucket = { exact: new Set(), keys: [], seen: new Set() };
          afterByTable.set(key, bucket);
        }
        const colKey = columnsKey(item.columns);
        if (!bucket.seen.has(colKey)) {
          bucket.seen.add(colKey);
          bucket.exact.add(colKey);
          bucket.keys.push(item.columns);
        }
      }

      const weakened: NormalizedConstraint[] = [];
      const limited: { readonly schema: string; readonly table: string }[] = [];

      const sortedTables = [...beforeByTable.keys()].sort(compareText);
      for (const key of sortedTables) {
        const beforeConstraints = [...beforeByTable.get(key)!.values()].sort((a, b) =>
          compareText(membershipKey(a), membershipKey(b)),
        );
        const afterBucket = afterByTable.get(key);
        let comparisons = 0;
        let exceeded = false;
        const tableWeakened: NormalizedConstraint[] = [];

        for (const constraint of beforeConstraints) {
          const colKey = columnsKey(constraint.columns);
          if (afterBucket?.exact.has(colKey)) continue;
          let covered = false;
          if (afterBucket) {
            for (const candidate of afterBucket.keys) {
              if (candidate.length >= constraint.columns.length) continue;
              if (comparisons >= MAX_COMPARISONS) {
                exceeded = true;
                break;
              }
              comparisons++;
              if (isSubset(candidate, constraint.columns)) {
                covered = true;
                break;
              }
            }
          }
          if (exceeded) break;
          if (!covered) tableWeakened.push(constraint);
        }

        if (exceeded) {
          const sample = beforeConstraints[0]!;
          limited.push({ schema: sample.schema, table: sample.table });
        } else {
          weakened.push(...tableWeakened);
        }
      }

      for (const item of limited) {
        diagnostics.push({
          code: 'unique-constraint-comparison-limit-exceeded',
          schema: item.schema,
          table: item.table,
          limit: MAX_COMPARISONS,
          sources,
        });
      }

      for (const item of weakened) {
        diagnostics.push({
          code: 'unique-constraint-weakened',
          schema: item.schema,
          table: item.table,
          columns: item.columns,
          sources,
        });
      }
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
