import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexOperatorClasses,
  type IndexOperatorClassDefinition,
  type IndexOperatorClassInventory,
  type IndexOperatorClassKey,
  type MigrationIndexOperatorClassesInput,
} from '../src/migration-index-operator-classes.js';

const source = { path: 'migrations/011_operator_classes.sql', line: 8 };
const op = (schema: string, name: string, resolution: 'explicit' | 'default' = 'explicit') => ({
  schema,
  name,
  resolution,
});
const key = (
  column: string,
  operatorClass = op('pg_catalog', 'int4_ops'),
): IndexOperatorClassKey => ({ column, operatorClass });
const idx = (
  keys: readonly IndexOperatorClassKey[],
  extra: Partial<IndexOperatorClassDefinition> = {},
): IndexOperatorClassDefinition => ({
  schema: 'app',
  table: 'orders',
  name: 'orders_lookup',
  method: 'btree',
  keys,
  ...extra,
});
const inv = (
  indexes: readonly IndexOperatorClassDefinition[],
  complete = true,
): IndexOperatorClassInventory => ({ complete, indexes });
const base = (
  overrides: Partial<MigrationIndexOperatorClassesInput> = {},
): MigrationIndexOperatorClassesInput => ({
  before: inv([idx([key('tenant_id'), key('created_at', op('pg_catalog', 'timestamptz_ops'))])]),
  after: inv([idx([key('tenant_id'), key('created_at', op('pg_catalog', 'timestamptz_ops'))])]),
  sources: [source],
  ...overrides,
});

describe('migration index operator class comparison', () => {
  it('reports exact schema-qualified identities for a changed retained key', () => {
    const result = compareMigrationIndexOperatorClasses(
      base({
        after: inv([
          idx([
            key('tenant_id', op('custom_ops', 'tenant_ops')),
            key('created_at', op('pg_catalog', 'timestamptz_ops')),
          ]),
        ]),
      }),
    );
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'index-key-operator-class-changed',
          schema: 'app',
          table: 'orders',
          name: 'orders_lookup',
          method: 'btree',
          column: 'tenant_id',
          beforeOperatorClass: op('pg_catalog', 'int4_ops'),
          afterOperatorClass: op('custom_ops', 'tenant_ops'),
          sources: [source],
        },
      ],
    });
  });

  it('matches columns by identity across key reorder and ignores included columns', () => {
    const result = compareMigrationIndexOperatorClasses(
      base({
        after: inv([
          idx(
            [
              key('created_at', op('pg_catalog', 'timestamptz_ops')),
              key('tenant_id', op('custom_ops', 'tenant_ops')),
            ],
            { includedColumns: ['total'] },
          ),
        ]),
      }),
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'index-key-operator-class-changed', column: 'tenant_id' },
    ]);
    expect(result.diagnostics).toHaveLength(1);
  });

  it('treats explicit and default resolution of the same identity as equivalent', () => {
    const result = compareMigrationIndexOperatorClasses(
      base({
        before: inv([idx([key('tenant_id', op('pg_catalog', 'int4_ops', 'default'))])]),
        after: inv([idx([key('tenant_id', op('pg_catalog', 'int4_ops', 'explicit'))])]),
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores expression keys and changed methods, and reports missing resolutions', () => {
    const result = compareMigrationIndexOperatorClasses(
      base({
        before: inv([
          idx([{ expression: 'lower(email)', operatorClass: op('pg_catalog', 'text_ops') }], {
            name: 'expr_idx',
          }),
          idx([key('tenant_id')], { name: 'missing_idx' }),
          idx([key('tenant_id')], { name: 'method_idx' }),
        ]),
        after: inv([
          idx([key('email')], { name: 'expr_idx' }),
          idx([{ column: 'tenant_id' }], { name: 'missing_idx' }),
          idx([key('tenant_id')], { name: 'method_idx', method: 'hash' }),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-operator-class-inconclusive',
        side: 'before',
        reason: 'expression-key',
        schema: 'app',
        table: 'orders',
        name: 'expr_idx',
        sources: [source],
      },
      {
        code: 'index-operator-class-inconclusive',
        side: 'after',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'orders',
        name: 'missing_idx',
        column: 'tenant_id',
        sources: [source],
      },
    ]);
  });

  it('suppresses comparisons for incomplete inventories and conflicting duplicate identities', () => {
    const incomplete = compareMigrationIndexOperatorClasses(base({ before: inv([], false) }));
    expect(incomplete.diagnostics).toEqual([
      { code: 'index-operator-class-inventory-incomplete', side: 'before', sources: [source] },
    ]);
    const duplicate = idx([key('tenant_id')]);
    const conflict = compareMigrationIndexOperatorClasses(
      base({ before: inv([duplicate, idx([key('tenant_id', op('custom', 'other'))])]) }),
    );
    expect(conflict.diagnostics).toEqual([
      {
        code: 'index-operator-class-inconclusive',
        side: 'before',
        reason: 'ambiguous-identity',
        schema: 'app',
        table: 'orders',
        name: 'orders_lookup',
        sources: [source],
      },
    ]);
  });

  it('marks repeated ordinary key columns inconclusive on either side', () => {
    const repeated = idx([
      key('c', op('pg_catalog', 'text_ops')),
      key('c', op('pg_catalog', 'text_pattern_ops')),
    ]);
    const result = compareMigrationIndexOperatorClasses(
      base({ before: inv([repeated]), after: inv([repeated]) }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-operator-class-inconclusive',
        side: 'after',
        reason: 'ambiguous-identity',
        schema: 'app',
        table: 'orders',
        name: 'orders_lookup',
        sources: [source],
      },
      {
        code: 'index-operator-class-inconclusive',
        side: 'before',
        reason: 'ambiguous-identity',
        schema: 'app',
        table: 'orders',
        name: 'orders_lookup',
        sources: [source],
      },
    ]);
  });
});
