import { describe, expect, it } from 'vitest';
import { compareDbtSeedColumnTypes } from '../src/dbt-seed-column-types.js';

const seed = (
  unique_id: string,
  columns: string[],
  columnTypes: [string, string][] = [],
  options: { header?: 'available' | 'unavailable'; config?: 'available' | 'unavailable' } = {},
) => ({
  unique_id,
  headerState: options.header ?? 'available',
  columns,
  configState: options.config ?? 'available',
  columnTypes: columnTypes.map(([name, normalizedType]) => ({ name, normalizedType })),
});
const model = (unique_id: string, nodes: string[]) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const manifest = (
  seeds: ReturnType<typeof seed>[],
  nodes: ReturnType<typeof model>[] = [],
  complete = true,
) => ({ complete, seeds, nodes });
const compare = (before: object, after: object) =>
  compareDbtSeedColumnTypes({ before: before as never, after: after as never });

describe('dbt seed column type overrides', () => {
  it('reports removed and changed explicit overrides while retaining dependent model attribution', () => {
    const result = compare(
      manifest(
        [
          seed(
            'seed.pkg.orders',
            ['id', 'amount'],
            [
              ['id', 'integer'],
              ['amount', 'numeric(10,2)'],
            ],
          ),
        ],
        [model('model.pkg.direct', ['seed.pkg.orders'])],
      ),
      manifest(
        [seed('seed.pkg.orders', ['amount', 'id'], [['amount', 'numeric(12,2)']])],
        [
          model('model.pkg.direct', ['seed.pkg.orders']),
          model('model.other.cross', ['seed.pkg.orders']),
        ],
      ),
    );
    expect(result.changes).toEqual([
      {
        seed_id: 'seed.pkg.orders',
        column_name: 'amount',
        kind: 'normalized-type-changed',
        before_type: 'numeric(10,2)',
        after_type: 'numeric(12,2)',
        dependent_model_ids: ['model.pkg.direct'],
        evidenceLevel: 'model_inferred',
      },
      {
        seed_id: 'seed.pkg.orders',
        column_name: 'id',
        kind: 'override-removed',
        before_type: 'integer',
        dependent_model_ids: ['model.pkg.direct'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.uncomparable).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('matches full seed IDs, ignores column order and compares caller-normalized aliases', () => {
    const before = manifest([
      seed('seed.alpha.shared', ['x'], [['x', 'int4']]),
      seed('seed.beta.shared', ['x'], [['x', 'varchar(20)']]),
    ]);
    const after = manifest([
      seed('seed.beta.shared', ['x'], [['x', 'character varying(20)']]),
      seed('seed.alpha.shared', ['x'], [['x', 'integer']]),
    ]);
    expect(compare(before, after).changes).toEqual([
      {
        seed_id: 'seed.alpha.shared',
        column_name: 'x',
        kind: 'normalized-type-changed',
        before_type: 'int4',
        after_type: 'integer',
        dependent_model_ids: [],
        evidenceLevel: 'model_inferred',
      },
      {
        seed_id: 'seed.beta.shared',
        column_name: 'x',
        kind: 'normalized-type-changed',
        before_type: 'varchar(20)',
        after_type: 'character varying(20)',
        dependent_model_ids: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compare(
        manifest([seed('seed.alpha.shared', ['x'], [['x', 'integer']])]),
        manifest([seed('seed.alpha.shared', ['x'], [['x', 'integer']])]),
      ).changes,
    ).toEqual([]);
  });

  it('keeps missing columns and unavailable header or config coverage uncomparable', () => {
    const result = compare(
      manifest([
        seed('seed.pkg.missing', ['gone'], [['gone', 'text']]),
        seed('seed.pkg.header', [], [], { header: 'unavailable' }),
        seed('seed.pkg.config', ['x'], [], { config: 'unavailable' }),
      ]),
      manifest([
        seed('seed.pkg.missing', [], []),
        seed('seed.pkg.header', [], [], { header: 'unavailable' }),
        seed('seed.pkg.config', ['x'], [], { config: 'unavailable' }),
      ]),
    );
    expect(result.changes).toEqual([]);
    expect(result.uncomparable).toEqual([
      { seed_id: 'seed.pkg.config', reason: 'config-unavailable' },
      { seed_id: 'seed.pkg.header', reason: 'header-unavailable' },
      { seed_id: 'seed.pkg.missing', column_name: 'gone', reason: 'column-missing' },
    ]);
  });

  it('withholds results for incomplete coverage and rejects malformed duplicate or over-bound input', () => {
    expect(compare(manifest([]), manifest([], [], false))).toMatchObject({
      changes: [],
      uncomparable: [{ reason: 'incomplete-head-coverage' }],
    });
    expect(() =>
      compare(
        manifest([
          seed(
            'seed.pkg.s',
            ['x'],
            [
              ['x', 'text'],
              ['x', 'int'],
            ],
          ),
        ]),
        manifest([]),
      ),
    ).toThrow();
    expect(() =>
      compare(manifest([seed('seed.pkg.s', ['x'], [['missing', 'text']])]), manifest([])),
    ).toThrow();
    expect(() => compare(manifest([seed('seed.pkg.s', ['x', 'x'])]), manifest([]))).toThrow();
    expect(() =>
      compare(manifest([seed(`seed.pkg.${'x'.repeat(510)}`, [])]), manifest([])),
    ).toThrow();
  });
});
