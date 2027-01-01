import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationIndexKeyPayloadSwaps,
  type MigrationIndexDefinition,
} from '../src/migration-index-key-payload-swap.js';

const column = (schema: string, table: string, name: string) => ({ schema, table, column: name });
const key = (name: string, table = 'orders') => ({
  kind: 'column' as const,
  column: column('public', table, name),
});
const expression = { kind: 'expression' as const };
const ref = { path: 'migrations/012.sql', line: 18 };
const index = (
  table: string,
  name: string,
  keys: MigrationIndexDefinition['keys'],
  include: readonly ReturnType<typeof column>[] = [],
): MigrationIndexDefinition => ({
  schema: 'public',
  table,
  index: name,
  keys,
  include,
});

const compare = (
  before: readonly MigrationIndexDefinition[],
  after: readonly MigrationIndexDefinition[],
  renames: readonly { from: ReturnType<typeof column>; to: ReturnType<typeof column> }[] = [],
) =>
  analyzeMigrationIndexKeyPayloadSwaps({
    before: { complete: true, indexes: before },
    after: { complete: true, indexes: after },
    renames,
    sources: [ref],
  });

describe('migration index key payload swaps', () => {
  it('finds a key moved to INCLUDE even when the total column set is unchanged', () => {
    expect(
      compare(
        [index('orders', 'orders_lookup', [key('tenant_id'), key('created_at')])],
        [
          index(
            'orders',
            'orders_lookup',
            [key('tenant_id')],
            [column('public', 'orders', 'created_at')],
          ),
        ],
      ).diagnostics,
    ).toEqual([
      {
        code: 'index-key-moved-to-include',
        index: { schema: 'public', table: 'orders', index: 'orders_lookup' },
        firstLostKeyPosition: 2,
        retainedLeadingKeyPrefix: [column('public', 'orders', 'tenant_id')],
        displacedKeys: [column('public', 'orders', 'created_at')],
        sources: [ref],
      },
    ]);
  });

  it('reports the first lost position and all later displaced keys', () => {
    const result = compare(
      [index('orders', 'lookup', [key('a'), key('b'), key('c'), key('d')])],
      [
        index(
          'orders',
          'lookup',
          [key('a'), key('d')],
          [column('public', 'orders', 'b'), column('public', 'orders', 'c')],
        ),
      ],
    );
    expect(result.diagnostics[0]).toMatchObject({
      firstLostKeyPosition: 2,
      retainedLeadingKeyPrefix: [column('public', 'orders', 'a')],
      displacedKeys: [column('public', 'orders', 'b'), column('public', 'orders', 'c')],
    });
  });

  it('preserves explicit renames when matching keys to included payload', () => {
    const result = analyzeMigrationIndexKeyPayloadSwaps({
      before: {
        complete: true,
        indexes: [index('orders', 'lookup', [key('tenant_old'), key('created_at')])],
      },
      after: {
        complete: true,
        indexes: [
          index(
            'orders',
            'lookup',
            [key('tenant_new')],
            [column('public', 'orders', 'created_at')],
          ),
        ],
      },
      renames: [
        {
          from: column('public', 'orders', 'tenant_old'),
          to: column('public', 'orders', 'tenant_new'),
        },
      ],
      sources: [ref],
    });
    expect(result.diagnostics[0]).toMatchObject({
      firstLostKeyPosition: 2,
      retainedLeadingKeyPrefix: [column('public', 'orders', 'tenant_old')],
    });
  });

  it('ignores pure INCLUDE reordering and additions when all keys remain leading', () => {
    expect(
      compare(
        [
          index(
            'orders',
            'lookup',
            [key('a'), key('b')],
            [column('public', 'orders', 'x'), column('public', 'orders', 'y')],
          ),
        ],
        [
          index(
            'orders',
            'lookup',
            [key('a'), key('b')],
            [
              column('public', 'orders', 'y'),
              column('public', 'orders', 'x'),
              column('public', 'orders', 'new_payload'),
            ],
          ),
        ],
      ).diagnostics,
    ).toEqual([]);
  });

  it('scopes identical index names by schema and table', () => {
    expect(
      compare(
        [
          index('orders', 'lookup', [key('a'), key('b')]),
          index('invoices', 'lookup', [key('a', 'invoices'), key('b', 'invoices')]),
        ],
        [
          index('orders', 'lookup', [key('a')], [column('public', 'orders', 'b')]),
          index('invoices', 'lookup', [key('a', 'invoices'), key('b', 'invoices')]),
        ],
      ).diagnostics.map((d) => d.index.table),
    ).toEqual(['orders']);
  });

  it('does not infer identity across expression keys', () => {
    expect(
      compare(
        [index('orders', 'lookup', [key('a'), expression, key('b')])],
        [index('orders', 'lookup', [key('a'), key('b')], [column('public', 'orders', 'c')])],
      ).diagnostics,
    ).toEqual([]);
  });

  it('rejects incomplete, duplicate, malformed, or oversized inventories', () => {
    const base = {
      before: { complete: true, indexes: [index('orders', 'lookup', [key('a')])] },
      after: { complete: true, indexes: [] },
      renames: [],
      sources: [ref],
    };
    expect(() =>
      analyzeMigrationIndexKeyPayloadSwaps({
        ...base,
        before: { ...base.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compare([index('orders', 'lookup', [key('a')]), index('orders', 'lookup', [key('b')])], []),
    ).toThrow('duplicate index');
    expect(() =>
      compare(
        [],
        [],
        [{ from: column('public', 'orders', 'a'), to: column('public', 'elsewhere', 'b') }],
      ),
    ).toThrow('conflicting rename');
    expect(() => compare([], Array(10001).fill(index('orders', 'i', [])))).toThrow(
      'invalid inventory',
    );
  });
});
