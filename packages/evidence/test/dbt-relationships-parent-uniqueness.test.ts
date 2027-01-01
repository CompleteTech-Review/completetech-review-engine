import { describe, expect, it } from 'vitest';
import { compareDbtRelationshipsParentUniqueness } from '../src/dbt-relationships-parent-uniqueness.js';

const relationship = (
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
  source_location: { path: 'models/orders.yml', line: 10 },
  ...overrides,
});
const uniqueness = (
  unique_id: string,
  model_unique_id: string,
  columns: string[] | null,
  overrides: Record<string, unknown> = {},
) => ({
  unique_id,
  model_unique_id,
  columns,
  enabled: true,
  source_location: { path: 'models/customers.yml', line: 8 },
  ...overrides,
});
const inventory = (
  relationships: unknown[] = [],
  uniquenessTests: unknown[] = [],
  models: string[] = ['model.pkg.orders', 'model.pkg.customers'],
) => ({ relationships, uniquenessTests, models });
const compare = (input: unknown) => compareDbtRelationshipsParentUniqueness(input as never);

describe('dbt relationship parent uniqueness loss', () => {
  it('reports only when the last enabled single-column parent guarantee disappears', () => {
    const result = compare({
      before: inventory(
        [
          relationship(
            'test.pkg.orders_customer',
            'model.pkg.orders',
            'customer_id',
            'model.pkg.customers.v2',
            'id',
          ),
        ],
        [
          uniqueness('test.pkg.customer_pk', 'model.pkg.customers.v2', ['id']),
          uniqueness('test.pkg.customer_id_unique', 'model.pkg.customers.v2', ['id']),
        ],
        ['model.pkg.orders', 'model.pkg.customers.v2'],
      ),
      after: inventory(
        [
          relationship(
            'test.pkg.orders_customer',
            'model.pkg.orders',
            'customer_id',
            'model.pkg.customers.v2',
            'id',
          ),
        ],
        [uniqueness('test.pkg.composite', 'model.pkg.customers.v2', ['id', 'tenant_id'])],
        ['model.pkg.orders', 'model.pkg.customers.v2'],
      ),
    });
    expect(result.losses).toEqual([
      {
        parent_model_id: 'model.pkg.customers.v2',
        parent_column: 'id',
        prior_supporting_test_ids: ['test.pkg.customer_id_unique', 'test.pkg.customer_pk'],
        affected_relationship_test_ids: ['test.pkg.orders_customer'],
        affected_relationships: [
          {
            relationship_test_id: 'test.pkg.orders_customer',
            child_model_id: 'model.pkg.orders',
            child_column: 'customer_id',
            parent_column: 'id',
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats another enabled equivalent test as replacement and ignores disabled tests', () => {
    const retained = [
      relationship('test.pkg.rel', 'model.pkg.orders', 'customer_id', 'model.pkg.customers', 'id'),
    ];
    const before = inventory(retained, [uniqueness('test.pkg.old', 'model.pkg.customers', ['id'])]);
    const replacement = compare({
      before,
      after: inventory(retained, [uniqueness('test.pkg.new', 'model.pkg.customers', ['id'])]),
    });
    expect(replacement.losses).toEqual([]);
    const disabled = compare({
      before,
      after: inventory(retained, [
        uniqueness('test.pkg.new', 'model.pkg.customers', ['id'], { enabled: false }),
      ]),
    });
    expect(disabled.losses[0]?.prior_supporting_test_ids).toEqual(['test.pkg.old']);
  });

  it('keeps model versions distinct and reports only retained relationships targeting the exact version', () => {
    const before = inventory(
      [
        relationship(
          'test.pkg.rel',
          'model.pkg.orders',
          'customer_id',
          'model.pkg.customers.v1',
          'id',
        ),
      ],
      [uniqueness('test.pkg.u', 'model.pkg.customers.v1', ['id'])],
      ['model.pkg.orders', 'model.pkg.customers.v1', 'model.pkg.customers.v2'],
    );
    const after = inventory(
      [
        relationship(
          'test.pkg.rel',
          'model.pkg.orders',
          'customer_id',
          'model.pkg.customers.v1',
          'id',
        ),
      ],
      [],
      ['model.pkg.orders', 'model.pkg.customers.v1', 'model.pkg.customers.v2'],
    );
    expect(compare({ before, after }).losses[0]?.parent_model_id).toBe('model.pkg.customers.v1');
    expect(
      compare({
        before,
        after: inventory(
          [
            relationship(
              'test.pkg.rel',
              'model.pkg.orders',
              'customer_id',
              'model.pkg.customers.v2',
              'id',
            ),
          ],
          [],
          ['model.pkg.orders', 'model.pkg.customers.v1', 'model.pkg.customers.v2'],
        ),
      }).losses,
    ).toEqual([]);
  });

  it('does not claim loss with missing parent inventory or unresolved custom uniqueness macros', () => {
    const before = inventory(
      [
        relationship(
          'test.pkg.rel',
          'model.pkg.orders',
          'customer_id',
          'model.pkg.customers',
          'id',
        ),
      ],
      [uniqueness('test.pkg.u', 'model.pkg.customers', ['id'])],
    );
    const missing = compare({
      before,
      after: inventory(
        [
          relationship(
            'test.pkg.rel',
            'model.pkg.orders',
            'customer_id',
            'model.pkg.customers',
            'id',
          ),
        ],
        [],
        ['model.pkg.orders'],
      ),
    });
    expect(missing.losses).toEqual([]);
    expect(missing.diagnostics).toContainEqual({
      code: 'missing-model-inventory',
      side: 'after',
      model_id: 'model.pkg.customers',
    });

    const unresolved = compare({
      before,
      after: inventory(
        [
          relationship(
            'test.pkg.rel',
            'model.pkg.orders',
            'customer_id',
            'model.pkg.customers',
            'id',
          ),
        ],
        [uniqueness('test.pkg.custom', 'model.pkg.customers', null)],
      ),
    });
    expect(unresolved.losses).toEqual([]);
    expect(unresolved.diagnostics).toContainEqual({
      code: 'unresolved-uniqueness-test',
      side: 'after',
      test_id: 'test.pkg.custom',
      model_id: 'model.pkg.customers',
    });
  });

  it('ignores non-retained, disabled, unresolved, and unrelated relationship observations', () => {
    const result = compare({
      before: inventory(
        [
          relationship('test.pkg.removed', 'model.pkg.orders', 'x_id', 'model.pkg.customers', 'id'),
          relationship(
            'test.pkg.disabled',
            'model.pkg.orders',
            'y_id',
            'model.pkg.customers',
            'id',
          ),
          relationship('test.pkg.unresolved', 'model.pkg.orders', 'z_id', null, null),
        ],
        [uniqueness('test.pkg.u', 'model.pkg.customers', ['id'])],
      ),
      after: inventory([
        relationship('test.pkg.disabled', 'model.pkg.orders', 'y_id', 'model.pkg.customers', 'id', {
          enabled: false,
        }),
        relationship('test.pkg.unresolved', 'model.pkg.orders', 'z_id', null, null),
      ]),
    });
    expect(result.losses).toEqual([]);
  });

  it('rejects malformed and duplicate inventory records', () => {
    expect(() =>
      compare({
        before: inventory([
          relationship('test.pkg.r', 'model.pkg.orders', 'bad-col', 'model.pkg.customers', 'id'),
        ]),
        after: inventory(),
      }),
    ).toThrow('invalid dbt relationships parent uniqueness input');
    expect(() =>
      compare({
        before: inventory(
          [],
          [
            uniqueness('test.pkg.u', 'model.pkg.customers', ['id']),
            uniqueness('test.pkg.u', 'model.pkg.customers', ['name']),
          ],
        ),
        after: inventory(),
      }),
    ).toThrow('invalid dbt relationships parent uniqueness input');
  });
});
