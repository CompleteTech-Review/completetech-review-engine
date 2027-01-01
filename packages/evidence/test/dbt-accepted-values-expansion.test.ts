import { describe, expect, it } from 'vitest';
import {
  DBT_ACCEPTED_VALUES_EXPANSION_VERSION,
  compareDbtAcceptedValuesExpansions,
} from '../src/dbt-accepted-values-expansion.js';

const test = (
  modelId: string,
  column: string,
  values: unknown[],
  testId = 'generated-a',
  extra = {},
) => ({
  testId,
  testName: 'accepted_values',
  modelId,
  column,
  values,
  resolved: true,
  ...extra,
});
const compare = (before: unknown[], after: unknown[]) =>
  compareDbtAcceptedValuesExpansions({ tests: before }, { tests: after });
const diagnostic = (modelId: string, column: string, addedCount: number) => ({
  code: 'newly-permitted-values',
  modelId,
  column,
  addedCount,
  evidenceLevel: 'model_inferred',
});
const complete = (diagnostics: unknown[] = []) => ({
  validatorVersion: DBT_ACCEPTED_VALUES_EXPANSION_VERSION,
  status: 'complete',
  evidenceLevel: 'model_inferred',
  diagnostics,
});

describe('dbt accepted_values expansion', () => {
  it('reports count and column identity without literals even when the generated test ID changes', () => {
    expect(
      compare(
        [test('model.orders', 'state', ['new', 'paid'])],
        [test('model.orders', 'state', ['new', 'paid', 'held', 'void'], 'different-id')],
      ),
    ).toEqual(complete([diagnostic('model.orders', 'state', 2)]));
  });

  it('uses set membership for duplicates and order, while reporting additions alongside removals', () => {
    expect(compare([test('m', 'c', ['a', 'b', 'b'])], [test('m', 'c', ['c', 'a', 'c'])])).toEqual(
      complete([diagnostic('m', 'c', 1)]),
    );
    expect(compare([test('m', 'c', ['b', 'a'])], [test('m', 'c', ['a', 'b', 'a'])])).toEqual(
      complete(),
    );
  });

  it('keeps equal column names on different resolved models independent', () => {
    expect(
      compare(
        [test('m1', 'status', ['a']), test('m2', 'status', ['x'])],
        [test('m1', 'status', ['a']), test('m2', 'status', ['x', 'y'])],
      ),
    ).toEqual(complete([diagnostic('m2', 'status', 1)]));
  });

  it('preserves typed distinctions when decoded and includes quote mode in the contract', () => {
    expect(
      compare(
        [
          test('m', 'c', [
            '1',
            1,
            { type: 'string', value: 'yes' },
            { type: 'boolean', value: true },
          ]),
        ],
        [
          test('m', 'c', [
            '1',
            1,
            { type: 'string', value: 'yes' },
            { type: 'boolean', value: true },
          ]),
        ],
      ),
    ).toEqual(complete());
    expect(
      compare(
        [test('m', 'c', ['x'], 'a', { quote: true })],
        [test('m', 'c', ['x', 'y'], 'b', { quote: false })],
      ),
    ).toEqual(complete());
  });

  it('marks unresolved macros and overlapping tests as incomplete', () => {
    const unresolved = { ...test('m', 'c', ['a']), resolved: false };
    expect(compare([test('m', 'c', ['a'])], [unresolved])).toMatchObject({ status: 'incomplete' });
    expect(
      compare(
        [test('m', 'c', ['a']), test('m', 'c', ['b'], 'second')],
        [test('m', 'c', ['a', 'b'])],
      ),
    ).toMatchObject({
      status: 'incomplete',
      diagnostics: [{ code: 'incomplete-input', evidenceLevel: 'model_inferred' }],
    });
  });

  it('returns a clean complete result when no retained test expands', () => {
    expect(compare([test('m', 'c', ['a'])], [test('m', 'c', ['a'])])).toEqual(complete());
  });
});
