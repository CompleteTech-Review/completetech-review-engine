import { describe, expect, it } from 'vitest';
import { compareDbtSeedHeaderContracts } from '../src/dbt-seed-header-contracts.js';

const model = (unique_id: string, path = `${unique_id}.sql`) => ({ unique_id, path });
const seed = (unique_id: string, columns: string[]) => ({ unique_id, columns });
const reference = (model_id: string, seed_id: string, column: string, line = 1) => ({
  model_id,
  seed_id,
  column,
  line,
});
const snapshot = (models: unknown[], seeds: unknown[], references: unknown[]) => ({
  models,
  seeds,
  references,
});
const compare = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  compareDbtSeedHeaderContracts({ before, after } as never);

describe('dbt seed header contracts', () => {
  it('reports a dropped retained column with its consuming model location', () => {
    const result = compare(
      snapshot(
        [model('model.alpha.consumer', 'models/consumer.sql')],
        [seed('seed.alpha.shared', ['account_id', 'region'])],
        [reference('model.alpha.consumer', 'seed.alpha.shared', 'region', 17)],
      ),
      snapshot(
        [model('model.alpha.consumer', 'models/consumer.sql')],
        [seed('seed.alpha.shared', ['account_id'])],
        [reference('model.alpha.consumer', 'seed.alpha.shared', 'region', 17)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-column',
        model_id: 'model.alpha.consumer',
        seed_id: 'seed.alpha.shared',
        column: 'region',
        model_path: 'models/consumer.sql',
        line: 17,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('binds same-named seeds to their unique IDs across packages', () => {
    const before = snapshot(
      [model('model.one.consumer'), model('model.two.consumer')],
      [seed('seed.one.codes', ['code']), seed('seed.two.codes', ['code'])],
      [
        reference('model.one.consumer', 'seed.one.codes', 'code'),
        reference('model.two.consumer', 'seed.two.codes', 'code'),
      ],
    );
    const after = snapshot(
      before.models,
      [seed('seed.one.codes', []), seed('seed.two.codes', ['code'])],
      before.references,
    );
    expect(compare(before, after).diagnostics.map((diagnostic) => diagnostic.seed_id)).toEqual([
      'seed.one.codes',
    ]);
  });

  it('does not report a synchronized consumer rename', () => {
    const before = snapshot(
      [model('model.pkg.consumer')],
      [seed('seed.pkg.lookup', ['old_code'])],
      [reference('model.pkg.consumer', 'seed.pkg.lookup', 'old_code')],
    );
    const after = snapshot(
      before.models,
      [seed('seed.pkg.lookup', ['new_code'])],
      [reference('model.pkg.consumer', 'seed.pkg.lookup', 'new_code')],
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('ignores consumers removed from the after graph', () => {
    const before = snapshot(
      [model('model.pkg.consumer')],
      [seed('seed.pkg.lookup', ['old_code'])],
      [reference('model.pkg.consumer', 'seed.pkg.lookup', 'old_code')],
    );
    expect(compare(before, snapshot([], [seed('seed.pkg.lookup', [])], [])).diagnostics).toEqual(
      [],
    );
  });

  it('does not repeat a reference that was already unresolved', () => {
    const state = snapshot(
      [model('model.pkg.consumer')],
      [seed('seed.pkg.lookup', [])],
      [reference('model.pkg.consumer', 'seed.pkg.lookup', 'missing')],
    );
    expect(compare(state, state).diagnostics).toEqual([]);
  });

  it('reports ambiguous header casing as uncertain and rejects malformed snapshots', () => {
    const before = snapshot(
      [model('model.pkg.consumer')],
      [seed('seed.pkg.lookup', ['Code'])],
      [reference('model.pkg.consumer', 'seed.pkg.lookup', 'CODE')],
    );
    const ambiguous = snapshot(
      before.models,
      [seed('seed.pkg.lookup', ['Code', 'code'])],
      before.references,
    );
    expect(compare(before, ambiguous).diagnostics).toEqual([
      {
        code: 'ambiguous-header',
        model_id: 'model.pkg.consumer',
        seed_id: 'seed.pkg.lookup',
        column: 'CODE',
        model_path: 'model.pkg.consumer.sql',
        line: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(() =>
      compare(snapshot([model('model.pkg.consumer')], [seed('seed.pkg.s', [' x'])], []), before),
    ).toThrow('invalid dbt seed header input');
  });

  it('sorts diagnostics regardless of input order', () => {
    const before = snapshot(
      [model('model.pkg.z'), model('model.pkg.a')],
      [seed('seed.pkg.z', ['z']), seed('seed.pkg.a', ['a'])],
      [reference('model.pkg.z', 'seed.pkg.z', 'z'), reference('model.pkg.a', 'seed.pkg.a', 'a')],
    );
    const after = snapshot(
      before.models,
      [seed('seed.pkg.z', []), seed('seed.pkg.a', [])],
      before.references,
    );
    const reverse = (state: ReturnType<typeof snapshot>) =>
      snapshot(
        [...state.models].reverse(),
        [...state.seeds].reverse(),
        [...state.references].reverse(),
      );
    const expected = [
      {
        code: 'unresolved-column',
        model_id: 'model.pkg.a',
        seed_id: 'seed.pkg.a',
        column: 'a',
        model_path: 'model.pkg.a.sql',
        line: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unresolved-column',
        model_id: 'model.pkg.z',
        seed_id: 'seed.pkg.z',
        column: 'z',
        model_path: 'model.pkg.z.sql',
        line: 1,
        evidenceLevel: 'model_inferred',
      },
    ];
    expect(compare(before, after).diagnostics).toEqual(expected);
    expect(compare(reverse(before), reverse(after)).diagnostics).toEqual(expected);
  });

  it('rejects duplicate and unbound records in either snapshot', () => {
    const valid = snapshot(
      [model('model.pkg.a')],
      [seed('seed.pkg.a', ['a'])],
      [reference('model.pkg.a', 'seed.pkg.a', 'a')],
    );
    const invalid = [
      snapshot(
        [model('model.pkg.a'), model('model.pkg.a', 'other.sql')],
        valid.seeds,
        valid.references,
      ),
      snapshot(valid.models, [seed('seed.pkg.a', ['a']), seed('seed.pkg.a', [])], valid.references),
      snapshot(valid.models, valid.seeds, [
        ...valid.references,
        reference('model.pkg.a', 'seed.pkg.a', 'a', 2),
      ]),
      snapshot(valid.models, valid.seeds, [
        ...valid.references,
        reference('model.pkg.a', 'seed.pkg.a', 'A', 2),
      ]),
      snapshot(valid.models, [], valid.references),
    ];
    for (const state of invalid) {
      expect(() => compare(state, valid)).toThrow('invalid dbt seed header input');
      expect(() => compare(valid, state)).toThrow('invalid dbt seed header input');
    }
  });
});
