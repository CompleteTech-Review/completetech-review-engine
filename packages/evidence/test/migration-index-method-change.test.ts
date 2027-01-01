import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexMethodChange,
  type IndexMethodDefinition,
  type IndexMethodInventory,
  type MigrationIndexMethodChangeInput,
} from '../src/migration-index-method-change.js';

const beforeSource = { path: 'migrations/010_before.sql', line: 4 };
const afterSource = { path: 'migrations/011_after.sql', line: 9 };
const idx = (
  schema: string,
  table: string,
  name: string,
  method: string | undefined,
  keyColumns: readonly string[] = ['tenant_id', 'created_at'],
): IndexMethodDefinition => ({ schema, table, name, ...(method ? { method } : {}), keyColumns });
const inv = (indexes: readonly IndexMethodDefinition[], complete = true): IndexMethodInventory => ({
  complete,
  indexes,
});
const base = (
  overrides: Partial<MigrationIndexMethodChangeInput> = {},
): MigrationIndexMethodChangeInput => ({
  before: inv([idx('app', 'orders', 'idx_lookup', 'btree')]),
  after: inv([idx('app', 'orders', 'idx_lookup', 'btree')]),
  beforeSources: [beforeSource],
  afterSources: [afterSource],
  ...overrides,
});

describe('migration index method change comparison', () => {
  it('reports a retained index switching from ordered to hash with both source references', () => {
    expect(
      compareMigrationIndexMethodChange(
        base({ after: inv([idx('app', 'orders', 'idx_lookup', 'hash')]) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'index-method-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_lookup',
        beforeMethod: 'btree',
        afterMethod: 'hash',
        keyColumns: ['tenant_id', 'created_at'],
        beforeSources: [beforeSource],
        afterSources: [afterSource],
      },
    ]);
  });

  it('qualifies identities by schema and orders findings deterministically', () => {
    const input = base({
      before: inv([
        idx('z_schema', 'orders', 'same', 'btree'),
        idx('a_schema', 'orders', 'same', 'btree'),
      ]),
      after: inv([
        idx('z_schema', 'orders', 'same', 'hash'),
        idx('a_schema', 'orders', 'same', 'hash'),
      ]),
    });
    const first = compareMigrationIndexMethodChange(input);
    expect(first.diagnostics.map((item) => ('schema' in item ? item.schema : undefined))).toEqual([
      'a_schema',
      'z_schema',
    ]);
    expect(
      compareMigrationIndexMethodChange({
        ...input,
        before: inv([...input.before.indexes].reverse()),
        after: inv([...input.after.indexes].reverse()),
      }),
    ).toEqual(first);
  });

  it('does not report unchanged methods, including matching effective defaults', () => {
    expect(compareMigrationIndexMethodChange(base()).diagnostics).toEqual([]);
    expect(
      compareMigrationIndexMethodChange(
        base({
          before: inv([idx('app', 'orders', 'idx_lookup', 'btree')]),
          after: inv([idx('app', 'orders', 'idx_lookup', 'btree')]),
        }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('distinguishes unknown methods and changed key definitions', () => {
    expect(
      compareMigrationIndexMethodChange(
        base({ before: inv([idx('app', 'orders', 'idx_lookup', undefined)]) }),
      ).diagnostics,
    ).toContainEqual({
      code: 'index-method-inconclusive',
      side: 'before',
      reason: 'unknown-method',
      schema: 'app',
      table: 'orders',
      name: 'idx_lookup',
      beforeSources: [beforeSource],
      afterSources: [afterSource],
    });
    expect(
      compareMigrationIndexMethodChange(
        base({
          after: inv([idx('app', 'orders', 'idx_lookup', 'hash', ['created_at', 'tenant_id'])]),
        }),
      ).diagnostics,
    ).toContainEqual({
      code: 'index-method-inconclusive',
      side: 'both',
      reason: 'key-definition-changed',
      schema: 'app',
      table: 'orders',
      name: 'idx_lookup',
      beforeSources: [beforeSource],
      afterSources: [afterSource],
    });
  });

  it('reports unavailable inventories and suppresses transition findings', () => {
    expect(
      compareMigrationIndexMethodChange(
        base({
          before: inv([idx('app', 'orders', 'idx_lookup', 'btree')], false),
          after: inv([idx('app', 'orders', 'idx_lookup', 'hash')]),
        }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'index-method-inventory-incomplete',
        side: 'before',
        beforeSources: [beforeSource],
        afterSources: [afterSource],
      },
    ]);
  });

  it('marks duplicate qualified identities ambiguous', () => {
    expect(
      compareMigrationIndexMethodChange(
        base({
          before: inv([
            idx('app', 'orders', 'idx_lookup', 'btree'),
            idx('app', 'orders', 'idx_lookup', 'hash'),
          ]),
        }),
      ).diagnostics,
    ).toContainEqual({
      code: 'index-method-inconclusive',
      side: 'before',
      reason: 'ambiguous-identity',
      schema: 'app',
      table: 'orders',
      name: 'idx_lookup',
      beforeSources: [beforeSource],
      afterSources: [afterSource],
    });
  });
});
