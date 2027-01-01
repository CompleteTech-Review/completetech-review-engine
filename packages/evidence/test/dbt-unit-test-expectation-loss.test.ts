import { describe, expect, it } from 'vitest';
import { compareDbtUnitTestExpectationLoss as compare } from '../src/dbt-unit-test-expectation-loss.js';

const fixture = (testId: string, expectedFields: string[], extra: object = {}) => ({
  testId,
  expectedFields,
  complete: true,
  ...extra,
});
const model = (
  modelId: string,
  tests: ReturnType<typeof fixture>[],
  classifiedColumns = ['email'],
) => ({ modelId, tests, classifiedColumns });
const inventory = (models: ReturnType<typeof model>[], extra: object = {}) => ({
  sourceId: 'repo:pkg',
  complete: true,
  models,
  ...extra,
});

describe('dbt unit test expectation loss', () => {
  it('counts explicit null fields by presence, compares multirow unions and distinguishes one assertion from last coverage', () => {
    const result = compare({
      before: inventory([
        model('model.a.user', [
          fixture('test.a.old', ['email']),
          fixture('test.a.other', ['email', 'id']),
        ]),
      ]),
      after: inventory([model('model.a.user', [fixture('test.a.replacement', ['email', 'id'])])]),
    });
    expect(result.removedAssertions.map((x) => x.testId)).toEqual(['test.a.old', 'test.a.other']);
    expect(result.lostCoverage).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('reports last coverage separately and honors stable package qualified IDs', () => {
    const result = compare({
      before: inventory([
        model('model.pkg_a.customer', [fixture('test.pkg_a.one', ['email'])]),
        model('model.pkg_b.customer', [fixture('test.pkg_b.one', ['email'])]),
      ]),
      after: inventory(
        [
          model('model.pkg_a.customer', []),
          model('model.pkg_b.customer', [fixture('test.pkg_b.one', ['email'])]),
        ],
        { sourceId: 'head' },
      ),
    });
    expect(result.lostCoverage).toEqual([
      {
        modelId: 'model.pkg_a.customer',
        columnName: 'email',
        sourceId: 'head',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.removedAssertions).toHaveLength(1);
    expect(result.removedModels).toEqual([]);
  });

  it('keeps removed models and unresolved SQL or incomplete fixtures distinct from proved losses', () => {
    const result = compare({
      before: inventory([
        model('model.removed', [fixture('test.removed', ['email'])]),
        model('model.keep', [
          fixture('test.sql', ['email'], { sqlGenerated: true }),
          fixture('test.partial', [], { complete: false }),
        ]),
      ]),
      after: inventory([model('model.keep', [])]),
    });
    expect(result.removedModels.map((x) => x.modelId)).toEqual(['model.removed']);
    expect(result.lostCoverage).toEqual([]);
    expect(result.unresolved.map((x) => ('reason' in x ? x.reason : ''))).toEqual([
      'incomplete-fixture',
      'sql-generated-fixture',
    ]);
  });

  it('does not infer loss from incomplete inventories and rejects duplicate identities', () => {
    expect(
      compare({
        before: inventory([model('model.a', [fixture('test.a', ['email'])])]),
        after: inventory([], { complete: false }),
      }).lostCoverage,
    ).toEqual([]);
    expect(() =>
      compare({
        before: inventory([model('model.a', []), model('model.a', [])]),
        after: inventory([]),
      }),
    ).toThrow('invalid dbt unit test expectation inventory');
    expect(() =>
      compare({
        before: inventory([
          model('model.a', [fixture('test.a', ['email']), fixture('test.a', [])]),
        ]),
        after: inventory([]),
      }),
    ).toThrow('invalid dbt unit test expectation inventory');
  });
});
