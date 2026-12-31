import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalKeyTestFit } from '../src/dbt-incremental-key-test-fit.js';

const model = (
  unique_id: string,
  unique_key: string[] | string | null,
  materialized = 'incremental',
) => ({ unique_id, materialized, unique_key });
const manifest = (...models: ReturnType<typeof model>[]) => ({ models });
const test = (
  test_id: string,
  model_id: string,
  columns: string[] | null,
  extra: Record<string, unknown> = {},
) => ({
  test_id,
  model_id,
  columns,
  kind: 'unique_combination',
  filter: null,
  enabled: true,
  resolved: true,
  ...extra,
});
const inventory = (...tests: ReturnType<typeof test>[]) => ({ complete: true, tests });
const compare = (base: unknown, head: unknown, baseTests: unknown, headTests: unknown) =>
  compareDbtIncrementalKeyTestFit({
    base: base as never,
    head: head as never,
    baseTests: baseTests as never,
    headTests: headTests as never,
  });

describe('dbt incremental key test fit', () => {
  it('reports lost composite coverage when the key changes but test identity and enabled state stay the same', () => {
    const id = 'model.shop.orders';
    const result = compare(
      manifest(model(id, ['tenant_id', 'order_id'])),
      manifest(model(id, ['tenant_id', 'order_id', 'line_id'])),
      inventory(test('test.shop.orders_key', id, ['order_id', 'tenant_id'])),
      inventory(test('test.shop.orders_key', id, ['order_id', 'tenant_id'])),
    );
    expect(result.findings).toEqual([
      {
        model_id: id,
        base_columns: ['order_id', 'tenant_id'],
        head_columns: ['line_id', 'order_id', 'tenant_id'],
        base_test_ids: ['test.shop.orders_key'],
        head_test_ids: [],
        code: 'key-test-coverage-lost',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('compares unordered sets, collapses repeated components, and accepts a replacement combination test', () => {
    const id = 'model.shop.orders';
    const result = compare(
      manifest(model(id, ['tenant_id', 'order_id'])),
      manifest(model(id, ['order_id', 'tenant_id', 'tenant_id'])),
      inventory(test('test.shop.old', id, ['tenant_id', 'order_id'])),
      inventory(test('test.shop.replacement', id, ['tenant_id', 'order_id'])),
    );
    expect(result.findings).toEqual([]);
  });

  it('rejects individual uniqueness, filtered and disabled tests, and tests attached to another model', () => {
    const id = 'model.shop.orders';
    const other = 'model.shop.other';
    const result = compare(
      manifest(model(id, ['a', 'b'])),
      manifest(model(id, ['a', 'b', 'c'])),
      inventory(test('test.shop.old', id, ['a', 'b'])),
      inventory(
        test('test.shop.single', id, ['a'], { kind: 'unique' }),
        test('test.shop.filtered', id, ['a', 'b', 'c'], { filter: 'filtered' }),
        test('test.shop.disabled', id, ['a', 'b', 'c'], { enabled: false }),
        test('test.shop.other', other, ['a', 'b', 'c']),
      ),
    );
    expect(result.findings).toHaveLength(1);
  });

  it('keeps unresolved expressions and incomplete inventories inconclusive', () => {
    const id = 'model.shop.orders';
    const incomplete = {
      complete: false,
      tests: [test('test.shop.unknown', id, null, { resolved: false })],
    };
    const result = compare(
      manifest(model(id, ['a', 'b'])),
      manifest(model(id, ['a', 'b', 'c'])),
      inventory(test('test.shop.old', id, ['a', 'b'])),
      incomplete,
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toContainEqual({ code: 'incomplete-test-inventory', side: 'head' });
    expect(result.diagnostics).toContainEqual({
      code: 'unresolved-test',
      model_id: id,
      test_id: 'test.shop.unknown',
      side: 'head',
    });
    expect(() =>
      compare(
        manifest(model(id, ['a', 'concat(b)'])),
        manifest(model(id, ['a', 'b'])),
        inventory(),
        inventory(),
      ),
    ).not.toThrow();
    const expression = compare(
      manifest(model(id, ['a', 'b'])),
      manifest(model(id, ['a', 'concat(b)'])),
      inventory(),
      inventory(),
    );
    expect(expression.diagnostics).toContainEqual({
      code: 'unsupported-key-expression',
      model_id: id,
      side: 'head',
    });
  });

  it('does not infer per-column tests as a composite, and validates malformed or oversized inventories', () => {
    const id = 'model.shop.orders';
    const result = compare(
      manifest(model(id, ['a', 'b'])),
      manifest(model(id, ['a', 'b', 'c'])),
      inventory(test('test.shop.old', id, ['a', 'b'])),
      inventory(
        test('test.shop.a', id, ['a'], { kind: 'unique' }),
        test('test.shop.b', id, ['b'], { kind: 'unique' }),
      ),
    );
    expect(result.findings).toHaveLength(1);
    expect(() =>
      compare(manifest(model('bad id', ['a'])), manifest(), inventory(), inventory()),
    ).toThrow();
    expect(() =>
      compare(
        manifest(...Array.from({ length: 5001 }, (_, i) => model(`model.shop.m${i}`, ['a']))),
        manifest(),
        inventory(),
        inventory(),
      ),
    ).toThrow();
  });
});
