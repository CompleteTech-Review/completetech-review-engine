import { describe, expect, it } from 'vitest';
import { compareDbtTestDependencyRemoval } from '../src/dbt-test-dependency-removal.js';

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
const source = (unique_id: string) => ({ unique_id });
const manifest = (nodes: unknown[], sources: unknown[] = []) => ({ nodes, sources });
const compare = (before: unknown, after: unknown) =>
  compareDbtTestDependencyRemoval({ before: before as never, after: after as never });

describe('dbt test dependency removal', () => {
  it('reports removed direct edges for retained multi-model tests when other tests remain', () => {
    const result = compare(
      manifest(
        [
          model('model.pkg.a'),
          model('model.pkg.b'),
          test('test.pkg.multi', ['model.pkg.a', 'model.pkg.b', 'source.pkg.raw']),
          test('test.pkg.a_backup', ['model.pkg.a']),
          test('test.pkg.b_backup', ['model.pkg.b']),
        ],
        [source('source.pkg.raw')],
      ),
      manifest(
        [
          model('model.pkg.a'),
          model('model.pkg.b'),
          test('test.pkg.multi', ['model.pkg.b', 'source.pkg.raw']),
          test('test.pkg.a_backup', ['model.pkg.a']),
          test('test.pkg.b_backup', ['model.pkg.b']),
        ],
        [source('source.pkg.raw')],
      ),
    );
    expect(result.removals).toEqual([
      {
        test_id: 'test.pkg.multi',
        model_id: 'model.pkg.a',
        remaining_dependency_ids: ['model.pkg.b', 'source.pkg.raw'],
        remaining_test_ids: ['test.pkg.a_backup'],
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores removed tests and models, unchanged indirect ancestry and dependency reordering', () => {
    const before = manifest(
      [
        model('model.pkg.kept', ['model.pkg.parent']),
        model('model.pkg.parent', ['source.pkg.raw']),
        model('model.pkg.gone'),
        test('test.pkg.removed', ['model.pkg.kept']),
        test('test.pkg.reordered', ['model.pkg.kept', 'source.pkg.raw']),
        test('test.pkg.gone_model', ['model.pkg.gone']),
      ],
      [source('source.pkg.raw')],
    );
    const after = manifest(
      [
        model('model.pkg.kept', ['model.pkg.parent']),
        model('model.pkg.parent', ['source.pkg.raw']),
        test('test.pkg.reordered', ['source.pkg.raw', 'model.pkg.kept']),
      ],
      [source('source.pkg.raw')],
    );
    expect(compare(before, after).removals).toEqual([]);
  });

  it('requires other after-side direct tests to remain on the affected model', () => {
    expect(
      compare(
        manifest([model('model.pkg.a'), test('test.pkg.only', ['model.pkg.a'])]),
        manifest([model('model.pkg.a'), test('test.pkg.only', [])]),
      ).removals,
    ).toEqual([]);
  });

  it('distinguishes absent after metadata from an explicit empty dependency list', () => {
    const before = manifest([
      model('model.pkg.a'),
      test('test.pkg.changed', ['model.pkg.a']),
      test('test.pkg.coverage', ['model.pkg.a']),
    ]);
    const absent = compare(
      before,
      manifest([
        model('model.pkg.a'),
        test('test.pkg.changed'),
        test('test.pkg.coverage', ['model.pkg.a']),
      ]),
    );
    expect(absent.removals).toEqual([]);
    expect(absent.diagnostics).toContainEqual({
      side: 'after',
      code: 'incomplete-input',
      test_id: 'test.pkg.changed',
      model_id: 'model.pkg.a',
    });
    expect(
      compare(
        before,
        manifest([
          model('model.pkg.a'),
          test('test.pkg.changed', []),
          test('test.pkg.coverage', ['model.pkg.a']),
        ]),
      ).removals,
    ).toHaveLength(1);
  });

  it('diagnoses unknown after coverage when no known test still covers the model', () => {
    const result = compare(
      manifest([
        model('model.pkg.a'),
        model('model.pkg.b'),
        test('test.pkg.multi', ['model.pkg.a', 'model.pkg.b']),
        test('test.pkg.backup', ['model.pkg.a']),
      ]),
      manifest([
        model('model.pkg.a'),
        model('model.pkg.b'),
        test('test.pkg.multi', ['model.pkg.b']),
        test('test.pkg.backup'),
      ]),
    );

    expect(result.removals).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        side: 'after',
        code: 'incomplete-input',
        test_id: 'test.pkg.backup',
        model_id: 'model.pkg.a',
      },
    ]);
  });

  it('diagnoses absent before metadata when the complete after side has no model edge', () => {
    const result = compare(
      manifest([
        model('model.pkg.a'),
        test('test.pkg.changed'),
        test('test.pkg.coverage', ['model.pkg.a']),
      ]),
      manifest([
        model('model.pkg.a'),
        test('test.pkg.changed', []),
        test('test.pkg.coverage', ['model.pkg.a']),
      ]),
    );

    expect(result.removals).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        side: 'before',
        code: 'incomplete-input',
        test_id: 'test.pkg.changed',
        model_id: 'model.pkg.a',
      },
    ]);
  });

  it('uses unique IDs, accepts unrelated sources and rejects duplicate inventories', () => {
    const before = manifest(
      [
        model('model.one.orders'),
        model('model.two.orders'),
        test('test.pkg.t', ['model.one.orders', 'source.other.raw']),
        test('test.pkg.backup', ['model.one.orders']),
      ],
      [source('source.other.raw')],
    );
    const after = manifest(
      [
        model('model.one.orders'),
        model('model.two.orders'),
        test('test.pkg.t', ['source.other.raw']),
        test('test.pkg.backup', ['model.one.orders']),
      ],
      [source('source.other.raw')],
    );
    expect(compare(before, after).removals[0]?.model_id).toBe('model.one.orders');
    expect(() =>
      compare(manifest([model('model.pkg.a'), model('model.pkg.a')]), manifest([])),
    ).toThrow('invalid dbt manifest input');
    expect(() => compare(null, manifest([]))).toThrow('invalid dbt manifest input');
  });
});
