import { describe, expect, it } from 'vitest';
import {
  DBT_CLASSIFIED_COLUMN_TEST_KIND_LOSS_VERSION,
  compareDbtClassifiedColumnTestKindLoss,
  type DbtClassifiedColumnTestKindColumn,
  type DbtClassifiedColumnTestKindInventory,
  type DbtClassifiedColumnTestKindModel,
  type DbtClassifiedColumnTestKindTest,
} from '../src/dbt-classified-column-test-kind-loss.js';

const model = (modelId: string, enabled = true): DbtClassifiedColumnTestKindModel => ({
  modelId,
  enabled,
});

const column = (
  modelId: string,
  columnName: string,
  classificationIds: readonly string[] = [],
): DbtClassifiedColumnTestKindColumn => ({ modelId, columnName, classificationIds });

const testCase = (
  testId: string,
  modelId: string,
  scope: DbtClassifiedColumnTestKindTest['scope'],
  testKind: string | null,
  enabled = true,
): DbtClassifiedColumnTestKindTest => ({ testId, modelId, scope, testKind, enabled });

const colScope = (columnName: string) => ({ kind: 'column' as const, columnName });
const multiColScope = (...columnNames: string[]) => ({
  kind: 'multi_column' as const,
  columnNames,
});
const modelScope = { kind: 'model' as const };
const unresolvedScope = { kind: 'unresolved' as const };

const inventory = (
  overrides: Partial<DbtClassifiedColumnTestKindInventory> = {},
): DbtClassifiedColumnTestKindInventory => ({
  complete: true,
  models: [model('model.shop.orders')],
  columns: [column('model.shop.orders', 'email', ['pii.email'])],
  tests: [],
  ...overrides,
});

describe('dbt classified column test kind loss', () => {
  it('reports loss when not_null is replaced with unique on a retained classified column', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [
          testCase(
            'test.shop.not_null_orders_email',
            'model.shop.orders',
            colScope('email'),
            'not_null',
          ),
        ],
      }),
      after: inventory({
        tests: [
          testCase(
            'test.shop.unique_orders_email',
            'model.shop.orders',
            colScope('email'),
            'unique',
          ),
        ],
      }),
    });

    expect(result.validatorVersion).toBe(DBT_CLASSIFIED_COLUMN_TEST_KIND_LOSS_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.inconclusive).toEqual([]);
    expect(result.losses).toEqual([
      {
        modelId: 'model.shop.orders',
        columnName: 'email',
        classificationIds: ['pii.email'],
        lostTestKind: 'not_null',
        formerCoveringTestIds: ['test.shop.not_null_orders_email'],
        remainingTestKinds: ['unique'],
        remainingTestIds: ['test.shop.unique_orders_email'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats an equivalent renamed test as continued coverage', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [
          testCase(
            'test.shop.old_not_null_orders_email',
            'model.shop.orders',
            colScope('email'),
            'not_null',
          ),
        ],
      }),
      after: inventory({
        tests: [
          testCase(
            'test.shop.new_path_check_1',
            'model.shop.orders',
            colScope('email'),
            'not_null',
          ),
        ],
      }),
    });

    expect(result.losses).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('does not infer test kind semantics from test names', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [
          testCase(
            'test.shop.not_null_orders_email',
            'model.shop.orders',
            colScope('email'),
            'not_null',
          ),
        ],
      }),
      after: inventory({
        tests: [
          testCase(
            'test.shop.not_null_orders_email',
            'model.shop.orders',
            colScope('email'),
            'unique',
          ),
        ],
      }),
    });

    expect(result.losses).toEqual([
      {
        modelId: 'model.shop.orders',
        columnName: 'email',
        classificationIds: ['pii.email'],
        lostTestKind: 'not_null',
        formerCoveringTestIds: ['test.shop.not_null_orders_email'],
        remainingTestKinds: ['unique'],
        remainingTestIds: ['test.shop.not_null_orders_email'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles duplicate coverage when one copy remains or when all copies are removed', () => {
    const keptOne = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [
          testCase('test.shop.nn_b', 'model.shop.orders', colScope('email'), 'not_null'),
          testCase('test.shop.nn_a', 'model.shop.orders', colScope('email'), 'not_null'),
        ],
      }),
      after: inventory({
        tests: [testCase('test.shop.nn_b', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
    });
    expect(keptOne.losses).toEqual([]);
    expect(keptOne.inconclusive).toEqual([]);

    const removedAll = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [
          testCase('test.shop.nn_b', 'model.shop.orders', colScope('email'), 'not_null'),
          testCase('test.shop.nn_a', 'model.shop.orders', colScope('email'), 'not_null'),
        ],
      }),
      after: inventory({
        tests: [testCase('test.shop.uniq_a', 'model.shop.orders', colScope('email'), 'unique')],
      }),
    });
    expect(removedAll.losses).toEqual([
      {
        modelId: 'model.shop.orders',
        columnName: 'email',
        classificationIds: ['pii.email'],
        lostTestKind: 'not_null',
        formerCoveringTestIds: ['test.shop.nn_a', 'test.shop.nn_b'],
        remainingTestKinds: ['unique'],
        remainingTestIds: ['test.shop.uniq_a'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not treat a replacement on a sibling column as continued coverage', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'phone', ['pii.phone']),
        ],
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
      after: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'phone', ['pii.phone']),
        ],
        tests: [
          testCase('test.shop.nn_phone', 'model.shop.orders', colScope('phone'), 'not_null'),
          testCase('test.shop.uniq_email', 'model.shop.orders', colScope('email'), 'unique'),
        ],
      }),
    });

    expect(result.losses).toEqual([
      {
        modelId: 'model.shop.orders',
        columnName: 'email',
        classificationIds: ['pii.email'],
        lostTestKind: 'not_null',
        formerCoveringTestIds: ['test.shop.nn_email'],
        remainingTestKinds: ['unique'],
        remainingTestIds: ['test.shop.uniq_email'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores unrelated unclassified columns', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'note', []),
        ],
        tests: [
          testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null'),
          testCase('test.shop.nn_note', 'model.shop.orders', colScope('note'), 'not_null'),
        ],
      }),
      after: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'note', []),
        ],
        tests: [
          testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null'),
          testCase('test.shop.uniq_note', 'model.shop.orders', colScope('note'), 'unique'),
        ],
      }),
    });

    expect(result.losses).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps ambiguous multi-column tests touching a classified column inconclusive', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'tenant_id', []),
        ],
        tests: [testCase('test.shop.uniq_email', 'model.shop.orders', colScope('email'), 'unique')],
      }),
      after: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'tenant_id', []),
        ],
        tests: [
          testCase(
            'test.shop.uniq_email_tenant',
            'model.shop.orders',
            multiColScope('email', 'tenant_id'),
            'unique',
          ),
        ],
      }),
    });

    expect(result.losses).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        side: 'after',
        reason: 'ambiguous-multi-column-test',
        modelId: 'model.shop.orders',
        columnName: 'email',
        testId: 'test.shop.uniq_email_tenant',
      },
    ]);
  });

  it('does not mark classified columns inconclusive for multi-column tests on other columns', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'a', []),
          column('model.shop.orders', 'b', []),
        ],
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
      after: inventory({
        columns: [
          column('model.shop.orders', 'email', ['pii.email']),
          column('model.shop.orders', 'a', []),
          column('model.shop.orders', 'b', []),
        ],
        tests: [
          testCase('test.shop.uniq_email', 'model.shop.orders', colScope('email'), 'unique'),
          testCase('test.shop.uniq_ab', 'model.shop.orders', multiColScope('a', 'b'), 'unique'),
        ],
      }),
    });

    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]?.lostTestKind).toBe('not_null');
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps unresolved scope and unresolved test kinds inconclusive', () => {
    const unresolved = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
      after: inventory({
        tests: [testCase('test.shop.unknown', 'model.shop.orders', unresolvedScope, 'not_null')],
      }),
    });
    expect(unresolved.losses).toEqual([]);
    expect(unresolved.inconclusive).toEqual([
      {
        side: 'after',
        reason: 'unresolved-test-scope',
        modelId: 'model.shop.orders',
        testId: 'test.shop.unknown',
      },
    ]);

    const unknownKind = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
      after: inventory({
        tests: [testCase('test.shop.custom', 'model.shop.orders', colScope('email'), null)],
      }),
    });
    expect(unknownKind.losses).toEqual([]);
    expect(unknownKind.inconclusive).toEqual([
      {
        side: 'after',
        reason: 'unresolved-test-kind',
        modelId: 'model.shop.orders',
        columnName: 'email',
        testId: 'test.shop.custom',
      },
    ]);
  });

  it('returns incomplete-inventory when either snapshot is incomplete', () => {
    const beforeIncomplete = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({ complete: false }),
      after: inventory(),
    });
    expect(beforeIncomplete.losses).toEqual([]);
    expect(beforeIncomplete.inconclusive).toEqual([
      { side: 'before', reason: 'incomplete-inventory' },
    ]);

    const afterIncomplete = compareDbtClassifiedColumnTestKindLoss({
      before: inventory(),
      after: inventory({ complete: false }),
    });
    expect(afterIncomplete.losses).toEqual([]);
    expect(afterIncomplete.inconclusive).toEqual([
      { side: 'after', reason: 'incomplete-inventory' },
    ]);
  });

  it('ignores disabled tests and model-wide tests for direct column kind coverage', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [
          testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null', true),
          testCase('test.shop.disabled', 'model.shop.orders', colScope('email'), 'unique', false),
        ],
      }),
      after: inventory({
        tests: [
          testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null', false),
          testCase('test.shop.model_check', 'model.shop.orders', modelScope, 'not_null', true),
        ],
      }),
    });

    expect(result.losses).toEqual([
      {
        modelId: 'model.shop.orders',
        columnName: 'email',
        classificationIds: ['pii.email'],
        lostTestKind: 'not_null',
        formerCoveringTestIds: ['test.shop.nn_email'],
        remainingTestKinds: [],
        remainingTestIds: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores removed or disabled models and removed columns as non-retained', () => {
    const removedModel = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
      after: inventory({ models: [], columns: [], tests: [] }),
    });
    expect(removedModel.losses).toEqual([]);
    expect(removedModel.inconclusive).toEqual([]);

    const disabledModel = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
      after: inventory({
        models: [model('model.shop.orders', false)],
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
    });
    expect(disabledModel.losses).toEqual([]);
    expect(disabledModel.inconclusive).toEqual([]);

    const removedColumn = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [testCase('test.shop.nn_email', 'model.shop.orders', colScope('email'), 'not_null')],
      }),
      after: inventory({ columns: [], tests: [] }),
    });
    expect(removedColumn.losses).toEqual([]);
    expect(removedColumn.inconclusive).toEqual([]);
  });

  it('keeps equal column names on different models separate', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        models: [model('model.shop.a'), model('model.shop.b')],
        columns: [
          column('model.shop.a', 'email', ['pii.email']),
          column('model.shop.b', 'email', ['pii.email']),
        ],
        tests: [
          testCase('test.shop.nn_a', 'model.shop.a', colScope('email'), 'not_null'),
          testCase('test.shop.nn_b', 'model.shop.b', colScope('email'), 'not_null'),
        ],
      }),
      after: inventory({
        models: [model('model.shop.a'), model('model.shop.b')],
        columns: [
          column('model.shop.a', 'email', ['pii.email']),
          column('model.shop.b', 'email', ['pii.email']),
        ],
        tests: [
          testCase('test.shop.uniq_a', 'model.shop.a', colScope('email'), 'unique'),
          testCase('test.shop.nn_b', 'model.shop.b', colScope('email'), 'not_null'),
        ],
      }),
    });

    expect(result.losses).toEqual([
      {
        modelId: 'model.shop.a',
        columnName: 'email',
        classificationIds: ['pii.email'],
        lostTestKind: 'not_null',
        formerCoveringTestIds: ['test.shop.nn_a'],
        remainingTestKinds: ['unique'],
        remainingTestIds: ['test.shop.uniq_a'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('records unresolved model and column references as inconclusive', () => {
    const result = compareDbtClassifiedColumnTestKindLoss({
      before: inventory({
        tests: [
          testCase('test.shop.orphan_model', 'model.shop.missing', colScope('email'), 'not_null'),
          testCase('test.shop.orphan_col', 'model.shop.orders', colScope('missing'), 'not_null'),
        ],
      }),
      after: inventory(),
    });

    expect(result.losses).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        side: 'before',
        reason: 'unresolved-column',
        modelId: 'model.shop.orders',
        columnName: 'missing',
        testId: 'test.shop.orphan_col',
      },
      {
        side: 'before',
        reason: 'unresolved-model',
        modelId: 'model.shop.missing',
        testId: 'test.shop.orphan_model',
      },
    ]);
  });

  it('rejects malformed, duplicate and invalid inputs', () => {
    expect(() =>
      compareDbtClassifiedColumnTestKindLoss({
        before: inventory({ models: [model('model.shop.a'), model('model.shop.a')] }),
        after: inventory(),
      }),
    ).toThrow('invalid dbt classified column test kind inventory');

    expect(() =>
      compareDbtClassifiedColumnTestKindLoss({
        before: inventory({
          columns: [
            column('model.shop.orders', 'email', ['pii.email']),
            column('model.shop.orders', 'email', ['pii.email']),
          ],
        }),
        after: inventory(),
      }),
    ).toThrow('invalid dbt classified column test kind inventory');

    expect(() =>
      compareDbtClassifiedColumnTestKindLoss({
        before: inventory({
          tests: [
            testCase('test.shop.t1', 'model.shop.orders', colScope('email'), 'not_null'),
            testCase('test.shop.t1', 'model.shop.orders', colScope('email'), 'unique'),
          ],
        }),
        after: inventory(),
      }),
    ).toThrow('invalid dbt classified column test kind inventory');

    expect(() =>
      compareDbtClassifiedColumnTestKindLoss({
        before: inventory({
          tests: [testCase('bad/../id', 'model.shop.orders', colScope('email'), 'not_null')],
        }),
        after: inventory(),
      }),
    ).toThrow('invalid dbt classified column test kind inventory');

    expect(() =>
      compareDbtClassifiedColumnTestKindLoss({
        before: inventory({
          tests: [testCase('test.shop.t1', 'model.shop.orders', multiColScope('email'), 'unique')],
        }),
        after: inventory(),
      }),
    ).toThrow('invalid dbt classified column test kind inventory');
  });

  it('rejects over-limit inventories', () => {
    const models = Array.from({ length: 5001 }, (_, index) => model(`model.shop.m${index}`));
    expect(() =>
      compareDbtClassifiedColumnTestKindLoss({
        before: inventory({ models, columns: [], tests: [] }),
        after: inventory({ models: [], columns: [], tests: [] }),
      }),
    ).toThrow('invalid dbt classified column test kind inventory');
  });
});
