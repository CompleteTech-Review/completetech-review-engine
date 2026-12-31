import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationGeneratedSourceLoss,
  type GeneratedColumnSourceDependency,
  type MigrationGeneratedSourceLossInput,
} from '../src/migration-generated-source-loss.js';

const id = (schema: string, table: string, column: string) => ({ schema, table, column });
const dep = (
  generatedColumn: ReturnType<typeof id>,
  sourceColumn: ReturnType<typeof id>,
): GeneratedColumnSourceDependency => ({
  generatedColumn,
  sourceColumn,
});
const ref = { path: 'migrations/020_generated_sources.sql', line: 14 };

const base = (): MigrationGeneratedSourceLossInput => ({
  before: {
    complete: true,
    columns: [id('public', 'orders', 'total'), id('public', 'orders', 'price')],
  },
  after: {
    complete: true,
    columns: [id('public', 'orders', 'total')],
  },
  beforeDependencies: {
    complete: true,
    dependencies: [dep(id('public', 'orders', 'total'), id('public', 'orders', 'price'))],
  },
  afterDependencies: {
    complete: true,
    dependencies: [dep(id('public', 'orders', 'total'), id('public', 'orders', 'price'))],
  },
  tableRenames: [],
  columnRenames: [],
  sources: [ref],
});

describe('migration generated source loss', () => {
  it('flags a retained generated column whose source disappears from the final schema', () => {
    const result = analyzeMigrationGeneratedSourceLoss(base());
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'missing-generated-source-column',
          generatedColumn: id('public', 'orders', 'total'),
          sourceColumn: id('public', 'orders', 'price'),
          sources: [ref],
        },
      ],
    });
  });

  it('allows synchronized table and column renames when the renamed source exists', () => {
    const result = analyzeMigrationGeneratedSourceLoss({
      before: {
        complete: true,
        columns: [
          id('public', 'orders', 'total'),
          id('public', 'orders', 'price'),
          id('public', 'orders', 'qty'),
        ],
      },
      after: {
        complete: true,
        columns: [
          id('billing', 'order_lines', 'line_total'),
          id('billing', 'order_lines', 'unit_price'),
          id('billing', 'order_lines', 'qty'),
        ],
      },
      beforeDependencies: {
        complete: true,
        dependencies: [
          dep(id('public', 'orders', 'total'), id('public', 'orders', 'price')),
          dep(id('public', 'orders', 'total'), id('public', 'orders', 'qty')),
        ],
      },
      afterDependencies: {
        complete: true,
        dependencies: [
          dep(
            id('billing', 'order_lines', 'line_total'),
            id('billing', 'order_lines', 'unit_price'),
          ),
          dep(id('billing', 'order_lines', 'line_total'), id('billing', 'order_lines', 'qty')),
        ],
      },
      tableRenames: [
        {
          from: { schema: 'public', table: 'orders' },
          to: { schema: 'billing', table: 'order_lines' },
        },
      ],
      columnRenames: [
        {
          from: id('public', 'orders', 'total'),
          to: id('billing', 'order_lines', 'line_total'),
        },
        {
          from: id('public', 'orders', 'price'),
          to: id('billing', 'order_lines', 'unit_price'),
        },
      ],
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('flags a renamed generated column when its renamed dependency source still disappears', () => {
    const result = analyzeMigrationGeneratedSourceLoss({
      before: {
        complete: true,
        columns: [id('public', 'orders', 'total'), id('public', 'orders', 'price')],
      },
      after: {
        complete: true,
        columns: [id('billing', 'order_lines', 'line_total')],
      },
      beforeDependencies: {
        complete: true,
        dependencies: [dep(id('public', 'orders', 'total'), id('public', 'orders', 'price'))],
      },
      afterDependencies: {
        complete: true,
        dependencies: [
          dep(id('billing', 'order_lines', 'line_total'), id('billing', 'order_lines', 'price')),
        ],
      },
      tableRenames: [
        {
          from: { schema: 'public', table: 'orders' },
          to: { schema: 'billing', table: 'order_lines' },
        },
      ],
      columnRenames: [
        {
          from: id('public', 'orders', 'total'),
          to: id('billing', 'order_lines', 'line_total'),
        },
      ],
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'missing-generated-source-column',
        generatedColumn: id('public', 'orders', 'total'),
        renamedTo: id('billing', 'order_lines', 'line_total'),
        sourceColumn: id('billing', 'order_lines', 'price'),
        sources: [ref],
      },
    ]);
  });

  it('does not flag when a replacement expression switches to another existing column', () => {
    const result = analyzeMigrationGeneratedSourceLoss({
      before: {
        complete: true,
        columns: [
          id('public', 'orders', 'total'),
          id('public', 'orders', 'legacy_price'),
          id('public', 'orders', 'net_price'),
        ],
      },
      after: {
        complete: true,
        columns: [id('public', 'orders', 'total'), id('public', 'orders', 'net_price')],
      },
      beforeDependencies: {
        complete: true,
        dependencies: [
          dep(id('public', 'orders', 'total'), id('public', 'orders', 'legacy_price')),
        ],
      },
      afterDependencies: {
        complete: true,
        dependencies: [dep(id('public', 'orders', 'total'), id('public', 'orders', 'net_price'))],
      },
      tableRenames: [],
      columnRenames: [],
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('keeps same-named columns in different schemas distinct', () => {
    const result = analyzeMigrationGeneratedSourceLoss({
      before: {
        complete: true,
        columns: [
          id('public', 'orders', 'total'),
          id('public', 'orders', 'price'),
          id('billing', 'orders', 'total'),
          id('billing', 'orders', 'price'),
        ],
      },
      after: {
        complete: true,
        columns: [
          id('public', 'orders', 'total'),
          id('billing', 'orders', 'total'),
          id('billing', 'orders', 'price'),
        ],
      },
      beforeDependencies: {
        complete: true,
        dependencies: [
          dep(id('public', 'orders', 'total'), id('public', 'orders', 'price')),
          dep(id('billing', 'orders', 'total'), id('billing', 'orders', 'price')),
        ],
      },
      afterDependencies: {
        complete: true,
        dependencies: [
          dep(id('public', 'orders', 'total'), id('public', 'orders', 'price')),
          dep(id('billing', 'orders', 'total'), id('billing', 'orders', 'price')),
        ],
      },
      tableRenames: [],
      columnRenames: [],
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'missing-generated-source-column',
        generatedColumn: id('public', 'orders', 'total'),
        sourceColumn: id('public', 'orders', 'price'),
        sources: [ref],
      },
    ]);
  });

  it('ignores non-retained and newly added generated columns', () => {
    const result = analyzeMigrationGeneratedSourceLoss({
      before: {
        complete: true,
        columns: [id('public', 'orders', 'old_total'), id('public', 'orders', 'old_price')],
      },
      after: {
        complete: true,
        columns: [id('public', 'orders', 'new_total')],
      },
      beforeDependencies: {
        complete: true,
        dependencies: [
          dep(id('public', 'orders', 'old_total'), id('public', 'orders', 'old_price')),
        ],
      },
      afterDependencies: {
        complete: true,
        dependencies: [
          dep(id('public', 'orders', 'new_total'), id('public', 'orders', 'old_price')),
        ],
      },
      tableRenames: [],
      columnRenames: [],
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('rejects ambiguous table and column lineage and conflicting renames', () => {
    // Ambiguous table rename: two sources -> one target
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        before: {
          complete: true,
          columns: [id('public', 'orders_a', 'total'), id('public', 'orders_b', 'total')],
        },
        after: {
          complete: true,
          columns: [id('public', 'orders', 'total')],
        },
        beforeDependencies: { complete: true, dependencies: [] },
        afterDependencies: { complete: true, dependencies: [] },
        tableRenames: [
          {
            from: { schema: 'public', table: 'orders_a' },
            to: { schema: 'public', table: 'orders' },
          },
          {
            from: { schema: 'public', table: 'orders_b' },
            to: { schema: 'public', table: 'orders' },
          },
        ],
        columnRenames: [],
        sources: [ref],
      }),
    ).toThrow('conflicting table rename');

    // Ambiguous table rename: unrenamed surviving table collides with rename target
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        before: {
          complete: true,
          columns: [id('public', 'orders_old', 'total'), id('public', 'orders', 'total')],
        },
        after: {
          complete: true,
          columns: [id('public', 'orders', 'total')],
        },
        beforeDependencies: { complete: true, dependencies: [] },
        afterDependencies: { complete: true, dependencies: [] },
        tableRenames: [
          {
            from: { schema: 'public', table: 'orders_old' },
            to: { schema: 'public', table: 'orders' },
          },
        ],
        columnRenames: [],
        sources: [ref],
      }),
    ).toThrow('conflicting table rename');

    // Ambiguous column rename: two sources -> one target
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        before: {
          complete: true,
          columns: [id('public', 'orders', 'a'), id('public', 'orders', 'b')],
        },
        after: {
          complete: true,
          columns: [id('public', 'orders', 'x')],
        },
        beforeDependencies: { complete: true, dependencies: [] },
        afterDependencies: { complete: true, dependencies: [] },
        tableRenames: [],
        columnRenames: [
          { from: id('public', 'orders', 'a'), to: id('public', 'orders', 'x') },
          { from: id('public', 'orders', 'b'), to: id('public', 'orders', 'x') },
        ],
        sources: [ref],
      }),
    ).toThrow('conflicting column rename');

    // Ambiguous column rename: unrenamed surviving column collides with rename target
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        before: {
          complete: true,
          columns: [id('public', 'orders', 'old_total'), id('public', 'orders', 'total')],
        },
        after: {
          complete: true,
          columns: [id('public', 'orders', 'total')],
        },
        beforeDependencies: { complete: true, dependencies: [] },
        afterDependencies: { complete: true, dependencies: [] },
        tableRenames: [],
        columnRenames: [
          { from: id('public', 'orders', 'old_total'), to: id('public', 'orders', 'total') },
        ],
        sources: [ref],
      }),
    ).toThrow('conflicting column rename');

    // Cross-table column rename without matching table rename
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        before: {
          complete: true,
          columns: [id('public', 'orders', 'total')],
        },
        after: {
          complete: true,
          columns: [id('billing', 'orders', 'total')],
        },
        beforeDependencies: { complete: true, dependencies: [] },
        afterDependencies: { complete: true, dependencies: [] },
        tableRenames: [],
        columnRenames: [
          { from: id('public', 'orders', 'total'), to: id('billing', 'orders', 'total') },
        ],
        sources: [ref],
      }),
    ).toThrow('conflicting column rename');
  });

  it('rejects incomplete inventories, duplicates, and unknown before dependencies', () => {
    const input = base();
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        before: { complete: false, columns: input.before.columns },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        after: { complete: false, columns: input.after.columns },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        beforeDependencies: {
          complete: false,
          dependencies: input.beforeDependencies.dependencies,
        },
      }),
    ).toThrow('incomplete dependency inventory');

    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        afterDependencies: { complete: false, dependencies: input.afterDependencies.dependencies },
      }),
    ).toThrow('incomplete dependency inventory');

    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        before: { complete: true, columns: [...input.before.columns, input.before.columns[0]!] },
      }),
    ).toThrow('duplicate inventory column');

    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        afterDependencies: {
          complete: true,
          dependencies: [
            ...input.afterDependencies.dependencies,
            input.afterDependencies.dependencies[0]!,
          ],
        },
      }),
    ).toThrow('duplicate dependency');

    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        beforeDependencies: {
          complete: true,
          dependencies: [dep(id('public', 'orders', 'total'), id('public', 'orders', 'ghost'))],
        },
      }),
    ).toThrow('unknown dependency column');
  });

  it('preserves sorted source attribution without mutating input or leaking expressions', () => {
    const rawInput = {
      ...base(),
      afterDependencies: {
        complete: true,
        dependencies: [
          {
            generatedColumn: id('public', 'orders', 'total'),
            sourceColumn: id('public', 'orders', 'price'),
            expression: 'price * quantity',
          },
        ],
      },
      sources: [ref, { path: 'migrations/001_init.sql', line: 4 }],
    };
    const snapshot = structuredClone(rawInput);
    const result = analyzeMigrationGeneratedSourceLoss(rawInput);
    expect(rawInput).toEqual(snapshot);
    expect(JSON.stringify(result)).not.toContain('price * quantity');
    expect(result.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/001_init.sql', line: 4 },
      ref,
    ]);
  });

  it('rejects invalid sources, invalid identities, and oversized lists', () => {
    const input = base();
    expect(() => analyzeMigrationGeneratedSourceLoss({ ...input, sources: [] })).toThrow(
      'invalid input',
    );
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        before: {
          complete: true,
          columns: [id('public', 'orders', 'x'.repeat(257))],
        },
      }),
    ).toThrow('invalid identity');
    expect(() =>
      analyzeMigrationGeneratedSourceLoss({
        ...input,
        before: {
          complete: true,
          columns: Array.from({ length: 10001 }, (_, i) => id('public', 'orders', `c_${i}`)),
        },
      }),
    ).toThrow('invalid inventory');
  });
});
