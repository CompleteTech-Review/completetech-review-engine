import { describe, expect, it } from 'vitest';
import { compareDbtTestFilterDrift } from '../src/dbt-test-filter-drift.js';

const model = (unique_id: string) => ({ unique_id, resource_type: 'model' });
const test = (
  unique_id: string,
  model_id: string,
  column_name: string,
  where?: string,
  extras: Record<string, unknown> = {},
) => ({
  unique_id,
  resource_type: 'test',
  depends_on: { nodes: [model_id] },
  model_id,
  column_name,
  enabled: true,
  config: where === undefined ? {} : { where },
  ...extras,
});
const inventory = (nodes: unknown[], complete = true) => ({ complete, nodes });
const compare = (before: unknown, after: unknown) =>
  compareDbtTestFilterDrift({ before: before as never, after: after as never });

describe('dbt test filter drift', () => {
  it('recognizes identical filters and explicit missing where as unfiltered', () => {
    const same = compare(
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', 'active = true'),
      ]),
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', 'active = true'),
      ]),
    );
    expect(same.comparisons).toMatchObject([
      {
        test_id: 'test.pkg.unique',
        model_id: 'model.pkg.orders',
        column_name: 'id',
        status: 'unchanged-filter',
      },
    ]);

    const noFilter = compare(
      inventory([model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')]),
      inventory([model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')]),
    );
    expect(noFilter.comparisons[0]?.status).toBe('unchanged-unfiltered');
  });

  it('detects an introduced filter as potential coverage loss and removal as coverage expansion', () => {
    const added = compare(
      inventory([model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')]),
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', 'is_current'),
      ]),
    );
    expect(added.comparisons[0]?.status).toBe('filter-introduced');
    expect(JSON.stringify(added)).not.toContain('is_current');

    const removed = compare(
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', 'is_current'),
      ]),
      inventory([model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')]),
    );
    expect(removed.comparisons[0]?.status).toBe('filter-removed');
  });

  it('keeps opaque filter changes distinct from proven filter introduction', () => {
    const result = compare(
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', 'active'),
      ]),
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', 'recent'),
      ]),
    );
    expect(result.comparisons[0]?.status).toBe('filter-changed-opaque');
  });

  it('keeps missing config and dependency metadata unknown', () => {
    const missingConfig = compare(
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', undefined, { config: undefined }),
      ]),
      inventory([model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')]),
    );
    expect(missingConfig.comparisons[0]?.status).toBe('unknown-missing-configuration');

    const incompleteDependencies = compare(
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', undefined, { depends_on: undefined }),
      ]),
      inventory([model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')]),
    );
    expect(incompleteDependencies.comparisons[0]?.status).toBe('unknown-incomplete-dependencies');
  });

  it('retains separate duplicate checks and reports retargeted identities as incomparable', () => {
    const before = inventory([
      model('model.pkg.orders'),
      model('model.pkg.users'),
      test('test.pkg.unique_orders', 'model.pkg.orders', 'id'),
      test('test.pkg.unique_users', 'model.pkg.users', 'id'),
      test('test.pkg.relationship', 'model.pkg.orders', 'user_id'),
    ]);
    const after = inventory([
      model('model.pkg.orders'),
      model('model.pkg.users'),
      test('test.pkg.unique_orders', 'model.pkg.orders', 'id', 'is_current'),
      test('test.pkg.unique_users', 'model.pkg.users', 'id', 'is_current'),
      test('test.pkg.relationship', 'model.pkg.orders', 'account_id', 'is_current'),
    ]);
    const result = compare(before, after);
    expect(result.comparisons.map((row) => row.test_id)).toEqual([
      'test.pkg.relationship',
      'test.pkg.unique_orders',
      'test.pkg.unique_users',
    ]);
    expect(result.comparisons.find((row) => row.test_id === 'test.pkg.relationship')?.status).toBe(
      'retargeted',
    );
  });

  it('ignores disabled tests and downgrades absence claims for incomplete inventories', () => {
    const disabled = compare(
      inventory([model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')]),
      inventory([
        model('model.pkg.orders'),
        test('test.pkg.unique', 'model.pkg.orders', 'id', 'active', { enabled: false }),
      ]),
    );
    expect(disabled.comparisons).toEqual([]);

    const incomplete = compare(
      inventory(
        [model('model.pkg.orders'), test('test.pkg.unique', 'model.pkg.orders', 'id')],
        false,
      ),
      inventory([model('model.pkg.orders')], true),
    );
    expect(incomplete.comparisons[0]?.status).toBe('unknown-incomplete-inventory');
  });

  it('rejects duplicate stable identities and malformed nodes', () => {
    expect(() =>
      compare(
        inventory([
          model('model.pkg.orders'),
          test('test.pkg.same', 'model.pkg.orders', 'id'),
          test('test.pkg.same', 'model.pkg.orders', 'id'),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid dbt test filter drift input');
  });
});
