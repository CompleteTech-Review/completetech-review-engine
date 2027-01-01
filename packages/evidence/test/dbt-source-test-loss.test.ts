import { describe, expect, it } from 'vitest';
import { compareDbtSourceTestLoss } from '../src/dbt-source-test-loss.js';

const source = (unique_id: string) => ({ unique_id });
const model = (unique_id: string, nodes: string[]) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const test = (
  unique_id: string,
  sourceId: string,
  column: string,
  opts: {
    enabled?: boolean;
    name?: string;
    package?: string;
    kwargs?: Record<string, unknown>;
  } = {},
) => ({
  unique_id,
  resource_type: 'test',
  depends_on: { nodes: [sourceId] },
  config: { enabled: opts.enabled ?? true },
  test_metadata: {
    name: opts.name ?? 'not_null',
    package_name: opts.package ?? 'dbt',
    kwargs: { column_name: column, ...(opts.kwargs ?? {}) },
  },
});
const manifest = (nodes: object[], sources: string[], testsComplete = true) => ({
  nodes: nodes as never,
  sources: sources.map(source),
  testsComplete,
});

describe('dbt source-column test loss', () => {
  it('finds deleted and disabled source-column tests while preserving equivalent regenerated IDs', () => {
    const src = 'source.raw.orders';
    const modelId = 'model.analytics.orders';
    const before = manifest(
      [
        model(modelId, ['source.raw.orders', 'model.analytics.left', 'model.analytics.right']),
        { unique_id: 'model.analytics.left', resource_type: 'model', depends_on: { nodes: [src] } },
        {
          unique_id: 'model.analytics.right',
          resource_type: 'model',
          depends_on: { nodes: [src] },
        },
        test('test.dbt.not_null_old', src, 'email'),
        test('test.dbt.unique_old', src, 'id'),
        test('test.dbt.accepted_old', src, 'status', {
          name: 'accepted_values',
          kwargs: { values: ['a', 'b'] },
        }),
      ],
      [src],
    );
    const after = manifest(
      [
        model(modelId, ['model.analytics.left', 'model.analytics.right']),
        { unique_id: 'model.analytics.left', resource_type: 'model', depends_on: { nodes: [src] } },
        {
          unique_id: 'model.analytics.right',
          resource_type: 'model',
          depends_on: { nodes: [src] },
        },
        test('test.dbt.unique_old', src, 'id', { enabled: false }),
        test('test.dbt.accepted_new', src, 'status', {
          name: 'accepted_values',
          kwargs: { values: ['b', 'a'] },
        }),
      ],
      [src],
    );

    const result = compareDbtSourceTestLoss({ before, after, changedModelIds: [modelId] });
    expect(result.models[0]).toMatchObject({ model_id: modelId, evidenceLevel: 'model_inferred' });
    expect(
      result.models[0]?.losses.map(({ column_name, reason }) => [column_name, reason]),
    ).toEqual([
      ['email', 'deleted'],
      ['id', 'disabled'],
    ]);
    expect(result.models[0]?.coveredByEquivalentTestIds).toContain('test.dbt.accepted_new');
    expect(result.models[0]?.paths).toHaveLength(1);
    expect(result.models[0]?.paths[0]?.node_ids).toContain(src);
  });

  it('keeps same column names in distinct packages and does not treat a model test as source coverage', () => {
    const a = 'source.pkg_a.raw.users';
    const b = 'source.pkg_b.raw.users';
    const modelId = 'model.analytics.users';
    const before = manifest(
      [
        model(modelId, [a, b]),
        test('test.dbt.a', a, 'id'),
        test('test.dbt.b', b, 'id'),
        { ...test('test.dbt.model', modelId, 'id'), depends_on: { nodes: [modelId] } },
      ],
      [a, b],
    );
    const after = manifest([model(modelId, [a, b]), test('test.dbt.b', b, 'id')], [a, b]);
    const result = compareDbtSourceTestLoss({ before, after, changedModelIds: [modelId] });
    expect(result.models[0]?.losses.map((loss) => [loss.source_id, loss.column_name])).toEqual([
      [a, 'id'],
    ]);
  });

  it('marks incomplete inventories uncertain and bounds or rejects malformed input', () => {
    const src = 'source.raw.orders';
    const modelId = 'model.analytics.orders';
    const result = compareDbtSourceTestLoss({
      before: manifest([model(modelId, [src]), test('test.dbt.t', src, 'id')], [src], false),
      after: manifest([model(modelId, [src])], [src]),
      changedModelIds: [modelId],
    });
    expect(result.models[0]?.losses).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'incomplete-input' }),
    );
    expect(() =>
      compareDbtSourceTestLoss({
        before: manifest([], []),
        after: manifest([], []),
        changedModelIds: ['model.missing'],
      }),
    ).toThrow('invalid dbt source test loss input');
    expect(() =>
      compareDbtSourceTestLoss({
        before: manifest(
          Array.from({ length: 5001 }, (_, i) => model(`model.p.m${i}`, [])),
          [],
        ),
        after: manifest([], []),
        changedModelIds: [],
      }),
    ).toThrow('invalid dbt manifest input');
  });
});
