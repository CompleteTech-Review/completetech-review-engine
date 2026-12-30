import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationGeneratedColumns,
  type GeneratedColumnMode,
  type MigrationGeneratedColumnObservation,
} from '../src/migration-generated-columns.js';

const col = (schema: string, table: string, column: string, nullable = false) => ({
  schema,
  table,
  column,
  nullable,
});
const id = (schema: string, table: string, column: string) => ({ schema, table, column });
const observed = (
  schema: string,
  table: string,
  column: string,
  generation: GeneratedColumnMode,
): MigrationGeneratedColumnObservation => ({ column: id(schema, table, column), generation });
const ref = { path: 'migrations/010_generated.sql', line: 12 };

const base = () => ({
  before: { complete: true, columns: [col('public', 'orders', 'total')] },
  after: { complete: true, columns: [col('public', 'orders', 'total')] },
  beforeObservations: [observed('public', 'orders', 'total', 'none')],
  afterObservations: [observed('public', 'orders', 'total', 'stored')],
  renames: [],
  sources: [ref],
});

describe('migration generated columns', () => {
  it('flags ordinary to stored and virtual generated transitions with static_tool ceiling', () => {
    const stored = analyzeMigrationGeneratedColumns(base());
    expect(stored).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'became-generated',
          column: id('public', 'orders', 'total'),
          beforeGeneration: 'none',
          afterGeneration: 'stored',
          sources: [ref],
        },
      ],
    });

    const virtualInput = base();
    virtualInput.afterObservations = [observed('public', 'orders', 'total', 'virtual')];
    expect(analyzeMigrationGeneratedColumns(virtualInput).diagnostics).toEqual([
      {
        code: 'became-generated',
        column: id('public', 'orders', 'total'),
        beforeGeneration: 'none',
        afterGeneration: 'virtual',
        sources: [ref],
      },
    ]);
  });

  it('distinguishes changes between stored and virtual generation modes', () => {
    const storedToVirtual = {
      before: { complete: true, columns: [col('public', 'orders', 'total')] },
      after: { complete: true, columns: [col('public', 'orders', 'total')] },
      beforeObservations: [observed('public', 'orders', 'total', 'stored')],
      afterObservations: [observed('public', 'orders', 'total', 'virtual')],
      renames: [],
      sources: [ref],
    };
    expect(analyzeMigrationGeneratedColumns(storedToVirtual).diagnostics).toEqual([
      {
        code: 'generated-storage-changed',
        column: id('public', 'orders', 'total'),
        beforeGeneration: 'stored',
        afterGeneration: 'virtual',
        sources: [ref],
      },
    ]);

    const virtualToStored = {
      ...storedToVirtual,
      beforeObservations: [observed('public', 'orders', 'total', 'virtual')],
      afterObservations: [observed('public', 'orders', 'total', 'stored')],
    };
    expect(analyzeMigrationGeneratedColumns(virtualToStored).diagnostics).toEqual([
      {
        code: 'generated-storage-changed',
        column: id('public', 'orders', 'total'),
        beforeGeneration: 'virtual',
        afterGeneration: 'stored',
        sources: [ref],
      },
    ]);
  });

  it('ignores unchanged generated declarations and ordinary columns', () => {
    const result = analyzeMigrationGeneratedColumns({
      before: {
        complete: true,
        columns: [
          col('public', 'orders', 'ordinary'),
          col('public', 'orders', 'stored_same'),
          col('public', 'orders', 'virtual_same'),
        ],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'orders', 'ordinary'),
          col('public', 'orders', 'stored_same'),
          col('public', 'orders', 'virtual_same'),
        ],
      },
      beforeObservations: [
        observed('public', 'orders', 'ordinary', 'none'),
        observed('public', 'orders', 'stored_same', 'stored'),
        observed('public', 'orders', 'virtual_same', 'virtual'),
      ],
      afterObservations: [
        observed('public', 'orders', 'ordinary', 'none'),
        observed('public', 'orders', 'stored_same', 'stored'),
        observed('public', 'orders', 'virtual_same', 'virtual'),
      ],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores newly added generated columns and removed columns', () => {
    const result = analyzeMigrationGeneratedColumns({
      before: { complete: true, columns: [col('public', 'orders', 'removed')] },
      after: { complete: true, columns: [col('public', 'orders', 'added')] },
      beforeObservations: [observed('public', 'orders', 'removed', 'none')],
      afterObservations: [observed('public', 'orders', 'added', 'stored')],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps same-named columns in different schemas distinct', () => {
    const result = analyzeMigrationGeneratedColumns({
      before: {
        complete: true,
        columns: [col('public', 'orders', 'total'), col('billing', 'orders', 'total')],
      },
      after: {
        complete: true,
        columns: [col('public', 'orders', 'total'), col('billing', 'orders', 'total')],
      },
      beforeObservations: [
        observed('public', 'orders', 'total', 'none'),
        observed('billing', 'orders', 'total', 'none'),
      ],
      afterObservations: [
        observed('public', 'orders', 'total', 'stored'),
        observed('billing', 'orders', 'total', 'none'),
      ],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'became-generated',
        column: id('public', 'orders', 'total'),
        beforeGeneration: 'none',
        afterGeneration: 'stored',
        sources: [ref],
      },
    ]);
  });

  it('shows missing metadata and unknown modes separately', () => {
    const result = analyzeMigrationGeneratedColumns({
      before: {
        complete: true,
        columns: [
          col('public', 'orders', 'missing_before'),
          col('public', 'orders', 'missing_after'),
          col('public', 'orders', 'explicit_unknown'),
        ],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'orders', 'missing_before'),
          col('public', 'orders', 'missing_after'),
          col('public', 'orders', 'explicit_unknown'),
        ],
      },
      beforeObservations: [
        observed('public', 'orders', 'missing_after', 'none'),
        observed('public', 'orders', 'explicit_unknown', 'unknown'),
      ],
      afterObservations: [
        observed('public', 'orders', 'missing_before', 'stored'),
        observed('public', 'orders', 'explicit_unknown', 'stored'),
      ],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'generated-column-unknown',
        column: id('public', 'orders', 'explicit_unknown'),
        beforeGeneration: 'unknown',
        afterGeneration: 'stored',
        sources: [ref],
      },
      {
        code: 'generated-column-unknown',
        column: id('public', 'orders', 'missing_after'),
        beforeGeneration: 'none',
        afterGeneration: 'unknown',
        sources: [ref],
      },
      {
        code: 'generated-column-unknown',
        column: id('public', 'orders', 'missing_before'),
        beforeGeneration: 'unknown',
        afterGeneration: 'stored',
        sources: [ref],
      },
    ]);
  });

  it('follows explicit one-to-one renames within the same schema and table', () => {
    const result = analyzeMigrationGeneratedColumns({
      before: { complete: true, columns: [col('public', 'orders', 'old_total')] },
      after: { complete: true, columns: [col('public', 'orders', 'new_total')] },
      beforeObservations: [observed('public', 'orders', 'old_total', 'none')],
      afterObservations: [observed('public', 'orders', 'new_total', 'virtual')],
      renames: [
        { from: id('public', 'orders', 'old_total'), to: id('public', 'orders', 'new_total') },
      ],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'became-generated',
        column: id('public', 'orders', 'old_total'),
        renamedTo: id('public', 'orders', 'new_total'),
        beforeGeneration: 'none',
        afterGeneration: 'virtual',
        sources: [ref],
      },
    ]);
  });

  it('rejects duplicate keys, incomplete inventories, and conflicting renames', () => {
    const input = base();
    expect(() =>
      analyzeMigrationGeneratedColumns({
        ...input,
        before: { complete: false, columns: input.before.columns },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationGeneratedColumns({
        ...input,
        after: { complete: false, columns: input.after.columns },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationGeneratedColumns({
        ...input,
        before: { complete: true, columns: [...input.before.columns, input.before.columns[0]!] },
      }),
    ).toThrow('duplicate inventory column');

    expect(() =>
      analyzeMigrationGeneratedColumns({
        ...input,
        beforeObservations: [...input.beforeObservations, input.beforeObservations[0]!],
      }),
    ).toThrow('duplicate observation');

    expect(() =>
      analyzeMigrationGeneratedColumns({
        ...input,
        afterObservations: [...input.afterObservations, input.afterObservations[0]!],
      }),
    ).toThrow('duplicate observation');

    expect(() =>
      analyzeMigrationGeneratedColumns({
        before: {
          complete: true,
          columns: [col('public', 'orders', 'a'), col('public', 'orders', 'b')],
        },
        after: { complete: true, columns: [col('public', 'orders', 'x')] },
        beforeObservations: [],
        afterObservations: [],
        renames: [
          { from: id('public', 'orders', 'a'), to: id('public', 'orders', 'x') },
          { from: id('public', 'orders', 'b'), to: id('public', 'orders', 'x') },
        ],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');
  });

  it('preserves source coordinates without leaking expression bodies or mutating input', () => {
    const rawInput = {
      ...base(),
      beforeObservations: [
        {
          column: id('public', 'orders', 'total'),
          generation: 'none' as const,
          expression: 'price * quantity',
        },
      ],
      afterObservations: [
        {
          column: id('public', 'orders', 'total'),
          generation: 'stored' as const,
          expression: 'price * quantity * 1.1',
        },
      ],
      sources: [ref, { path: 'migrations/002_init.sql', line: 3 }],
    };
    const snapshot = structuredClone(rawInput);
    const result = analyzeMigrationGeneratedColumns(rawInput);
    expect(rawInput).toEqual(snapshot);
    expect(JSON.stringify(result)).not.toContain('price * quantity');
    expect(result.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/002_init.sql', line: 3 },
      ref,
    ]);
  });

  it('rejects missing sources and oversized inventories', () => {
    const input = base();
    expect(() => analyzeMigrationGeneratedColumns({ ...input, sources: [] })).toThrow(
      'invalid input',
    );
    expect(() =>
      analyzeMigrationGeneratedColumns({
        ...input,
        before: {
          complete: true,
          columns: Array.from({ length: 10001 }, (_, i) => col('public', 'orders', `c_${i}`)),
        },
      }),
    ).toThrow('invalid inventory');
  });
});
