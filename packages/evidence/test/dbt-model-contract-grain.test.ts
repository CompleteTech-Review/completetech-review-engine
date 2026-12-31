import { describe, expect, it } from 'vitest';
import { compareDbtModelContractGrain } from '../src/dbt-model-contract-grain.js';

const declaration = (
  level: 'column' | 'table',
  columns: string[],
  line: number,
  enforced = true,
) => ({ level, columns, enforced, location: { line } });
const model = (
  uniqueId: string,
  columns: string[],
  declarations: ReturnType<typeof declaration>[],
  metadataState: 'available' | 'unavailable' = 'available',
) => ({ uniqueId, columns, declarations, metadataState });
const inventory = (models: ReturnType<typeof model>[], complete = true) => ({ complete, models });
const compare = (base: object, head: object) =>
  compareDbtModelContractGrain({ base: base as never, head: head as never });

describe('dbt model contract grain', () => {
  it('reports added and removed key members with declaration locations', () => {
    const result = compare(
      inventory([
        model(
          'model.pkg.orders.v1',
          ['tenant', 'order_id', 'old'],
          [declaration('table', ['tenant', 'old'], 8)],
        ),
      ]),
      inventory([
        model(
          'model.pkg.orders.v1',
          ['tenant', 'order_id', 'new'],
          [declaration('table', ['new', 'tenant'], 12)],
        ),
      ]),
    );
    expect(result.changes).toEqual([
      {
        modelId: 'model.pkg.orders.v1',
        addedColumns: ['new'],
        removedColumns: ['old'],
        baseLocations: [8],
        headLocations: [12],
      },
    ]);
    expect(result.uncomparable).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('treats reordered members and moving a declaration between levels as equivalent', () => {
    const result = compare(
      inventory([model('model.pkg.m', ['a', 'b'], [declaration('table', ['a', 'b'], 4)])]),
      inventory([
        model(
          'model.pkg.m',
          ['b', 'a'],
          [declaration('column', ['b'], 9), declaration('column', ['a'], 10)],
        ),
      ]),
    );
    expect(result.changes).toEqual([]);
    expect(result.uncomparable).toEqual([]);
  });

  it('matches exact versioned model IDs when different models share a name', () => {
    const result = compare(
      inventory([
        model('model.one.same.v1', ['id', 'tenant'], [declaration('column', ['id'], 3)]),
        model('model.two.same.v1', ['id', 'tenant'], [declaration('column', ['tenant'], 6)]),
      ]),
      inventory([
        model('model.two.same.v1', ['id', 'tenant'], [declaration('column', ['tenant'], 7)]),
        model('model.one.same.v1', ['id', 'tenant'], [declaration('column', ['tenant'], 5)]),
      ]),
    );
    expect(result.changes).toEqual([
      {
        modelId: 'model.one.same.v1',
        addedColumns: ['tenant'],
        removedColumns: ['id'],
        baseLocations: [3],
        headLocations: [5],
      },
    ]);
  });

  it('ignores unenforced declarations and reports conflicting enforced declarations', () => {
    const unenforced = compare(
      inventory([model('model.pkg.m', ['id'], [declaration('column', ['id'], 1, false)])]),
      inventory([model('model.pkg.m', ['other'], [declaration('table', ['other'], 2)])]),
    );
    expect(unenforced.changes).toEqual([]);
    expect(unenforced.uncomparable).toEqual([]);
    const conflict = compare(
      inventory([
        model(
          'model.pkg.m',
          ['id', 'tenant'],
          [declaration('column', ['id'], 1), declaration('table', ['tenant'], 2)],
        ),
      ]),
      inventory([model('model.pkg.m', ['id', 'tenant'], [declaration('table', ['id'], 3)])]),
    );
    expect(conflict.changes).toEqual([]);
    expect(conflict.uncomparable).toEqual([
      { modelId: 'model.pkg.m', reason: 'conflicting-declarations' },
    ]);
  });

  it('withholds a comparison when column inventory is missing and compares after correction', () => {
    const base = inventory([model('model.pkg.m', ['id'], [declaration('column', ['id'], 1)])]);
    const unavailable = inventory([
      model('model.pkg.m', [], [declaration('column', ['id'], 4)], 'unavailable'),
    ]);
    expect(compare(base, unavailable).uncomparable).toEqual([
      { modelId: 'model.pkg.m', reason: 'missing-column-inventory' },
    ]);
    const corrected = inventory([
      model('model.pkg.m', ['id', 'tenant'], [declaration('table', ['tenant', 'id'], 4)]),
    ]);
    expect(compare(base, corrected).changes).toEqual([
      {
        modelId: 'model.pkg.m',
        addedColumns: ['tenant'],
        removedColumns: [],
        baseLocations: [1],
        headLocations: [4],
      },
    ]);
  });

  it('sorts model diagnostics and rejects malformed, duplicate or over-limit coordinates', () => {
    const result = compare(
      inventory([
        model('model.z.m', ['a'], [declaration('column', ['a'], 1)]),
        model('model.a.m', ['a'], [declaration('column', ['a'], 1)]),
      ]),
      inventory([
        model('model.z.m', ['b'], [declaration('column', ['b'], 2)]),
        model('model.a.m', ['b'], [declaration('column', ['b'], 2)]),
      ]),
    );
    expect(result.changes.map((change) => change.modelId)).toEqual(['model.a.m', 'model.z.m']);
    expect(() =>
      compare(inventory([model('model.pkg.m', ['a', 'a'], [])]), inventory([])),
    ).toThrow();
    expect(() =>
      compare(
        inventory([model('model.pkg.m', ['a'], [declaration('column', ['a', 'b'], 1)])]),
        inventory([]),
      ),
    ).toThrow();
    expect(() =>
      compare(
        inventory([model('model.pkg.m', ['a'], [declaration('table', ['a'], 0)])]),
        inventory([]),
      ),
    ).toThrow();
    expect(() =>
      compare(
        inventory([model('model.pkg.m', ['a'], [])]),
        inventory([model('model.pkg.m', ['a'], []), model('model.pkg.m', ['b'], [])]),
      ),
    ).toThrow();
  });
});
