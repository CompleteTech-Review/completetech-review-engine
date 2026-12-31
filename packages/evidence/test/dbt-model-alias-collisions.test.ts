import { describe, expect, it } from 'vitest';
import { detectDbtModelAliasCollisions } from '../src/dbt-model-alias-collisions.js';

const model = (
  unique_id: string,
  identifier: string | null,
  options: Partial<{
    enabled: boolean;
    materialization: string;
    database: string | null;
    schema: string | null;
  }> = {},
) => ({
  unique_id,
  enabled: options.enabled ?? true,
  materialization: options.materialization ?? 'table',
  database: options.database === undefined ? 'warehouse' : options.database,
  schema: options.schema === undefined ? 'analytics' : options.schema,
  identifier,
});
const detect = (before: unknown[], after: unknown[]) =>
  detectDbtModelAliasCollisions({ before, after } as never);

describe('dbt model alias collisions', () => {
  it('detects different logical names resolving through the same alias', () => {
    const r = detect(
      [],
      [model('model.pkg.orders', 'shared'), model('model.pkg.legacy_orders', 'shared')],
    );
    expect(r.collisions).toEqual([
      {
        database: 'warehouse',
        schema: 'analytics',
        identifier: 'shared',
        new_pairs: [['model.pkg.legacy_orders', 'model.pkg.orders']],
      },
    ]);
  });

  it('reports new co-owners when a third model joins an already shared relation', () => {
    const before = [model('model.pkg.a', 'shared'), model('model.pkg.b', 'shared')];
    const r = detect(before, [...before, model('model.pkg.c', 'shared')]);
    expect(r.collisions[0]?.new_pairs).toEqual([
      ['model.pkg.a', 'model.pkg.c'],
      ['model.pkg.b', 'model.pkg.c'],
    ]);
  });

  it('compares database, schema and identifier together without case folding', () => {
    const before = [
      model('model.pkg.a', 'orders', { schema: 'one' }),
      model('model.pkg.b', 'orders', { schema: 'two' }),
      model('model.pkg.c', 'Orders', { schema: 'one' }),
    ];
    const after = [...before, model('model.pkg.d', 'orders', { schema: 'one' })];
    const r = detect(before, after);
    expect(r.collisions.map((c) => [c.schema, c.identifier, c.new_pairs])).toEqual([
      ['one', 'orders', [['model.pkg.a', 'model.pkg.d']]],
    ]);
  });

  it('ignores ephemeral, disabled and unresolved targets', () => {
    const r = detect(
      [],
      [
        model('model.pkg.ephemeral', 'same', { materialization: 'ephemeral' }),
        model('model.pkg.disabled', 'same', { enabled: false }),
        model('model.pkg.unknown', null),
        model('model.pkg.live', 'same'),
      ],
    );
    expect(r.collisions).toEqual([]);
  });

  it('preserves quoted identifier components exactly', () => {
    const r = detect(
      [],
      [
        model('model.pkg.a', '"CaseSensitive"'),
        model('model.pkg.b', '"CaseSensitive"'),
        model('model.pkg.c', 'casesensitive'),
      ],
    );
    expect(r.collisions.map((c) => c.identifier)).toEqual(['"CaseSensitive"']);
  });

  it('is deterministic when either inventory is reordered', () => {
    const before = [model('model.pkg.a', 'same'), model('model.pkg.b', 'same')];
    const after = [...before, model('model.pkg.c', 'same'), model('model.pkg.d', 'other')];
    expect(detect(before, after)).toEqual(detect([...before].reverse(), [...after].reverse()));
  });

  it('rejects ambiguous IDs and inventories beyond the record limit', () => {
    expect(() => detect([], [model('model.pkg.a', 'x'), model('model.pkg.a', 'y')])).toThrow(
      'invalid dbt model alias collision input',
    );
    expect(() =>
      detect(
        [],
        Array.from({ length: 5001 }, (_, i) => model(`model.pkg.${i}`, 'x')),
      ),
    ).toThrow('invalid dbt model alias collision input');
  });

  it('bounds pair output and reports the omitted count', () => {
    const models = Array.from({ length: 205 }, (_, i) => model(`model.pkg.${i}`, 'same'));
    const r = detect([], models);
    expect(r.collisions.reduce((sum, c) => sum + c.new_pairs.length, 0)).toBe(20000);
    expect(r.omitted_pair_count).toBe((205 * 204) / 2 - 20000);
  });

  it('handles the full inventory limit with existing and newly joined owners', () => {
    const before = Array.from({ length: 4999 }, (_, i) =>
      model(`model.pkg.${String(i).padStart(4, '0')}`, 'same'),
    );
    expect(detect(before, before).collisions).toEqual([]);
    const r = detect(before, [...before, model('model.pkg.2500-new', 'same')]);
    expect(r.collisions[0]?.new_pairs).toHaveLength(4999);
    expect(r.collisions[0]?.new_pairs[0]).toEqual(['model.pkg.0000', 'model.pkg.2500-new']);
    expect(r.collisions[0]?.new_pairs.at(-1)).toEqual(['model.pkg.2500-new', 'model.pkg.4998']);
    expect(r.omitted_pair_count).toBe(0);
  }, 5000);

  it('counts omitted new pairs when prior owners are mixed with newcomers', () => {
    const models = Array.from({ length: 300 }, (_, i) =>
      model(`model.pkg.${String(i).padStart(3, '0')}`, 'same'),
    );
    const before = models.filter((_, i) => i % 2 === 0);
    const r = detect(before, models);
    expect(r.collisions[0]?.new_pairs).toHaveLength(20000);
    expect(r.omitted_pair_count).toBe((300 * 299 - 150 * 149) / 2 - 20000);
    expect(r.collisions[0]?.new_pairs).not.toContainEqual(['model.pkg.000', 'model.pkg.002']);
  });
});
