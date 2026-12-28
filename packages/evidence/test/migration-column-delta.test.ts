import { describe, expect, it } from 'vitest';
import { compareMigrationColumns, type MigrationSource } from '../src/migration-column-delta.js';

const col = (schema: string, table: string, column: string, nullable = true) => ({
  schema,
  table,
  column,
  nullable,
});
const ref = { path: 'migrations/001.sql', line: 4 };
const base = () => ({
  before: {
    complete: true,
    columns: [col('a', 'users', 'id'), col('b', 'users', 'id'), col('a', 'users', 'old')],
  },
  after: {
    complete: true,
    columns: [col('a', 'users', 'id', false), col('b', 'users', 'id'), col('a', 'users', 'new')],
  },
  renames: [],
  sources: [ref],
});

describe('migration column delta', () => {
  it('rejects sparse source arrays', () => {
    expect(() =>
      compareMigrationColumns({ ...base(), sources: new Array<MigrationSource>(1) }),
    ).toThrow('invalid source');
  });
  it('rejects empty, dot and parent path components in source references', () => {
    for (const path of [
      '.',
      'migrations/',
      'migrations/.',
      'migrations//001.sql',
      './001.sql',
      'migrations/../001.sql',
    ]) {
      expect(() => compareMigrationColumns({ ...base(), sources: [{ path, line: 1 }] })).toThrow(
        'invalid source',
      );
    }
  });
  it('rejects duplicate source references but accepts different lines of a file', () => {
    const other = { ...ref, line: 5 };
    expect(() => compareMigrationColumns({ ...base(), sources: [ref, other, { ...ref }] })).toThrow(
      'invalid source',
    );
    expect(
      compareMigrationColumns({ ...base(), sources: [other, ref] }).diagnostics[0]?.sources,
    ).toEqual([ref, other]);
  });
  it('matches the full identity and reports removals and tightened nullability in stable order', () => {
    const input = base();
    const copy = structuredClone(input);
    const result = compareMigrationColumns(input);
    expect(result.diagnostics).toEqual([
      {
        code: 'tightened-nullability',
        column: { schema: 'a', table: 'users', column: 'id' },
        sources: [ref],
      },
      {
        code: 'removed-column',
        column: { schema: 'a', table: 'users', column: 'old' },
        sources: [ref],
      },
    ]);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(input).toEqual(copy);
    expect(
      compareMigrationColumns({
        ...input,
        before: { ...input.before, columns: [...input.before.columns].reverse() },
      }),
    ).toEqual(result);
  });
  it('uses only declared renames and checks nullability across the rename', () => {
    const input = base();
    const from = col('a', 'users', 'old');
    const to = col('a', 'users', 'new');
    const result = compareMigrationColumns({
      ...input,
      after: {
        complete: true,
        columns: [col('a', 'users', 'id'), col('b', 'users', 'id'), { ...to, nullable: false }],
      },
      renames: [{ from, to }],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'tightened-nullability',
        column: { schema: 'a', table: 'users', column: 'old' },
        renamedTo: { schema: 'a', table: 'users', column: 'new' },
        sources: [ref],
      },
    ]);
  });
  it('rejects incomplete inventories and ambiguous, dangling or conflicting renames', () => {
    const input = base();
    expect(() =>
      compareMigrationColumns({ ...input, before: { ...input.before, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationColumns({ ...input, after: { ...input.after, complete: false } }),
    ).toThrow('incomplete inventory');
    const old = col('a', 'users', 'old');
    const next = col('a', 'users', 'new');
    for (const renames of [
      [
        { from: old, to: next },
        { from: old, to: next },
      ],
      [
        { from: old, to: next },
        { from: col('a', 'users', 'id'), to: next },
      ],
      [{ from: old, to: col('a', 'users', 'id') }],
      [{ from: old, to: col('a', 'users', 'missing') }],
      [{ from: old, to: col('b', 'users', 'id') }],
    ])
      expect(() => compareMigrationColumns({ ...input, renames })).toThrow();
  });
  it('rejects duplicate identities, malformed references and unbounded inputs', () => {
    const input = base();
    expect(() =>
      compareMigrationColumns({
        ...input,
        before: { complete: true, columns: [input.before.columns[0]!, input.before.columns[0]!] },
      }),
    ).toThrow();
    expect(() => compareMigrationColumns({ ...input, sources: [] })).toThrow();
    expect(() =>
      compareMigrationColumns({ ...input, sources: [{ path: '../bad', line: 1 }] }),
    ).toThrow();
    expect(() =>
      compareMigrationColumns({
        ...input,
        before: { complete: true, columns: Array(10001).fill(input.before.columns[0]) },
      }),
    ).toThrow();
    expect(() =>
      compareMigrationColumns({
        ...input,
        after: { complete: true, columns: [{ ...input.after.columns[0]!, nullable: 'yes' }] },
      } as never),
    ).toThrow();
  });
});
