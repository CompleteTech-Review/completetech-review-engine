import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationNullabilityRelaxation,
  type MigrationNullabilityObservation,
} from '../src/migration-nullability-relaxation.js';

const id = (schema: string, table: string, column: string) => ({ schema, table, column });
const observed = (
  schema: string,
  table: string,
  column: string,
  nullability: MigrationNullabilityObservation['nullability'],
): MigrationNullabilityObservation => ({ column: id(schema, table, column), nullability });
const ref = { path: 'migrations/003.sql', line: 9 };
const base = () => ({
  before: {
    complete: true,
    columns: [id('public', 'users', 'email'), id('audit', 'users', 'email')],
  },
  after: {
    complete: true,
    columns: [id('public', 'users', 'email'), id('audit', 'users', 'email')],
  },
  beforeObservations: [
    observed('public', 'users', 'email', 'not-null'),
    observed('audit', 'users', 'email', 'not-null'),
  ],
  afterObservations: [
    observed('public', 'users', 'email', 'nullable'),
    observed('audit', 'users', 'email', 'not-null'),
  ],
  sources: [ref],
});

describe('migration nullability relaxation', () => {
  it('reports only matched columns with an explicit NOT NULL guarantee that becomes nullable', () => {
    expect(analyzeMigrationNullabilityRelaxation(base())).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'not-null-guarantee-lost',
          column: id('public', 'users', 'email'),
          beforeNullability: 'not-null',
          afterNullability: 'nullable',
          sources: [ref],
        },
      ],
    });
  });

  it('ignores additions, drops, tightened constraints and inferred renames', () => {
    const input = base();
    input.before.columns.push(id('public', 'users', 'removed'));
    input.after.columns.push(id('public', 'users', 'added'), id('public', 'users', 'renamed'));
    input.before.columns.push(id('public', 'users', 'old_name'));
    input.beforeObservations.push(
      observed('public', 'users', 'removed', 'not-null'),
      observed('public', 'users', 'old_name', 'not-null'),
    );
    input.afterObservations.push(
      observed('public', 'users', 'added', 'nullable'),
      observed('public', 'users', 'renamed', 'nullable'),
    );
    expect(analyzeMigrationNullabilityRelaxation(input).diagnostics).toHaveLength(1);
  });

  it('requires known observations on both sides and ignores unknown flags', () => {
    const input = base();
    input.beforeObservations[0] = observed('public', 'users', 'email', 'unknown');
    input.afterObservations[1] = observed('audit', 'users', 'email', 'unknown');
    expect(analyzeMigrationNullabilityRelaxation(input).diagnostics).toEqual([]);
    expect(() =>
      analyzeMigrationNullabilityRelaxation({
        ...base(),
        afterObservations: [
          { column: id('public', 'users', 'email'), nullability: 'mystery' } as never,
        ],
      }),
    ).toThrow('invalid observation');
  });

  it('rejects duplicate identities and incomplete inventories', () => {
    const input = base();
    expect(() =>
      analyzeMigrationNullabilityRelaxation({
        ...input,
        before: { complete: true, columns: [...input.before.columns, input.before.columns[0]!] },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      analyzeMigrationNullabilityRelaxation({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeMigrationNullabilityRelaxation({
        ...input,
        beforeObservations: [...input.beforeObservations, input.beforeObservations[0]!],
      }),
    ).toThrow('conflicting observation');
  });

  it('rejects inventories and observation lists above the bound', () => {
    const input = base();
    expect(() =>
      analyzeMigrationNullabilityRelaxation({
        ...input,
        before: {
          complete: true,
          columns: Array.from({ length: 10001 }, (_, n) => id('s', 't', `c${n}`)),
        },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      analyzeMigrationNullabilityRelaxation({
        ...input,
        beforeObservations: Array.from({ length: 10001 }, (_, n) =>
          observed('s', 't', `c${n}`, 'unknown'),
        ),
      }),
    ).toThrow('invalid input');
  });

  it('sorts diagnostics and source locations deterministically without mutating input', () => {
    const input = base();
    input.before.columns.push(id('public', 'users', 'address'));
    input.after.columns.push(id('public', 'users', 'address'));
    input.beforeObservations.push(observed('public', 'users', 'address', 'not-null'));
    input.afterObservations.push(observed('public', 'users', 'address', 'nullable'));
    input.sources.push({ path: 'migrations/002.sql', line: 4 });
    const copy = structuredClone(input);
    const result = analyzeMigrationNullabilityRelaxation(input);
    expect(input).toEqual(copy);
    expect(result.diagnostics.map((entry) => entry.column.column)).toEqual(['address', 'email']);
    expect(result.diagnostics[0]?.sources).toEqual([{ path: 'migrations/002.sql', line: 4 }, ref]);
  });
});
