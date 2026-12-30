import { describe, expect, it } from 'vitest';
import { compareDbtTestCoverageLoss } from '../src/dbt-test-coverage-loss.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const test = (unique_id: string, nodes?: string[]) => ({
  unique_id,
  resource_type: 'test',
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
});
const manifest = (nodes: unknown[]) => ({ nodes, sources: [] });
const source = (unique_id: string) => ({ unique_id, resource_type: 'source' });
const compare = (before: unknown, after: unknown, classifiedModelIds: string[]) =>
  compareDbtTestCoverageLoss({
    before: before as never,
    after: after as never,
    classifiedModelIds,
  });

describe('dbt test coverage loss comparison', () => {
  it('reports removed direct coverage when a test disappears or stops referencing a retained model', () => {
    const before = manifest([
      model('model.pkg.a'),
      model('model.pkg.b'),
      test('test.pkg.multi', ['model.pkg.a', 'model.pkg.b']),
      test('test.pkg.gone', ['model.pkg.a']),
    ]);
    const after = manifest([
      model('model.pkg.a'),
      model('model.pkg.b'),
      test('test.pkg.multi', ['model.pkg.b']),
      test('test.pkg.replacement', ['model.pkg.a']),
    ]);
    expect(compare(before, after, ['model.pkg.a', 'model.pkg.b']).models).toEqual([
      {
        model_id: 'model.pkg.a',
        removed_test_ids: ['test.pkg.gone', 'test.pkg.multi'],
        remaining_test_ids: ['test.pkg.replacement'],
        loses_all_tests: false,
        evidenceLevel: 'model_inferred',
      },
      {
        model_id: 'model.pkg.b',
        removed_test_ids: [],
        remaining_test_ids: ['test.pkg.multi'],
        loses_all_tests: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes no replacement, unchanged graphs and removed models', () => {
    const before = manifest([
      model('model.pkg.keep'),
      model('model.pkg.removed'),
      test('test.pkg.keep', ['model.pkg.keep']),
      test('test.pkg.removed-model', ['model.pkg.removed']),
    ]);
    const after = manifest([model('model.pkg.keep'), test('test.pkg.keep', ['model.pkg.keep'])]);
    expect(compare(before, after, ['model.pkg.keep', 'model.pkg.removed']).models).toEqual([
      {
        model_id: 'model.pkg.keep',
        removed_test_ids: [],
        remaining_test_ids: ['test.pkg.keep'],
        loses_all_tests: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
    const loss = compare(before, manifest([model('model.pkg.keep')]), ['model.pkg.keep']);
    expect(loss.models[0]).toMatchObject({
      removed_test_ids: ['test.pkg.keep'],
      remaining_test_ids: [],
      loses_all_tests: true,
    });
  });

  it('uses explicit classified IDs and reports incomplete and unresolved test dependencies', () => {
    const result = compare(
      manifest([
        model('model.pkg.classified'),
        model('model.pkg.neighbor'),
        test('test.pkg.unknown-ref', ['model.pkg.classified', 'model.pkg.absent']),
        test('test.pkg.incomplete'),
      ]),
      manifest([
        model('model.pkg.classified'),
        test('test.pkg.unknown-ref', ['model.pkg.classified', 'model.pkg.absent']),
        test('test.pkg.incomplete'),
      ]),
      ['model.pkg.classified'],
    );
    expect(result.models[0]?.remaining_test_ids).toEqual(['test.pkg.unknown-ref']);
    expect(result.diagnostics).toContainEqual({
      side: 'before',
      code: 'unresolved-node',
      model_id: 'model.pkg.classified',
      node_id: 'model.pkg.absent',
    });
    expect(result.diagnostics).toContainEqual({
      side: 'before',
      code: 'incomplete-input',
      model_id: 'model.pkg.classified',
      node_id: 'test.pkg.incomplete',
    });
  });

  it('resolves declared source dependencies of tests that cover a classified model', () => {
    const before = {
      nodes: [
        model('model.pkg.orders'),
        test('test.pkg.orders_relationships', ['model.pkg.orders', 'source.pkg.raw.orders']),
      ],
      sources: [source('source.pkg.raw.orders')],
    };
    const after = {
      nodes: [
        model('model.pkg.orders'),
        test('test.pkg.orders_relationships', ['model.pkg.orders', 'source.pkg.raw.orders']),
      ],
      sources: [source('source.pkg.raw.orders')],
    };

    const result = compare(before, after, ['model.pkg.orders']);

    expect(result.models[0]?.remaining_test_ids).toEqual(['test.pkg.orders_relationships']);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects duplicate identifiers and malformed inventories', () => {
    expect(() =>
      compare(manifest([model('model.pkg.a'), model('model.pkg.a')]), manifest([]), []),
    ).toThrow('invalid dbt manifest input');
    expect(() =>
      compare(manifest([model('model.pkg.a')]), manifest([]), ['model.pkg.a', 'model.pkg.a']),
    ).toThrow('invalid dbt test coverage input');
  });
});
