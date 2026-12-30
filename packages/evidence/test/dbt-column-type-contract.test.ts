import { describe, expect, it } from 'vitest';
import { compareDbtColumnTypeContract } from '../src/dbt-column-type-contract.js';

const model = (uniqueId: string, columns: { name: string; type?: string }[], enforced = true) => ({
  uniqueId,
  contractEnforced: enforced,
  columns,
});
const inventory = (
  models: ReturnType<typeof model>[],
  identity: { projectId?: string; targetId?: string; adapter?: string } = {},
) => ({ projectId: 'project', targetId: 'dev', adapter: 'postgres', ...identity, models });
const compare = (base: object, head: object) =>
  compareDbtColumnTypeContract({ base: base as never, head: head as never });

describe('dbt column type contract', () => {
  it('reports normalized type changes only on retained models with enforced contracts', () => {
    const result = compare(
      inventory([model('model.pkg.orders.v2', [{ name: 'amount', type: 'numeric(10,2)' }])]),
      inventory([model('model.pkg.orders.v2', [{ name: 'amount', type: 'varchar' }])]),
    );
    expect(result.typeChanges).toEqual([
      {
        modelId: 'model.pkg.orders.v2',
        columnName: 'amount',
        beforeType: 'numeric(10,2)',
        afterType: 'varchar',
      },
    ]);
    expect(result.uncomparable).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('keeps equal model names in different packages separate and ignores declaration order', () => {
    const result = compare(
      inventory([
        model('model.pkg_a.shared', [
          { name: 'z', type: 'text' },
          { name: 'a', type: 'int' },
        ]),
        model('model.pkg_b.shared', [{ name: 'a', type: 'date' }]),
      ]),
      inventory([
        model('model.pkg_b.shared', [{ name: 'a', type: 'date' }]),
        model('model.pkg_a.shared', [
          { name: 'a', type: 'int' },
          { name: 'z', type: 'text' },
        ]),
      ]),
    );
    expect(result.typeChanges).toEqual([]);
    expect(result.uncomparable).toEqual([]);
  });

  it('keeps missing type metadata, removed columns, removed models, and disabled enforcement distinct', () => {
    const result = compare(
      inventory([
        model('model.pkg.missing', [{ name: 'value' }]),
        model('model.pkg.column', [{ name: 'gone', type: 'int' }]),
        model('model.pkg.disabled', [{ name: 'value', type: 'int' }]),
        model('model.pkg.removed', [{ name: 'value', type: 'int' }]),
      ]),
      inventory([
        model('model.pkg.missing', [{ name: 'value', type: 'text' }]),
        model('model.pkg.column', []),
        model('model.pkg.disabled', [{ name: 'value', type: 'text' }], false),
      ]),
    );
    expect(result.typeChanges).toEqual([]);
    expect(result.uncomparable).toEqual([
      { modelId: 'model.pkg.column', columnName: 'gone', reason: 'column-removed' },
      { modelId: 'model.pkg.disabled', reason: 'contract-not-enforced-head' },
      { modelId: 'model.pkg.missing', columnName: 'value', reason: 'type-metadata-unavailable' },
      { modelId: 'model.pkg.removed', reason: 'model-removed' },
    ]);
  });

  it('rejects mismatched identities and malformed or duplicate coordinates', () => {
    expect(() => compare(inventory([]), inventory([], { targetId: 'prod' }))).toThrow();
    expect(() => compare(inventory([]), inventory([], { projectId: 'other' }))).toThrow();
    expect(() => compare(inventory([]), inventory([], { adapter: 'snowflake' }))).toThrow();
    expect(() =>
      compare(
        inventory([
          model('model.pkg.m', [
            { name: 'a', type: 'int' },
            { name: 'a', type: 'int' },
          ]),
        ]),
        inventory([]),
      ),
    ).toThrow();
    expect(() =>
      compare(
        inventory([model('model.pkg.m', [])]),
        inventory([model('model.pkg.m', []), model('model.pkg.m', [])]),
      ),
    ).toThrow();
  });

  it('returns changes and diagnostics in deterministic order', () => {
    const result = compare(
      inventory([
        model('model.pkg.z', [
          { name: 'z', type: 'int' },
          { name: 'a', type: 'int' },
        ]),
        model('model.pkg.a', [{ name: 'z', type: 'int' }]),
      ]),
      inventory([
        model('model.pkg.z', [
          { name: 'z', type: 'text' },
          { name: 'a', type: 'text' },
        ]),
        model('model.pkg.a', [{ name: 'z', type: 'text' }]),
      ]),
    );
    expect(result.typeChanges.map(({ modelId, columnName }) => [modelId, columnName])).toEqual([
      ['model.pkg.a', 'z'],
      ['model.pkg.z', 'a'],
      ['model.pkg.z', 'z'],
    ]);
  });
});
