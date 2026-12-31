import { describe, expect, it } from 'vitest';
import {
  compareMigrationEnumColumnFit,
  type EnumColumnDefinition,
  type MigrationEnumColumnFitInput,
} from '../src/migration-enum-column-fit.js';

const ref = { path: 'migrations/010_switch_enum.sql', line: 12 };

const enumType = (schema: string, type: string, labels: readonly string[]) => ({
  schema,
  type,
  labels,
});

const column = (
  schema: string,
  table: string,
  columnName: string,
  enumSchema: string,
  enumName: string,
): EnumColumnDefinition => ({
  schema,
  table,
  column: columnName,
  enumType: { schema: enumSchema, type: enumName },
});

const base = (): MigrationEnumColumnFitInput => ({
  before: {
    complete: true,
    columns: [column('app', 'orders', 'state', 'app', 'order_state_v1')],
    enums: [
      enumType('app', 'order_state_v1', ['open', 'pending', 'closed']),
      enumType('app', 'order_state_v2', ['closed', 'open', 'archived']),
    ],
  },
  after: {
    complete: true,
    columns: [column('app', 'orders', 'state', 'app', 'order_state_v2')],
    enums: [
      enumType('app', 'order_state_v1', ['open', 'pending', 'closed']),
      enumType('app', 'order_state_v2', ['closed', 'open', 'archived']),
    ],
  },
  renames: [],
  sources: [ref],
});

describe('migration enum column fit', () => {
  it('allows a superset replacement regardless of label order', () => {
    const input: MigrationEnumColumnFitInput = {
      before: {
        complete: true,
        columns: [column('app', 'orders', 'state', 'app', 'state_v1')],
        enums: [
          enumType('app', 'state_v1', ['open', 'closed']),
          enumType('app', 'state_v2', ['closed', 'archived', 'open']),
        ],
      },
      after: {
        complete: true,
        columns: [column('app', 'orders', 'state', 'app', 'state_v2')],
        enums: [
          enumType('app', 'state_v1', ['open', 'closed']),
          enumType('app', 'state_v2', ['closed', 'archived', 'open']),
        ],
      },
      renames: [],
      sources: [ref],
    };
    const copy = structuredClone(input);

    expect(compareMigrationEnumColumnFit(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
    expect(input).toEqual(copy);
  });

  it('reports lost labels for partially intersecting domains even when enum declarations did not change', () => {
    const input = base();
    const copy = structuredClone(input);

    expect(compareMigrationEnumColumnFit(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'enum-column-label-loss',
          column: { schema: 'app', table: 'orders', column: 'state' },
          beforeType: { schema: 'app', type: 'order_state_v1' },
          afterType: { schema: 'app', type: 'order_state_v2' },
          lostLabels: ['pending'],
          sources: [ref],
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('reports each affected column deterministically when two columns share one type', () => {
    const input: MigrationEnumColumnFitInput = {
      before: {
        complete: true,
        columns: [
          column('app', 'invoices', 'status', 'shared', 'lifecycle'),
          column('app', 'orders', 'status', 'shared', 'lifecycle'),
        ],
        enums: [enumType('shared', 'lifecycle', ['zeta', 'alpha', 'kept'])],
      },
      after: {
        complete: true,
        columns: [
          column('app', 'orders', 'status', 'shared', 'lifecycle_v2'),
          column('app', 'invoices', 'status', 'shared', 'lifecycle_v2'),
        ],
        enums: [enumType('shared', 'lifecycle_v2', ['kept', 'new'])],
      },
      renames: [],
      sources: [
        { path: 'migrations/010_switch_enum.sql', line: 20 },
        { path: 'migrations/010_switch_enum.sql', line: 5 },
      ],
    };

    expect(compareMigrationEnumColumnFit(input).diagnostics).toEqual([
      {
        code: 'enum-column-label-loss',
        column: { schema: 'app', table: 'invoices', column: 'status' },
        beforeType: { schema: 'shared', type: 'lifecycle' },
        afterType: { schema: 'shared', type: 'lifecycle_v2' },
        lostLabels: ['alpha', 'zeta'],
        sources: [
          { path: 'migrations/010_switch_enum.sql', line: 5 },
          { path: 'migrations/010_switch_enum.sql', line: 20 },
        ],
      },
      {
        code: 'enum-column-label-loss',
        column: { schema: 'app', table: 'orders', column: 'status' },
        beforeType: { schema: 'shared', type: 'lifecycle' },
        afterType: { schema: 'shared', type: 'lifecycle_v2' },
        lostLabels: ['alpha', 'zeta'],
        sources: [
          { path: 'migrations/010_switch_enum.sql', line: 5 },
          { path: 'migrations/010_switch_enum.sql', line: 20 },
        ],
      },
    ]);
  });

  it('tracks explicit column renames and reports the target identity', () => {
    const input: MigrationEnumColumnFitInput = {
      before: {
        complete: true,
        columns: [column('app', 'orders', 'old_state', 'app', 'state_v1')],
        enums: [enumType('app', 'state_v1', ['draft', 'published'])],
      },
      after: {
        complete: true,
        columns: [column('app', 'orders', 'new_state', 'app', 'state_v2')],
        enums: [enumType('app', 'state_v2', ['published'])],
      },
      renames: [
        {
          from: { schema: 'app', table: 'orders', column: 'old_state' },
          to: { schema: 'app', table: 'orders', column: 'new_state' },
        },
      ],
      sources: [ref],
    };

    expect(compareMigrationEnumColumnFit(input).diagnostics).toEqual([
      {
        code: 'enum-column-label-loss',
        column: { schema: 'app', table: 'orders', column: 'old_state' },
        renamedTo: { schema: 'app', table: 'orders', column: 'new_state' },
        beforeType: { schema: 'app', type: 'state_v1' },
        afterType: { schema: 'app', type: 'state_v2' },
        lostLabels: ['draft'],
        sources: [ref],
      },
    ]);
  });

  it('distinguishes schema-qualified enum type names and preserves case-sensitive labels', () => {
    const input: MigrationEnumColumnFitInput = {
      before: {
        complete: true,
        columns: [column('app', 'orders', 'state', 'alpha', 'status')],
        enums: [enumType('alpha', 'status', ['Ready', 'ready'])],
      },
      after: {
        complete: true,
        columns: [column('app', 'orders', 'state', 'beta', 'status')],
        enums: [enumType('beta', 'status', ['ready'])],
      },
      renames: [],
      sources: [ref],
    };

    expect(compareMigrationEnumColumnFit(input).diagnostics).toEqual([
      {
        code: 'enum-column-label-loss',
        column: { schema: 'app', table: 'orders', column: 'state' },
        beforeType: { schema: 'alpha', type: 'status' },
        afterType: { schema: 'beta', type: 'status' },
        lostLabels: ['Ready'],
        sources: [ref],
      },
    ]);
  });

  it('excludes same-type label removal logic and non-retained columns', () => {
    const input: MigrationEnumColumnFitInput = {
      before: {
        complete: true,
        columns: [
          column('app', 'orders', 'state', 'app', 'status'),
          column('app', 'orders', 'removed', 'app', 'legacy'),
        ],
        enums: [enumType('app', 'status', ['open', 'closed']), enumType('app', 'legacy', ['old'])],
      },
      after: {
        complete: true,
        columns: [
          column('app', 'orders', 'state', 'app', 'status'),
          column('app', 'orders', 'added', 'app', 'fresh'),
        ],
        enums: [enumType('app', 'status', ['open']), enumType('app', 'fresh', ['new'])],
      },
      renames: [],
      sources: [ref],
    };

    expect(compareMigrationEnumColumnFit(input).diagnostics).toEqual([]);
  });

  it('rejects incomplete inventories, missing referenced enums, conflicting renames, and malformed inputs', () => {
    const input = base();

    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        after: { complete: true, columns: input.after.columns, enums: [] },
      }),
    ).toThrow('missing enum definition');

    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        renames: [
          {
            from: { schema: 'app', table: 'orders', column: 'state' },
            to: { schema: 'other', table: 'orders', column: 'state' },
          },
        ],
      }),
    ).toThrow('conflicting rename');

    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        before: {
          complete: true,
          columns: [
            column('app', 'orders', 'a', 'app', 'order_state_v1'),
            column('app', 'orders', 'b', 'app', 'order_state_v1'),
          ],
          enums: input.before.enums,
        },
        after: {
          complete: true,
          columns: [
            column('app', 'orders', 'a', 'app', 'order_state_v2'),
            column('app', 'orders', 'b', 'app', 'order_state_v2'),
          ],
          enums: input.after.enums,
        },
        renames: [
          {
            from: { schema: 'app', table: 'orders', column: 'a' },
            to: { schema: 'app', table: 'orders', column: 'b' },
          },
        ],
      }),
    ).toThrow('conflicting rename');

    expect(() => compareMigrationEnumColumnFit({ ...input, sources: [] })).toThrow('invalid input');
    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        before: {
          ...input.before,
          columns: [input.before.columns[0]!, input.before.columns[0]!],
        },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationEnumColumnFit({
        ...input,
        before: {
          ...input.before,
          enums: [input.before.enums[0]!, input.before.enums[0]!],
        },
      }),
    ).toThrow('invalid inventory');
  });
});
