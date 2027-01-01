import { describe, expect, it } from 'vitest';
import { compareDbtEnabledTestReplacement } from '../src/dbt-enabled-test-replacement.js';
import type { DbtTestRegressionManifest } from '../src/dbt-test-disabled-regressions.js';

const model = (unique_id: string) => ({ unique_id, resource_type: 'model', enabled: true });
const test = (
  unique_id: string,
  nodes: string[] | undefined,
  column_name?: string,
  enabled?: boolean,
) => ({
  unique_id,
  resource_type: 'test',
  ...(enabled === undefined ? {} : { enabled }),
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
  ...(column_name === undefined ? {} : { column_name }),
});
const manifest = (nodes: unknown[], disabled: unknown[] = []) =>
  ({ nodes, disabled, sources: [] }) as DbtTestRegressionManifest;
const coordinate = { model_id: 'model.shop.orders', column_name: 'status' };
const compare = (before: DbtTestRegressionManifest, after: DbtTestRegressionManifest) =>
  compareDbtEnabledTestReplacement({ before, after, classifiedColumns: [coordinate] });

describe('dbt enabled test replacement', () => {
  it('recognizes renamed enabled direct tests on the exact classified column, retaining package identity', () => {
    const result = compare(
      manifest([
        model('model.shop.orders'),
        test('test.shop.old_name', ['model.shop.orders'], 'status', true),
      ]),
      manifest([
        model('model.shop.orders'),
        test('test.shop.new_name', ['model.shop.orders'], 'status', true),
      ]),
    );
    expect(result.replacements[0]).toMatchObject({
      removed_test_ids: ['test.shop.old_name'],
      enabled_replacement_ids: ['test.shop.new_name'],
      status: 'enabled-replacement',
      evidenceLevel: 'model_inferred',
    });
    expect(result.replacements[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('keeps disabled only, sibling-column and model-wide tests from establishing column coverage', () => {
    const result = compare(
      manifest([
        model('model.shop.orders'),
        test('test.shop.old', ['model.shop.orders'], 'status', true),
      ]),
      manifest(
        [
          model('model.shop.orders'),
          test('test.shop.sibling', ['model.shop.orders'], 'region', true),
          test('test.shop.model_wide', ['model.shop.orders'], undefined, true),
        ],
        [test('test.shop.disabled', ['model.shop.orders'], 'status', false)],
      ),
    );
    expect(result.replacements[0]).toMatchObject({
      enabled_replacement_ids: [],
      disabled_replacement_ids: ['test.shop.disabled'],
      status: 'disabled-replacements-only',
    });
  });

  it('handles simultaneous removal and disablement and marks unknown enabled state unresolved', () => {
    const result = compare(
      manifest([
        model('model.shop.orders'),
        test('test.shop.removed', ['model.shop.orders'], 'status', true),
        test('test.shop.disabled', ['model.shop.orders'], 'status', true),
      ]),
      manifest(
        [model('model.shop.orders'), test('test.shop.unknown', ['model.shop.orders'], 'status')],
        [test('test.shop.disabled', ['model.shop.orders'], 'status', false)],
      ),
    );
    expect(result.replacements[0]).toMatchObject({
      removed_test_ids: ['test.shop.disabled', 'test.shop.removed'],
      unresolved_replacement_ids: ['test.shop.unknown'],
      status: 'unresolved-replacement',
    });
  });

  it('preserves unresolved dependency evidence for a directly associated replacement', () => {
    const result = compare(
      manifest([
        model('model.shop.orders'),
        test('test.shop.old', ['model.shop.orders'], 'status', true),
      ]),
      manifest([
        model('model.shop.orders'),
        test(
          'test.shop.partial',
          ['model.shop.orders', 'model.shop.missing_dependency'],
          'status',
          true,
        ),
      ]),
    );
    expect(result.replacements[0]).toMatchObject({
      unresolved_replacement_ids: ['test.shop.partial'],
      status: 'unresolved-replacement',
    });
  });

  it('is stable across inventory order and rejects duplicate classified coordinates', () => {
    const old = manifest([
      test('test.shop.old', ['model.shop.orders'], 'status', true),
      model('model.shop.orders'),
    ]);
    const next = manifest([
      test('test.shop.new', ['model.shop.orders'], 'status', true),
      model('model.shop.orders'),
    ]);
    expect(compare(old, next)).toEqual(compare(old, next));
    expect(() =>
      compareDbtEnabledTestReplacement({
        before: old,
        after: next,
        classifiedColumns: [coordinate, coordinate],
      }),
    ).toThrow('invalid dbt enabled-test replacement input');
  });
});
