import { describe, expect, it } from 'vitest';
import { compareDbtRelationshipTestRetarget } from '../src/dbt-relationship-test-retarget.js';

const observation = (
  unique_id: string,
  attached_node: string,
  column_name: string,
  target_unique_id: string | null,
  target_field: string | null,
  overrides: Record<string, unknown> = {},
) => ({
  unique_id,
  attached_node,
  column_name,
  target_unique_id,
  target_field,
  enabled: true,
  source_location: { path: 'models/orders.yml', line: 12 },
  ...overrides,
});
const compare = (before: unknown[], after: unknown[], correspondence: unknown[]) =>
  compareDbtRelationshipTestRetarget({
    before: { tests: before } as never,
    after: { tests: after } as never,
    correspondence: correspondence as never,
  });
const pair = (before_test_id: string, after_test_id: string) => ({ before_test_id, after_test_id });

describe('dbt relationship test retarget comparison', () => {
  it('reports parent-only and field-only switches with both source locations', () => {
    const before = [
      observation(
        'test.pkg.old_parent',
        'model.pkg.orders',
        'customer_id',
        'model.pkg.customers',
        'id',
      ),
      observation('test.pkg.old_field', 'model.pkg.orders', 'region_id', 'model.pkg.regions', 'id'),
    ];
    const after = [
      observation(
        'test.pkg.new_parent',
        'model.pkg.orders',
        'customer_id',
        'model.pkg.people',
        'id',
        {
          source_location: { path: 'models/orders.yml', line: 21 },
        },
      ),
      observation(
        'test.pkg.new_field',
        'model.pkg.orders',
        'region_id',
        'model.pkg.regions',
        'code',
      ),
    ];
    expect(
      compare(before, after, [
        pair('test.pkg.old_parent', 'test.pkg.new_parent'),
        pair('test.pkg.old_field', 'test.pkg.new_field'),
      ]).changes,
    ).toEqual([
      {
        before_test_id: 'test.pkg.old_field',
        after_test_id: 'test.pkg.new_field',
        attached_node: 'model.pkg.orders',
        child_column: 'region_id',
        previous: {
          target_unique_id: 'model.pkg.regions',
          target_field: 'id',
          source_location: { path: 'models/orders.yml', line: 12 },
        },
        current: {
          target_unique_id: 'model.pkg.regions',
          target_field: 'code',
          source_location: { path: 'models/orders.yml', line: 12 },
        },
        evidenceLevel: 'model_inferred',
      },
      {
        before_test_id: 'test.pkg.old_parent',
        after_test_id: 'test.pkg.new_parent',
        attached_node: 'model.pkg.orders',
        child_column: 'customer_id',
        previous: {
          target_unique_id: 'model.pkg.customers',
          target_field: 'id',
          source_location: { path: 'models/orders.yml', line: 12 },
        },
        current: {
          target_unique_id: 'model.pkg.people',
          target_field: 'id',
          source_location: { path: 'models/orders.yml', line: 21 },
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores test name churn when the target is unchanged and compares package-qualified IDs', () => {
    const result = compare(
      [
        observation(
          'test.a.relationships_orders_customer_id__id',
          'model.a.orders',
          'customer_id',
          'model.a.customers',
          'id',
        ),
      ],
      [
        observation(
          'test.b.relationships_orders_customer_id__id',
          'model.a.orders',
          'customer_id',
          'model.b.customers',
          'id',
        ),
      ],
      [
        pair(
          'test.a.relationships_orders_customer_id__id',
          'test.b.relationships_orders_customer_id__id',
        ),
      ],
    );
    expect(result.changes[0]?.previous.target_unique_id).toBe('model.a.customers');
    expect(result.changes[0]?.current.target_unique_id).toBe('model.b.customers');
    expect(
      compare(
        [
          observation(
            'test.pkg.before',
            'model.pkg.orders',
            'customer_id',
            'model.pkg.customers',
            'id',
          ),
        ],
        [
          observation(
            'test.pkg.after',
            'model.pkg.orders',
            'customer_id',
            'model.pkg.customers',
            'id',
          ),
        ],
        [pair('test.pkg.before', 'test.pkg.after')],
      ).changes,
    ).toEqual([]);
  });

  it('does not guess among parallel tests and skips disabled or unresolved observations', () => {
    const b = [
      observation('test.pkg.b1', 'model.pkg.orders', 'customer_id', 'model.pkg.customers', 'id'),
      observation('test.pkg.b2', 'model.pkg.orders', 'customer_id', 'model.pkg.people', 'id'),
      observation('test.pkg.disabled', 'model.pkg.orders', 'x_id', 'model.pkg.x', 'id', {
        enabled: false,
      }),
      observation('test.pkg.unresolved', 'model.pkg.orders', 'y_id', null, null),
    ];
    const a = [
      observation('test.pkg.a1', 'model.pkg.orders', 'customer_id', 'model.pkg.people', 'id'),
      observation('test.pkg.a2', 'model.pkg.orders', 'customer_id', 'model.pkg.customers', 'id'),
      observation('test.pkg.unresolved2', 'model.pkg.orders', 'y_id', null, null),
    ];
    const result = compare(b, a, [pair('test.pkg.unresolved', 'test.pkg.unresolved2')]);
    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'ambiguous-correspondence',
      attached_node: 'model.pkg.orders',
      child_column: 'customer_id',
    });
    expect(result.diagnostics).toContainEqual({
      code: 'unresolved-reference',
      side: 'before',
      test_id: 'test.pkg.unresolved',
    });
    expect(result.diagnostics).toContainEqual({
      code: 'unresolved-reference',
      side: 'after',
      test_id: 'test.pkg.unresolved2',
    });
  });

  it('excludes pairs disabled on either side without losing other changes', () => {
    const before = [
      observation('test.pkg.b1', 'model.pkg.orders', 'x', null, null, { enabled: false }),
      observation('test.pkg.b2', 'model.pkg.orders', 'y', 'model.pkg.old', 'id'),
      observation('test.pkg.b3', 'model.pkg.orders', 'z', 'model.pkg.old', 'id'),
    ];
    const after = [
      observation('test.pkg.a1', 'model.pkg.orders', 'other', 'model.pkg.new', 'id'),
      observation('test.pkg.a2', 'model.pkg.orders', 'y', null, null, { enabled: false }),
      observation('test.pkg.a3', 'model.pkg.orders', 'z', 'model.pkg.new', 'id'),
    ];
    const result = compare(before, after, [
      pair('test.pkg.b1', 'test.pkg.a1'),
      pair('test.pkg.b2', 'test.pkg.a2'),
      pair('test.pkg.b3', 'test.pkg.a3'),
    ]);
    expect(result.changes.map((change) => change.before_test_id)).toEqual(['test.pkg.b3']);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not infer omitted correspondence and rejects duplicate observation IDs', () => {
    expect(
      compare(
        [observation('test.pkg.a', 'model.pkg.orders', 'customer_id', 'model.pkg.customers', 'id')],
        [observation('test.pkg.a', 'model.pkg.orders', 'customer_id', 'model.pkg.people', 'id')],
        [],
      ).changes,
    ).toEqual([]);
    expect(() =>
      compare(
        [
          observation('test.pkg.a', 'model.pkg.orders', 'customer_id', 'model.pkg.customers', 'id'),
          observation('test.pkg.a', 'model.pkg.orders', 'customer_id', 'model.pkg.people', 'id'),
        ],
        [],
        [],
      ),
    ).toThrow('invalid dbt relationship test retarget input');
  });
});
