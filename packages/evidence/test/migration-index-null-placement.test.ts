import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexNullPlacement,
  type IndexNullPlacementDefinition,
  type IndexNullPlacementInventory,
  type IndexNullPlacementKey,
  type MigrationIndexNullPlacementInput,
} from '../src/migration-index-null-placement.js';

const sourceA = { path: 'migrations/010_indexes.sql', line: 12 };
const sourceB = { path: 'migrations/002_base.sql', line: 4 };

const key = (
  column: string,
  direction: 'asc' | 'desc',
  effectiveNullPlacement: 'nulls_first' | 'nulls_last',
  nullPlacementForm?: 'explicit' | 'default',
): IndexNullPlacementKey => ({
  column,
  direction,
  effectiveNullPlacement,
  ...(nullPlacementForm ? { nullPlacementForm } : {}),
});

const idx = (
  schema: string,
  table: string,
  name: string,
  keys: readonly IndexNullPlacementKey[],
  extra: Partial<IndexNullPlacementDefinition> = {},
): IndexNullPlacementDefinition => ({
  schema,
  table,
  name,
  method: 'btree',
  keys,
  ...extra,
});

const inv = (
  indexes: readonly IndexNullPlacementDefinition[],
  complete = true,
): IndexNullPlacementInventory => ({
  complete,
  indexes,
});

const base = (
  overrides: Partial<MigrationIndexNullPlacementInput> = {},
): MigrationIndexNullPlacementInput => ({
  before: inv([
    idx('app', 'orders', 'idx_orders_tenant_due', [
      key('tenant_id', 'asc', 'nulls_last', 'default'),
      key('due_at', 'desc', 'nulls_first', 'default'),
    ]),
  ]),
  after: inv([
    idx('app', 'orders', 'idx_orders_tenant_due', [
      key('tenant_id', 'asc', 'nulls_last', 'default'),
      key('due_at', 'desc', 'nulls_first', 'default'),
    ]),
  ]),
  sources: [sourceA],
  ...overrides,
});

describe('migration index null placement comparison', () => {
  it('returns no findings for unchanged placements and static_tool provenance', () => {
    const result = compareMigrationIndexNullPlacement(base());
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
    });
  });

  it('treats explicit and default forms as equal when effective placement matches', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        before: inv([
          idx('app', 'orders', 'idx_orders_tenant_due', [
            key('tenant_id', 'asc', 'nulls_last', 'default'),
            key('due_at', 'desc', 'nulls_first', 'explicit'),
          ]),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_due', [
            key('tenant_id', 'asc', 'nulls_last', 'explicit'),
            key('due_at', 'desc', 'nulls_first'),
          ]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a single key changing in a composite index with sorted migration coordinates', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        sources: [sourceA, sourceB],
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_due', [
            key('tenant_id', 'asc', 'nulls_last', 'default'),
            key('due_at', 'desc', 'nulls_last', 'explicit'),
          ]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-null-placement-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_due',
        changes: [
          {
            ordinal: 2,
            column: 'due_at',
            direction: 'desc',
            beforeNullPlacement: 'nulls_first',
            afterNullPlacement: 'nulls_last',
          },
        ],
        sources: [sourceB, sourceA],
      },
    ]);
  });

  it('distinguishes identical index names across separate schemas', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        before: inv([
          idx('schema_a', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_last')]),
          idx('schema_b', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_last')]),
        ]),
        after: inv([
          idx('schema_a', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_last')]),
          idx('schema_b', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_first')]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-null-placement-changed',
        schema: 'schema_b',
        table: 'orders',
        name: 'idx_due',
        changes: [
          {
            ordinal: 1,
            column: 'due_at',
            direction: 'asc',
            beforeNullPlacement: 'nulls_last',
            afterNullPlacement: 'nulls_first',
          },
        ],
        sources: [sourceA],
      },
    ]);
  });

  it('ignores changes limited to included columns and ignores added or removed indexes', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        before: inv([
          idx('app', 'orders', 'idx_removed', [key('status', 'asc', 'nulls_last')]),
          idx('app', 'orders', 'idx_kept', [key('due_at', 'asc', 'nulls_last')], {
            includedColumns: ['status'],
          }),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_kept', [key('due_at', 'asc', 'nulls_last')], {
            includedColumns: ['status', 'total_cents'],
          }),
          idx('app', 'orders', 'idx_added', [key('customer_id', 'asc', 'nulls_first')]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports unknown defaults as inconclusive without guessing engine defaults', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        before: inv([
          idx('app', 'orders', 'idx_unknown_default', [{ column: 'due_at', direction: 'asc' }]),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_unknown_default', [key('due_at', 'asc', 'nulls_first')]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-null-placement-inconclusive',
        side: 'before',
        reason: 'unknown-null-placement',
        schema: 'app',
        table: 'orders',
        name: 'idx_unknown_default',
        sources: [sourceA],
      },
    ]);
  });

  it('reports expression keys as inconclusive', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_email_lower', [key('email', 'asc', 'nulls_last')], {
            expressions: ['lower(email)'],
          }),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_email_lower', [key('email', 'asc', 'nulls_first')], {
            expressions: ['lower(email)'],
          }),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-null-placement-inconclusive',
        side: 'after',
        reason: 'expression-key',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email_lower',
        sources: [sourceA],
      },
      {
        code: 'index-null-placement-inconclusive',
        side: 'before',
        reason: 'expression-key',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email_lower',
        sources: [sourceA],
      },
    ]);
  });

  it('keeps reversed sort directions distinct from null placement changes', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        before: inv([idx('app', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_last')])]),
        after: inv([idx('app', 'orders', 'idx_due', [key('due_at', 'desc', 'nulls_first')])]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-null-placement-inconclusive',
        side: 'both',
        reason: 'direction-mismatch',
        schema: 'app',
        table: 'orders',
        name: 'idx_due',
        sources: [sourceA],
      },
    ]);
  });

  it('reports key column mismatches and non-btree methods as inconclusive', () => {
    const result = compareMigrationIndexNullPlacement(
      base({
        before: inv([
          idx('app', 'orders', 'idx_keys', [key('tenant_id', 'asc', 'nulls_last')]),
          idx('app', 'orders', 'idx_gin', [key('payload', 'asc', 'nulls_last')], {
            method: 'gin',
          }),
          {
            schema: 'app',
            table: 'orders',
            name: 'idx_no_method',
            keys: [key('status', 'asc', 'nulls_last')],
          },
        ]),
        after: inv([
          idx('app', 'orders', 'idx_keys', [key('customer_id', 'asc', 'nulls_first')]),
          idx('app', 'orders', 'idx_gin', [key('payload', 'asc', 'nulls_first')], {
            method: 'gin',
          }),
          {
            schema: 'app',
            table: 'orders',
            name: 'idx_no_method',
            keys: [key('status', 'asc', 'nulls_first')],
          },
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-null-placement-inconclusive',
        side: 'after',
        reason: 'unsupported-method',
        schema: 'app',
        table: 'orders',
        name: 'idx_gin',
        sources: [sourceA],
      },
      {
        code: 'index-null-placement-inconclusive',
        side: 'after',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'orders',
        name: 'idx_no_method',
        sources: [sourceA],
      },
      {
        code: 'index-null-placement-inconclusive',
        side: 'before',
        reason: 'unsupported-method',
        schema: 'app',
        table: 'orders',
        name: 'idx_gin',
        sources: [sourceA],
      },
      {
        code: 'index-null-placement-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'orders',
        name: 'idx_no_method',
        sources: [sourceA],
      },
      {
        code: 'index-null-placement-inconclusive',
        side: 'both',
        reason: 'key-mismatch',
        schema: 'app',
        table: 'orders',
        name: 'idx_keys',
        sources: [sourceA],
      },
    ]);
  });

  it('produces identical sorted diagnostics regardless of input order', () => {
    const idxZ = idx('z_schema', 'orders', 'idx_z', [key('due_at', 'asc', 'nulls_last')]);
    const idxZAfter = idx('z_schema', 'orders', 'idx_z', [key('due_at', 'asc', 'nulls_first')]);
    const idxA = idx('a_schema', 'orders', 'idx_a', [key('due_at', 'desc', 'nulls_first')]);
    const idxAAfter = idx('a_schema', 'orders', 'idx_a', [key('due_at', 'desc', 'nulls_last')]);

    const first = compareMigrationIndexNullPlacement({
      before: inv([idxZ, idxA]),
      after: inv([idxZAfter, idxAAfter]),
      sources: [sourceA, sourceB],
    });
    const second = compareMigrationIndexNullPlacement({
      before: inv([idxA, idxZ]),
      after: inv([idxAAfter, idxZAfter]),
      sources: [sourceB, sourceA],
    });
    expect(second).toEqual(first);
    expect(
      first.diagnostics.map((d) => (d.code === 'index-null-placement-changed' ? d.schema : '')),
    ).toEqual(['a_schema', 'z_schema']);
  });

  it('reports incomplete inventories and duplicate identities without emitting change findings', () => {
    const incomplete = compareMigrationIndexNullPlacement(
      base({
        before: inv([], false),
        after: inv([idx('app', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_first')])]),
      }),
    );
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'index-null-placement-inventory-incomplete',
        side: 'before',
        sources: [sourceA],
      },
    ]);

    const dup = compareMigrationIndexNullPlacement(
      base({
        before: inv([
          idx('app', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_last')]),
          idx('app', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_first')]),
        ]),
        after: inv([idx('app', 'orders', 'idx_due', [key('due_at', 'asc', 'nulls_first')])]),
      }),
    );
    expect(dup.diagnostics).toEqual([
      {
        code: 'index-null-placement-inconclusive',
        side: 'before',
        reason: 'ambiguous-identity',
        schema: 'app',
        table: 'orders',
        name: 'idx_due',
        sources: [sourceA],
      },
    ]);
  });

  it('truncates diagnostics deterministically when output exceeds the bound', () => {
    const beforeList: IndexNullPlacementDefinition[] = [];
    const afterList: IndexNullPlacementDefinition[] = [];
    for (let i = 0; i < 1005; i++) {
      const name = `idx_${String(i).padStart(4, '0')}`;
      beforeList.push(idx('app', 'orders', name, [key('due_at', 'asc', 'nulls_last')]));
      afterList.push(idx('app', 'orders', name, [key('due_at', 'asc', 'nulls_first')]));
    }
    const result = compareMigrationIndexNullPlacement({
      before: inv(beforeList),
      after: inv(afterList),
      sources: [sourceA],
    });
    expect(result.diagnostics).toHaveLength(1000);
    expect(result.diagnostics[999]).toEqual({
      code: 'index-null-placement-output-truncated',
      omitted: 6,
      limit: 1000,
      sources: [sourceA],
    });
  });

  it('rejects malformed sources, inventories and over-limit key arrays', () => {
    expect(() =>
      compareMigrationIndexNullPlacement({
        ...base(),
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexNullPlacement({
        ...base(),
        sources: [sourceA, sourceA],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexNullPlacement({
        ...base(),
        sources: [],
      }),
    ).toThrow('invalid sources');

    expect(() =>
      compareMigrationIndexNullPlacement({
        ...base(),
        before: { complete: true, indexes: [null as unknown as IndexNullPlacementDefinition] },
      }),
    ).toThrow('invalid index');

    expect(() =>
      compareMigrationIndexNullPlacement({
        ...base(),
        before: inv([
          idx(
            'app',
            'orders',
            'idx_too_many_keys',
            Array.from({ length: 65 }, (_, i) => key(`col_${i}`, 'asc', 'nulls_last')),
          ),
        ]),
      }),
    ).toThrow('invalid keys');
  });
});
