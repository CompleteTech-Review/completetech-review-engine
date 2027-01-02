import { describe, expect, it } from 'vitest';
import { reviewDbtSnapshotStrategyColumnFit } from '../src/dbt-snapshot-strategy-column-fit.js';

const snapshot = (unique_id: string, extra: Record<string, unknown> = {}) => ({
  unique_id,
  enabled: true,
  strategy: 'timestamp',
  updated_at: 'changed_at',
  dependsOnNodes: ['source.shop.orders'],
  directProjection: true,
  source: { file: 'snapshots/orders.sql', line: 4 },
  ...extra,
});
const upstream = (unique_id: string, columns: string[], extra: Record<string, unknown> = {}) => ({
  unique_id,
  resource_type: 'source',
  source: { file: 'models/sources.yml', line: 8 },
  columnsComplete: true,
  columns,
  ...extra,
});
const capture = (snapshots: object[], upstreams: object[], complete = true) => ({
  complete,
  snapshots,
  upstreams,
});
const compare = (before: object, after: object) =>
  reviewDbtSnapshotStrategyColumnFit({ before: before as never, after: after as never });

describe('dbt snapshot strategy column fit', () => {
  it('reports a lost timestamp binding after a coordinated source column rename', () => {
    const id = 'snapshot.shop.orders';
    const result = compare(
      capture([snapshot(id)], [upstream('source.shop.orders', ['id', 'changed_at'])]),
      capture([snapshot(id)], [upstream('source.shop.orders', ['id', 'modified_at'])]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'updated-at-column-missing',
        snapshot_id: id,
        source_id: 'source.shop.orders',
        updated_at: 'changed_at',
        snapshot_source: { file: 'snapshots/orders.sql', line: 4 },
        upstream_source: { file: 'models/sources.yml', line: 8 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('uses upstream IDs when two sources contain the same column name', () => {
    const a = 'snapshot.shop.a';
    const b = 'snapshot.shop.b';
    const result = compare(
      capture(
        [
          snapshot(a, { dependsOnNodes: ['source.shop.a'] }),
          snapshot(b, { dependsOnNodes: ['source.shop.b'] }),
        ],
        [upstream('source.shop.a', ['changed_at']), upstream('source.shop.b', ['changed_at'])],
      ),
      capture(
        [
          snapshot(a, { dependsOnNodes: ['source.shop.a'] }),
          snapshot(b, { dependsOnNodes: ['source.shop.b'] }),
        ],
        [upstream('source.shop.a', ['renamed_at']), upstream('source.shop.b', ['changed_at'])],
      ),
    );
    expect(result.diagnostics.map((d) => [d.snapshot_id, d.source_id])).toEqual([
      [a, 'source.shop.a'],
    ]);
  });

  it('ignores expression timestamps, check strategy and disabled snapshots', () => {
    const id = 'snapshot.shop.orders';
    const result = compare(
      capture(
        [snapshot(id, { updated_at: 'coalesce(changed_at, created_at)' })],
        [upstream('source.shop.orders', ['changed_at'])],
      ),
      capture(
        [snapshot(id, { updated_at: 'coalesce(changed_at, created_at)' })],
        [upstream('source.shop.orders', [])],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    const variants = compare(
      capture(
        [
          snapshot(id, { strategy: 'check' }),
          snapshot('snapshot.shop.disabled', { enabled: false }),
        ],
        [upstream('source.shop.orders', ['changed_at'])],
      ),
      capture(
        [
          snapshot(id, { strategy: 'check' }),
          snapshot('snapshot.shop.disabled', { enabled: false }),
        ],
        [upstream('source.shop.orders', [])],
      ),
    );
    expect(variants.diagnostics).toEqual([]);
  });

  it('keeps ambiguous lineage and incomplete inventories as model inferred diagnostics', () => {
    const id = 'snapshot.shop.orders';
    const ambiguous = compare(
      capture(
        [snapshot(id, { dependsOnNodes: ['source.shop.a', 'source.shop.b'] })],
        [upstream('source.shop.a', ['changed_at']), upstream('source.shop.b', ['changed_at'])],
      ),
      capture(
        [snapshot(id, { dependsOnNodes: ['source.shop.a', 'source.shop.b'] })],
        [upstream('source.shop.a', []), upstream('source.shop.b', [])],
      ),
    );
    expect(ambiguous.diagnostics[0]).toMatchObject({
      code: 'ambiguous-lineage',
      snapshot_id: id,
      source_id: null,
      evidenceLevel: 'model_inferred',
    });
    const incomplete = compare(
      capture([snapshot(id)], [upstream('source.shop.orders', ['changed_at'])]),
      capture(
        [snapshot(id)],
        [upstream('source.shop.orders', ['modified_at'], { columnsComplete: false })],
      ),
    );
    expect(incomplete.diagnostics[0]).toMatchObject({
      code: 'incomplete-inventory',
      snapshot_id: id,
      source_id: 'source.shop.orders',
    });
  });
});
