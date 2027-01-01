/** Checks retained integer defaults against a changed destination domain. */
import {
  compareMigrationIntegerRanges,
  type IntegerColumn,
  type IntegerColumnIdentity,
  type MigrationIntegerRangesInput,
} from './migration-integer-ranges.js';

export type IntegerDefault =
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'expression' }
  | { readonly kind: 'missing' };

export type IntegerColumnWithDefault = IntegerColumn & { readonly default: IntegerDefault };

export interface MigrationIntegerDefaultDomainInput extends Omit<
  MigrationIntegerRangesInput,
  'before' | 'after'
> {
  readonly before: {
    readonly complete: boolean;
    readonly columns: readonly IntegerColumnWithDefault[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly columns: readonly IntegerColumnWithDefault[];
  };
}

export interface MigrationIntegerDefaultDomainDiagnostic {
  readonly code: 'integer-default-out-of-domain';
  readonly column: IntegerColumnIdentity;
  readonly renamedTo?: IntegerColumnIdentity;
  readonly value: string;
  readonly after: { readonly min: string; readonly max: string };
  readonly sources: MigrationIntegerRangesInput['sources'];
}

export interface MigrationIntegerDefaultDomainInconclusive {
  readonly code: 'inconclusive';
  readonly reason:
    | 'incomplete-inventory'
    | 'unsupported-integer-domain'
    | 'missing-default-metadata'
    | 'expression-default'
    | 'unsupported-default-literal'
    | 'prior-default-out-of-domain';
  readonly column?: IntegerColumnIdentity;
}

function id(column: IntegerColumnIdentity): string {
  return JSON.stringify([column.schema, column.table, column.column]);
}

function domain(column: Extract<IntegerColumn, { type: 'integer' }>): {
  min: bigint;
  max: bigint;
} {
  const top = 1n << BigInt(column.bits - (column.signed ? 1 : 0));
  return column.signed
    ? { min: -top, max: top - 1n }
    : { min: 0n, max: (1n << BigInt(column.bits)) - 1n };
}

function literal(value: string): bigint | undefined {
  if (!/^-?(?:0|[1-9][0-9]*)$/.test(value)) return undefined;
  try {
    return BigInt(value);
  } catch {
    return undefined;
  }
}

/** Reports only unchanged literal defaults proven to leave a supported integer domain. */
export function compareMigrationIntegerDefaultDomains(input: MigrationIntegerDefaultDomainInput): {
  readonly diagnostics: readonly MigrationIntegerDefaultDomainDiagnostic[];
  readonly inconclusive: readonly MigrationIntegerDefaultDomainInconclusive[];
} {
  const beforeColumns = input.before.columns;
  const afterColumns = input.after.columns;
  const beforeById = new Map(beforeColumns.map((column) => [id(column), column]));
  const afterById = new Map(afterColumns.map((column) => [id(column), column]));
  const ranges = compareMigrationIntegerRanges({
    ...input,
    before: { complete: input.before.complete, columns: beforeColumns },
    after: { complete: input.after.complete, columns: afterColumns },
  });
  const renameByFrom = new Map(input.renames.map(({ from, to }) => [id(from), to]));
  const diagnostics: MigrationIntegerDefaultDomainDiagnostic[] = [];
  const inconclusive: MigrationIntegerDefaultDomainInconclusive[] = [];

  if (!input.before.complete || !input.after.complete) {
    return {
      diagnostics,
      inconclusive: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    };
  }

  const uncertain = new Set(
    ranges.inconclusive
      .filter((item) => item.reason === 'uncertain-integer-type' && item.column)
      .map((item) => id(item.column!)),
  );
  for (const item of ranges.inconclusive) {
    if (item.reason === 'uncertain-integer-type' && item.column) {
      inconclusive.push({
        code: 'inconclusive',
        reason: 'unsupported-integer-domain',
        column: item.column,
      });
    }
  }
  for (const rangeLoss of ranges.diagnostics) {
    const previous = beforeById.get(id(rangeLoss.column));
    const nextId = rangeLoss.renamedTo ? id(rangeLoss.renamedTo) : id(rangeLoss.column);
    const next = afterById.get(nextId);
    if (!previous || !next) continue;
    const column = { schema: previous.schema, table: previous.table, column: previous.column };
    if (uncertain.has(id(column)) || previous.type !== 'integer' || next.type !== 'integer') {
      inconclusive.push({ code: 'inconclusive', reason: 'unsupported-integer-domain', column });
      continue;
    }
    if (previous.default.kind === 'missing' || next.default.kind === 'missing') {
      inconclusive.push({ code: 'inconclusive', reason: 'missing-default-metadata', column });
      continue;
    }
    if (previous.default.kind === 'expression' || next.default.kind === 'expression') {
      inconclusive.push({ code: 'inconclusive', reason: 'expression-default', column });
      continue;
    }
    const oldValue = literal(previous.default.value);
    const newValue = literal(next.default.value);
    if (oldValue === undefined || newValue === undefined) {
      inconclusive.push({ code: 'inconclusive', reason: 'unsupported-default-literal', column });
      continue;
    }
    const oldDomain = domain(previous);
    const newDomain = domain(next);
    if (oldValue < oldDomain.min || oldValue > oldDomain.max) {
      inconclusive.push({ code: 'inconclusive', reason: 'prior-default-out-of-domain', column });
      continue;
    }
    if (oldValue !== newValue || (newValue >= newDomain.min && newValue <= newDomain.max)) continue;
    const renamedTo = renameByFrom.get(id(column));
    diagnostics.push({
      code: 'integer-default-out-of-domain',
      column,
      ...(renamedTo ? { renamedTo } : {}),
      value: oldValue.toString(),
      after: { min: newDomain.min.toString(), max: newDomain.max.toString() },
      sources: rangeLoss.sources,
    });
  }
  return { diagnostics, inconclusive };
}
