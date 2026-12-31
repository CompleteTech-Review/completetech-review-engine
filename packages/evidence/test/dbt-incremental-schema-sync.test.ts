import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalSchemaSync } from '../src/dbt-incremental-schema-sync.js';

const model = (
  uniqueId: string,
  outputColumns: string[],
  onSchemaChange:
    'ignore' | 'fail' | 'append_new_columns' | 'sync_all_columns' = 'append_new_columns',
  opts: { materialized?: 'incremental' | 'table'; fullRefreshOnly?: boolean } = {},
) => ({
  uniqueId,
  materialized: opts.materialized ?? 'incremental',
  fullRefreshOnly: opts.fullRefreshOnly ?? false,
  onSchemaChange,
  outputColumns,
});
const manifest = (...models: ReturnType<typeof model>[]) => ({ models });
const destinations = (models: { uniqueId: string; columns: string[] }[], complete = true) => ({
  complete,
  models,
});
const compare = (before: object, after: object, target: object) =>
  compareDbtIncrementalSchemaSync({
    before: before as never,
    after: after as never,
    destinations: target as never,
  });

describe('dbt incremental schema sync projection', () => {
  it('reports a removed destination column when append mode switches to sync mode', () => {
    const result = compare(
      manifest(model('model.pkg.orders', ['id', 'email'])),
      manifest(model('model.pkg.orders', ['id'], 'sync_all_columns')),
      destinations([{ uniqueId: 'model.pkg.orders', columns: ['id', 'email'] }]),
    );
    expect(result.findings).toEqual([
      {
        modelId: 'model.pkg.orders',
        columnName: 'email',
        beforeOnSchemaChange: 'append_new_columns',
        afterOnSchemaChange: 'sync_all_columns',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.uncomparable).toEqual([]);
  });

  it('detects a projected column lost while the model was already in sync mode', () => {
    const result = compare(
      manifest(model('model.pkg.orders', ['id', 'email'], 'sync_all_columns')),
      manifest(model('model.pkg.orders', ['id'], 'sync_all_columns')),
      destinations([{ uniqueId: 'model.pkg.orders', columns: ['id', 'email'] }]),
    );
    expect(result.findings.map((item) => item.columnName)).toEqual(['email']);
  });

  it('keeps preserved columns and unrelated or full-refresh-only models out of the findings', () => {
    const result = compare(
      manifest(
        model('model.pkg.changed', ['id', 'email']),
        model('model.pkg.unrelated', ['id']),
        model('model.pkg.refresh', ['id', 'lost'], 'append_new_columns', { fullRefreshOnly: true }),
      ),
      manifest(
        model('model.pkg.changed', ['email', 'id'], 'sync_all_columns'),
        model('model.pkg.unrelated', ['id'], 'sync_all_columns'),
        model('model.pkg.refresh', ['id'], 'sync_all_columns', { fullRefreshOnly: true }),
      ),
      destinations([
        { uniqueId: 'model.pkg.changed', columns: ['id', 'email'] },
        { uniqueId: 'model.pkg.unrelated', columns: ['id', 'lost'] },
        { uniqueId: 'model.pkg.refresh', columns: ['id', 'lost'] },
      ]),
    );
    expect(result.findings).toEqual([]);
  });

  it('uses normalized model identity and compares column order without change', () => {
    const result = compare(
      manifest(model('MODEL.PKG.M', ['z', 'a'])),
      manifest(model('model.pkg.m', ['a', 'z'], 'sync_all_columns')),
      destinations([{ uniqueId: 'Model.Pkg.M', columns: ['a', 'z'] }]),
    );
    expect(result.findings).toEqual([]);
    expect(result.uncomparable).toEqual([]);
  });

  it('returns findings in deterministic model and column order', () => {
    const result = compare(
      manifest(model('model.pkg.z', ['zeta', 'alpha']), model('model.pkg.a', ['zeta', 'alpha'])),
      manifest(
        model('model.pkg.z', [], 'sync_all_columns'),
        model('model.pkg.a', [], 'sync_all_columns'),
      ),
      destinations([
        { uniqueId: 'model.pkg.z', columns: ['zeta', 'alpha'] },
        { uniqueId: 'model.pkg.a', columns: ['zeta', 'alpha'] },
      ]),
    );
    expect(result.findings.map(({ modelId, columnName }) => [modelId, columnName])).toEqual([
      ['model.pkg.a', 'alpha'],
      ['model.pkg.a', 'zeta'],
      ['model.pkg.z', 'alpha'],
      ['model.pkg.z', 'zeta'],
    ]);
  });

  it('marks case-folded model identity collisions and ambiguous column names uncomparable', () => {
    const duplicateModel = compare(
      manifest(model('model.pkg.m', ['id', 'lost'])),
      manifest(
        model('model.pkg.m', ['id'], 'sync_all_columns'),
        model('MODEL.PKG.M', ['id'], 'sync_all_columns'),
      ),
      destinations([{ uniqueId: 'model.pkg.m', columns: ['lost'] }]),
    );
    expect(duplicateModel.uncomparable).toEqual([
      { modelId: 'model.pkg.m', reason: 'ambiguous-model-identity' },
    ]);
    const ambiguousColumn = compare(
      manifest(model('model.pkg.m', ['id', 'Lost', 'lost'])),
      manifest(model('model.pkg.m', ['id', 'lost'], 'sync_all_columns')),
      destinations([{ uniqueId: 'model.pkg.m', columns: ['Lost'] }]),
    );
    expect(ambiguousColumn.uncomparable).toEqual([
      { modelId: 'model.pkg.m', reason: 'ambiguous-column-identity' },
    ]);
  });

  it('reports ambiguous identities independently of the order of candidate copies', () => {
    const before = model('model.pkg.m', ['id', 'email']);
    const append = model('model.pkg.m', ['id']);
    const sync = model('MODEL.PKG.M', ['id'], 'sync_all_columns');
    const table = model('MODEL.PKG.M', ['id', 'email'], 'append_new_columns', {
      materialized: 'table',
    });
    const target = destinations([{ uniqueId: 'model.pkg.m', columns: ['email'] }]);
    const expected = [{ modelId: 'model.pkg.m', reason: 'ambiguous-model-identity' }];

    for (const copies of [
      [append, sync],
      [sync, append],
    ]) {
      const result = compare(manifest(before), manifest(...copies), target);
      expect(result.findings).toEqual([]);
      expect(result.uncomparable).toEqual(expected);
    }
    for (const copies of [
      [table, before],
      [before, table],
    ]) {
      const result = compare(manifest(...copies), manifest(sync), target);
      expect(result.findings).toEqual([]);
      expect(result.uncomparable).toEqual(expected);
    }
    for (const copies of [
      [
        { uniqueId: 'model.pkg.m', columns: ['email'] },
        { uniqueId: 'MODEL.PKG.M', columns: [] },
      ],
      [
        { uniqueId: 'MODEL.PKG.M', columns: [] },
        { uniqueId: 'model.pkg.m', columns: ['email'] },
      ],
    ]) {
      expect(
        compare(manifest(before), manifest(append), destinations(copies)).uncomparable,
      ).toEqual(expected);
    }
    expect(compare(manifest(before, table), manifest(), destinations([])).uncomparable).toEqual(
      expected,
    );
  });

  it('uses known destination entries from partial inventories without treating omitted models as absent columns', () => {
    const result = compare(
      manifest(model('model.pkg.m', ['id', 'email']), model('model.pkg.omitted', ['id', 'lost'])),
      manifest(
        model('model.pkg.m', ['id'], 'sync_all_columns'),
        model('model.pkg.omitted', ['id'], 'sync_all_columns'),
      ),
      destinations([{ uniqueId: 'model.pkg.m', columns: ['id', 'email'] }], false),
    );
    expect(result.findings.map((item) => item.columnName)).toEqual(['email']);
    expect(result.destinationInventoryComplete).toBe(false);
    expect(result.uncomparable).toEqual([
      { modelId: 'model.pkg.omitted', reason: 'destination-inventory-unavailable' },
    ]);
  });

  it('does not flag destination columns absent from both projections and rejects malformed or oversized data', () => {
    const result = compare(
      manifest(model('model.pkg.m', ['id'])),
      manifest(model('model.pkg.m', ['id'], 'sync_all_columns')),
      destinations([{ uniqueId: 'model.pkg.m', columns: ['id', 'external'] }]),
    );
    expect(result.findings).toEqual([]);
    expect(() =>
      compare(manifest(model('bad id', ['id'])), manifest(), destinations([])),
    ).toThrow();
    expect(() =>
      compare({ models: Array(5001).fill(model('model.pkg.m', [])) }, manifest(), destinations([])),
    ).toThrow();
  });
});
