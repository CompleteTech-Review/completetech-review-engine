import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalKeyNullability } from '../src/dbt-incremental-key-nullability.js';

const model = (
  unique_id: string,
  unique_key: unknown,
  columns: unknown[],
  tests: unknown[] = [],
) => ({
  unique_id,
  materialization: 'incremental',
  unique_key,
  columns,
  tests,
});
const column = (name: string, not_null: boolean) => ({ name, not_null });
const test = (unique_id: string, column_name: string, enabled = true) => ({
  unique_id,
  column_name,
  test_type: 'not_null',
  enabled,
});
const manifest = (models: unknown[], complete = true) => ({ models, complete });
const compare = (base: unknown, head: unknown) =>
  compareDbtIncrementalKeyNullability({ base: base as never, head: head as never });
const id = 'model.shop.orders';

describe('dbt incremental key nullability', () => {
  it('finds lost protections by component when key order is changed', () => {
    const result = compare(
      manifest([
        model(
          id,
          ['tenant_id', 'order_id'],
          [column('tenant_id', true), column('order_id', true)],
          [test('test.shop.t', 'tenant_id'), test('test.shop.o', 'order_id')],
        ),
      ]),
      manifest([
        model(
          id,
          ['order_id', 'tenant_id'],
          [column('tenant_id', false), column('order_id', true)],
          [test('test.shop.o', 'order_id')],
        ),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'key-component-protection-lost',
        model_id: id,
        column: 'tenant_id',
        lost: ['declared-not-null-constraint', 'direct-not-null-test'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports constraint loss while retaining test coverage as a separate protection', () => {
    const result = compare(
      manifest([
        model(id, 'order_id', [column('order_id', true)], [test('test.shop.o', 'order_id')]),
      ]),
      manifest([
        model(id, 'order_id', [column('order_id', false)], [test('test.shop.o', 'order_id')]),
      ]),
    );
    expect(result.findings[0]?.lost).toEqual(['declared-not-null-constraint']);
  });

  it('ignores unrelated column changes and unchanged key components', () => {
    const result = compare(
      manifest([
        model(
          id,
          ['tenant_id', 'order_id'],
          [column('tenant_id', true), column('order_id', true), column('payload', true)],
        ),
      ]),
      manifest([
        model(
          id,
          ['tenant_id', 'order_id'],
          [column('tenant_id', true), column('order_id', false), column('payload', false)],
        ),
      ]),
    );
    expect(result.findings.map((finding) => finding.column)).toEqual(['order_id']);
  });

  it('skips expression keys and does not pair renamed models by name', () => {
    const result = compare(
      manifest([
        model(id, 'lower(order_id)', [column('order_id', true)]),
        model('model.shop.old', 'id', [column('id', true)]),
      ]),
      manifest([
        model(id, 'lower(order_id)', [column('order_id', false)]),
        model('model.shop.new', 'id', [column('id', false)]),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toContain('expression-key');
  });

  it('does not count disabled tests and diagnoses missing inventories and key metadata', () => {
    const result = compare(
      manifest([
        model(id, 'order_id', [column('order_id', true)], [test('test.shop.o', 'order_id')]),
      ]),
      manifest([model(id, undefined, [], [test('test.shop.o', 'order_id', false)])]),
    );
    expect(result.findings).toEqual([]);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toContain('missing-key-metadata');
  });

  it('treats a disabled head test as absent coverage', () => {
    const result = compare(
      manifest([
        model(id, 'order_id', [column('order_id', true)], [test('test.shop.o', 'order_id')]),
      ]),
      manifest([
        model(
          id,
          'order_id',
          [column('order_id', false)],
          [test('test.shop.o', 'order_id', false)],
        ),
      ]),
    );
    expect(result.findings[0]?.lost).toEqual([
      'declared-not-null-constraint',
      'direct-not-null-test',
    ]);
  });

  it('reports incomplete top-level inventories', () => {
    const result = compare(
      manifest([model(id, 'order_id', [column('order_id', true)])], false),
      manifest([model(id, 'order_id', [column('order_id', false)])]),
    );
    expect(result.diagnostics).toContainEqual({
      code: 'incomplete-inventory',
      side: 'base',
      evidenceLevel: 'model_inferred',
    });
  });
});
