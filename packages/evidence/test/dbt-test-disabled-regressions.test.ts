import { describe, expect, it } from 'vitest';
import {
  compareDbtTestDisabledRegressions,
  type DbtTestRegressionManifest,
} from '../src/dbt-test-disabled-regressions.js';

const model = (unique_id: string, enabled = true) => ({
  unique_id,
  resource_type: 'model',
  enabled,
});
const test = (unique_id: string, nodes: string[], column_name?: string, enabled = true) => ({
  unique_id,
  resource_type: 'test',
  enabled,
  depends_on: { nodes },
  ...(column_name ? { column_name } : {}),
});
const manifest = (nodes: unknown[], disabled: unknown[] = [], sources: unknown[] = []) =>
  ({ nodes, disabled, sources }) as DbtTestRegressionManifest;

describe('dbt test disabled regressions', () => {
  it('finds effective enabled-to-disabled transitions by stable ID and retained model and column targets', () => {
    const before = manifest([
      model('model.shop.orders'),
      model('model.shop.customers'),
      test('test.shop.orders_old_display_name', ['model.shop.orders'], 'status'),
      test('test.shop.multi', ['model.shop.orders', 'model.shop.customers']),
      test('test.shop.backup', ['model.shop.orders'], 'status'),
    ]);
    const after = manifest(
      [
        model('model.shop.orders'),
        model('model.shop.customers'),
        test('test.shop.orders_renamed', ['model.shop.orders'], 'status'),
        test('test.shop.multi', ['model.shop.orders', 'model.shop.customers']),
      ],
      [
        {
          ...test('test.shop.orders_old_display_name', ['model.shop.orders'], 'status', false),
          enabled: false,
        },
        { ...test('test.shop.backup', ['model.shop.orders'], 'status', false), enabled: false },
      ],
    );
    expect(compareDbtTestDisabledRegressions({ before, after }).targets).toEqual([
      {
        model_id: 'model.shop.orders',
        column_name: 'status',
        disabled_test_ids: ['test.shop.backup', 'test.shop.orders_old_display_name'],
        enabled_test_ids: ['test.shop.orders_renamed'],
        still_covered: true,
        model_enabled: true,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles a disabled model and does not treat a section move as a state change', () => {
    const before = manifest([
      model('model.shop.offline', false),
      test('test.shop.moved', ['model.shop.offline']),
    ]);
    const after = manifest(
      [model('model.shop.offline', false)],
      [{ ...test('test.shop.moved', ['model.shop.offline'], undefined, false), enabled: false }],
    );
    expect(compareDbtTestDisabledRegressions({ before, after }).targets).toEqual([
      {
        model_id: 'model.shop.offline',
        disabled_test_ids: ['test.shop.moved'],
        enabled_test_ids: [],
        still_covered: false,
        model_enabled: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
    const moved = compareDbtTestDisabledRegressions({
      before: manifest([
        model('model.shop.a'),
        test('test.shop.same', ['model.shop.a'], undefined, false),
      ]),
      after: manifest(
        [model('model.shop.a')],
        [{ ...test('test.shop.same', ['model.shop.a'], undefined, false), enabled: false }],
      ),
    });
    expect(moved.targets).toEqual([]);
    expect(moved.diagnostics).toEqual([]);
  });

  it('reports incomplete state and dependencies without inferring a disablement, and preserves source references', () => {
    const result = compareDbtTestDisabledRegressions({
      before: manifest(
        [
          model('model.shop.a'),
          {
            unique_id: 'test.shop.unknown',
            resource_type: 'test',
            depends_on: { nodes: ['model.shop.a', 'source.shop.raw'] },
          },
        ],
        [],
        [{ unique_id: 'source.shop.raw' }],
      ),
      after: manifest(
        [model('model.shop.a'), { unique_id: 'test.shop.unknown', resource_type: 'test' }],
        [],
        [{ unique_id: 'source.shop.raw' }],
      ),
    });
    expect(result.targets).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      side: 'before',
      code: 'incomplete-enabled-state',
      test_id: 'test.shop.unknown',
    });
    expect(result.diagnostics).toContainEqual({
      side: 'after',
      code: 'incomplete-enabled-state',
      test_id: 'test.shop.unknown',
    });
    expect(result.diagnostics).toContainEqual({
      side: 'after',
      code: 'incomplete-dependencies',
      test_id: 'test.shop.unknown',
    });
    expect(result.diagnostics.some((diagnostic) => diagnostic.model_id === 'source.shop.raw')).toBe(
      false,
    );
  });

  it('rejects duplicate IDs across active and disabled sections', () => {
    expect(() =>
      compareDbtTestDisabledRegressions({
        before: manifest([model('model.shop.a')]),
        after: manifest(
          [model('model.shop.a'), test('test.shop.dup', ['model.shop.a'])],
          [{ ...test('test.shop.dup', ['model.shop.a'], undefined, false), enabled: false }],
        ),
      }),
    ).toThrow('invalid dbt test-disabled input');
  });
});
