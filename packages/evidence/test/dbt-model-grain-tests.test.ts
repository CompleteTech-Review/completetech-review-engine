import { describe, expect, it } from 'vitest';
import { compareDbtModelGrainTests } from '../src/dbt-model-grain-tests.js';

const model = (unique_id: string, grain_columns = ['tenant_id', 'order_id']) => ({
  unique_id,
  grain_columns,
});
const test = (
  test_id: string,
  model_id: string,
  semantics: string,
  columns: string[],
  enabled = true,
) => ({
  test_id,
  model_id,
  semantics,
  columns,
  enabled,
});
const compare = (
  beforeTests: unknown[],
  afterTests: unknown[],
  beforeModels = [model('model.a.orders')],
  afterModels = beforeModels,
) =>
  compareDbtModelGrainTests({
    before: { models: beforeModels, tests: beforeTests },
    after: { models: afterModels, tests: afterTests },
  } as never);

describe('dbt model grain test coverage', () => {
  it('reports a dropped key component with the lost not-null test identifier', () => {
    const r = compare(
      [
        test('test.not_null_order', 'model.a.orders', 'not_null', ['order_id']),
        test('test.nn_tenant', 'model.a.orders', 'not_null', ['tenant_id']),
        test('test.unique_pair', 'model.a.orders', 'unique_combination_of_columns', [
          'tenant_id',
          'order_id',
        ]),
      ],
      [
        test('test.nn_tenant', 'model.a.orders', 'not_null', ['tenant_id']),
        test('test.unique_pair', 'model.a.orders', 'unique_combination_of_columns', [
          'tenant_id',
          'order_id',
        ]),
      ],
    );
    expect(r.regressions).toContainEqual(
      expect.objectContaining({
        code: 'missing-not-null',
        column: 'order_id',
        before_test_ids: ['test.not_null_order'],
      }),
    );
  });
  it('treats reordered composite columns as equivalent and never combines single-column uniqueness', () => {
    const r = compare(
      [
        test('a', 'model.a.orders', 'not_null', ['tenant_id']),
        test('b', 'model.a.orders', 'not_null', ['order_id']),
        test('uc-old', 'model.a.orders', 'unique_combination_of_columns', [
          'tenant_id',
          'order_id',
        ]),
      ],
      [
        test('a', 'model.a.orders', 'not_null', ['tenant_id']),
        test('b', 'model.a.orders', 'not_null', ['order_id']),
        test('uc-new', 'model.a.orders', 'unique_combination_of_columns', [
          'order_id',
          'tenant_id',
        ]),
      ],
    );
    expect(r.regressions).toEqual([]);
    const singles = compare(
      [
        test('u1', 'model.a.orders', 'unique', ['tenant_id']),
        test('u2', 'model.a.orders', 'unique', ['order_id']),
      ],
      [
        test('u1', 'model.a.orders', 'unique', ['tenant_id']),
        test('u2', 'model.a.orders', 'unique', ['order_id']),
      ],
    );
    expect(singles.regressions).toContainEqual(
      expect.objectContaining({ code: 'missing-grain-uniqueness', before_test_ids: [] }),
    );
  });
  it('ignores disabled tests and retains model identity across packages', () => {
    const beforeModels = [model('model.alpha.orders')];
    const afterModels = [model('model.beta.orders')];
    const r = compare(
      [
        test(
          'old',
          'model.alpha.orders',
          'unique_combination_of_columns',
          ['tenant_id', 'order_id'],
          false,
        ),
      ],
      [
        test('same-name', 'model.beta.orders', 'unique_combination_of_columns', [
          'tenant_id',
          'order_id',
        ]),
      ],
      beforeModels,
      afterModels,
    );
    expect(r.models.map((m) => m.model_id)).toEqual(['model.alpha.orders', 'model.beta.orders']);
    expect(r.regressions).toContainEqual(
      expect.objectContaining({ model_id: 'model.alpha.orders', code: 'model-removed' }),
    );
  });
  it('marks unknown semantics and unresolved model references inconclusive', () => {
    const r = compare(
      [
        test('mystery', 'model.a.orders', 'custom_test', ['tenant_id', 'order_id']),
        test('orphan', 'model.absent.orders', 'not_null', ['id']),
      ],
      [test('mystery', 'model.a.orders', 'custom_test', ['tenant_id', 'order_id'])],
    );
    expect(r.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining(['unknown-semantics', 'unresolved-model']),
    );
    expect(r.models[0]?.status).toBe('inconclusive');
  });
});
