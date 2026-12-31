import { describe, expect, it } from 'vitest';
import { compareDbtVersionDefaultDrift } from '../src/dbt-version-default-drift.js';

const model = (
  package_name: string,
  name: string,
  version: number,
  extra: Record<string, unknown> = {},
) => ({
  unique_id: `model.${package_name}.${name}.v${version}`,
  resource_type: 'model',
  package_name,
  name,
  version,
  ...extra,
});
const consumer = (name: string, refs: unknown[], edges: string[]) => ({
  unique_id: `model.app.${name}`,
  resource_type: 'model',
  package_name: 'app',
  name,
  refs,
  depends_on: { nodes: edges },
});
const ref = (package_name: string, name: string, target: string, version?: number) => ({
  package_name,
  name,
  resolved_unique_id: target,
  ...(version === undefined ? {} : { version }),
});
const manifest = (nodes: unknown[]) => ({ nodes });
const compare = (base: unknown, head: unknown) =>
  compareDbtVersionDefaultDrift({ base: base as never, head: head as never });

describe('dbt version default drift', () => {
  it('reports only unpinned references redirected by latest_version, keeping packages distinct', () => {
    const base = manifest([
      model('pkg_a', 'orders', 1),
      model('pkg_a', 'orders', 2, { latest_version: 1 }),
      model('pkg_b', 'orders', 1, { latest_version: 1 }),
      consumer(
        'free',
        [ref('pkg_a', 'orders', 'model.pkg_a.orders.v1')],
        ['model.pkg_a.orders.v1'],
      ),
      consumer(
        'pinned',
        [ref('pkg_a', 'orders', 'model.pkg_a.orders.v1', 1)],
        ['model.pkg_a.orders.v1'],
      ),
      consumer(
        'other',
        [ref('pkg_b', 'orders', 'model.pkg_b.orders.v1')],
        ['model.pkg_b.orders.v1'],
      ),
    ]);
    const head = manifest([
      model('pkg_a', 'orders', 1),
      model('pkg_a', 'orders', 2, { latest_version: 2 }),
      model('pkg_b', 'orders', 1, { latest_version: 1 }),
      consumer(
        'free',
        [ref('pkg_a', 'orders', 'model.pkg_a.orders.v2')],
        ['model.pkg_a.orders.v2'],
      ),
      consumer(
        'pinned',
        [ref('pkg_a', 'orders', 'model.pkg_a.orders.v1', 1)],
        ['model.pkg_a.orders.v1'],
      ),
      consumer(
        'other',
        [ref('pkg_b', 'orders', 'model.pkg_b.orders.v1')],
        ['model.pkg_b.orders.v1'],
      ),
    ]);
    const result = compare(base, head);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([
      {
        code: 'unpinned-reference-redirected',
        package_name: 'pkg_a',
        model_name: 'orders',
        consumer_id: 'model.app.free',
        old_unique_id: 'model.pkg_a.orders.v1',
        new_unique_id: 'model.pkg_a.orders.v2',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps missing latest targets and incomplete or mismatched lineage unknown', () => {
    const base = manifest([
      model('pkg', 'x', 1, { latest_version: 1 }),
      consumer('c', [ref('pkg', 'x', 'model.pkg.x.v1')], ['model.pkg.x.v1']),
    ]);
    const head = manifest([
      model('pkg', 'x', 1),
      model('pkg', 'x', 2, { latest_version: 2 }),
      consumer('c', [ref('pkg', 'x', 'model.pkg.x.v9')], ['model.pkg.x.v9']),
    ]);
    const result = compare(base, head);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toContain('unverified-resolved-target');
  });

  it('does not attribute coordinated consumer pinning or a version addition without default change', () => {
    const base = manifest([
      model('pkg', 'x', 1, { latest_version: 1 }),
      consumer('c', [ref('pkg', 'x', 'model.pkg.x.v1')], ['model.pkg.x.v1']),
    ]);
    const head = manifest([
      model('pkg', 'x', 1),
      model('pkg', 'x', 2, { latest_version: 1 }),
      consumer('c', [ref('pkg', 'x', 'model.pkg.x.v2', 2)], ['model.pkg.x.v2']),
    ]);
    expect(compare(base, head).findings).toEqual([]);
  });
});
