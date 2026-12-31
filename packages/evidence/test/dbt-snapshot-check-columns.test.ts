import { describe, expect, it } from 'vitest';
import { compareDbtSnapshotCheckColumns } from '../src/dbt-snapshot-check-columns.js';

const source = (file: string, line = 1) => ({ file, line });
const snapshot = (
  unique_id: string,
  check_cols: 'all' | string[],
  options: {
    package_name?: string;
    name?: string;
    strategy?: string;
    file?: string;
  } = {},
) => ({
  unique_id,
  package_name: options.package_name ?? 'pkg',
  name: options.name ?? 'orders_snapshot',
  strategy: options.strategy ?? 'check',
  check_cols,
  source: source(options.file ?? 'snapshots/orders.yml'),
});
const revision = (
  id: string,
  snapshots: ReturnType<typeof snapshot>[],
  columns: Record<string, string[]> = {},
) => ({
  revision: id,
  complete: true,
  snapshots,
  columnInventories: Object.fromEntries(
    Object.entries(columns).map(([unique_id, names]) => [
      unique_id,
      {
        revision: id,
        complete: true,
        columns: names,
        source: source('models/orders.yml', 4),
      },
    ]),
  ),
});
const compare = (before: unknown, after: unknown) =>
  compareDbtSnapshotCheckColumns({ before: before as never, after: after as never });

describe('dbt snapshot check-column comparison', () => {
  it('expands all and reports columns lost when changing to a subset', () => {
    const id = 'snapshot.pkg.orders';
    const result = compare(
      revision('base', [snapshot(id, 'all')], { [id]: ['id', 'status', 'amount'] }),
      revision('head', [snapshot(id, ['id', ' status '])], { [id]: ['id', 'status', 'amount'] }),
    );
    expect(result.droppedColumns.map(({ column, reason }) => ({ column, reason }))).toEqual([
      { column: 'amount', reason: 'check-cols-change' },
    ]);
    expect(result.droppedColumns[0]).toMatchObject({
      before: {
        revision: 'base',
        unique_id: id,
        source: source('snapshots/orders.yml'),
        column_source: source('models/orders.yml', 4),
      },
      after: { revision: 'head', unique_id: id },
      evidenceLevel: 'model_inferred',
    });
  });

  it('ignores explicit list reordering and includes newly added columns under all', () => {
    const id = 'snapshot.pkg.orders';
    const reordered = compare(
      revision('base', [snapshot(id, ['id', 'status'])]),
      revision('head', [snapshot(id, [' STATUS ', 'id'])]),
    );
    expect(reordered.droppedColumns).toEqual([]);
    const added = compare(
      revision('base', [snapshot(id, 'all')], { [id]: ['id'] }),
      revision('head', [snapshot(id, 'all')], { [id]: ['id', 'new_field'] }),
    );
    expect(added.droppedColumns).toEqual([]);
  });

  it('keeps same snapshot names in different packages separate', () => {
    const left = snapshot('snapshot.alpha.orders', ['id', 'status'], { package_name: 'alpha' });
    const right = snapshot('snapshot.beta.orders', ['id', 'status'], { package_name: 'beta' });
    const result = compare(
      revision('base', [left, right]),
      revision('head', [snapshot(left.unique_id, ['id'], { package_name: 'alpha' }), right]),
    );
    expect(result.droppedColumns.map(({ package_name, column }) => [package_name, column])).toEqual(
      [['alpha', 'status']],
    );
  });

  it('separates physical removal and strategy changes', () => {
    const id = 'snapshot.pkg.orders';
    const physical = compare(
      revision('base', [snapshot(id, 'all')], { [id]: ['id', 'status'] }),
      revision('head', [snapshot(id, 'all')], { [id]: ['id'] }),
    );
    expect(physical.droppedColumns[0]?.reason).toBe('physical-column-removal');
    const strategy = compare(
      revision('base', [snapshot(id, ['id', 'status'])]),
      revision('head', [snapshot(id, ['id'], { strategy: 'timestamp' })]),
    );
    expect(strategy.droppedColumns[0]?.reason).toBe('strategy-change');
  });

  it('leaves all expansion unresolved when inventory is absent, incomplete, or revision-mismatched', () => {
    const id = 'snapshot.pkg.orders';
    const before = revision('base', [snapshot(id, 'all')], { [id]: ['id'] });
    for (const inventory of [
      undefined,
      { revision: 'old', complete: true, columns: ['id'], source: source('models/orders.yml') },
      { revision: 'head', complete: false, columns: ['id'], source: source('models/orders.yml') },
    ]) {
      const after = {
        ...revision('head', [snapshot(id, 'all')]),
        columnInventories: inventory ? { [id]: inventory } : {},
      };
      const result = compare(before, after);
      expect(result.droppedColumns).toEqual([]);
      expect(result.diagnostics).toMatchObject([
        {
          side: 'after',
          unique_id: id,
          reason: 'unresolved-column-inventory',
          evidenceLevel: 'model_inferred',
        },
      ]);
    }
  });

  it('rejects malformed, duplicate, sparse, and over-limit records and gates incomplete revisions', () => {
    const id = 'snapshot.pkg.orders';
    const good = revision('base', [snapshot(id, ['id'])]);
    expect(() =>
      compare({ ...good, snapshots: [snapshot(id, ['id']), snapshot(id, ['status'])] }, good),
    ).toThrow();
    expect(() => compare(good, revision('head', [snapshot(id, [''])]))).toThrow();
    const sparse = new Array(1);
    expect(() => compare(good, revision('head', [snapshot(id, sparse as string[])]))).toThrow();
    expect(() =>
      compare(good, {
        ...revision('head', [snapshot(id, 'all')]),
        columnInventories: {
          [id]: {
            revision: 'head',
            complete: true,
            columns: ['id'],
            source: { file: '../bad', line: 0 },
          },
        },
      }),
    ).toThrow();
    const incomplete = { ...revision('head', [snapshot(id, ['id'])]), complete: false };
    expect(compare(good, incomplete).droppedColumns).toEqual([]);
  });
});
