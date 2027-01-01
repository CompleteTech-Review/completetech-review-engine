import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION,
  compareDbtTestErrorCoverageTransfer,
  type DbtTestErrorCoverageInventory,
  type DbtTestErrorCoverageRecord,
} from '../src/dbt-test-error-coverage-transfer.js';

const testRecord = (
  overrides: Partial<DbtTestErrorCoverageRecord> &
    Pick<DbtTestErrorCoverageRecord, 'uniqueId' | 'attachedResourceId' | 'testKind'>,
): DbtTestErrorCoverageRecord => ({
  configState: 'resolved',
  severity: 'error',
  ...overrides,
});

const inventory = (
  tests: readonly DbtTestErrorCoverageRecord[],
  complete = true,
): DbtTestErrorCoverageInventory => ({ complete, tests });

const compare = (base: DbtTestErrorCoverageInventory, head: DbtTestErrorCoverageInventory) =>
  compareDbtTestErrorCoverageTransfer({ base, head });

type TransferLabel = {
  modelId: string;
  columnName: string;
  testKind: string;
};

type CorpusCase = {
  id: string;
  base: DbtTestErrorCoverageInventory;
  head: DbtTestErrorCoverageInventory;
  expected: TransferLabel[];
  uncertain?: Record<string, unknown>[];
};

type Corpus = {
  version: number;
  cases: CorpusCase[];
};

const corpusPath = resolve(
  '../../fixtures/evaluation/dbt-test-error-coverage-transfer-v1/corpus.json',
);

const labelKey = (label: TransferLabel) =>
  JSON.stringify([label.modelId, label.columnName, label.testKind]);

function score(expected: TransferLabel[], actual: TransferLabel[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const candidate of actual) {
    const index = unmatched.findIndex((label) => labelKey(label) === labelKey(candidate));
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      unmatched.splice(index, 1);
    }
  }
  const falseNegatives = unmatched.length;
  const precision =
    truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives);
  const recall =
    truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives);
  return { truePositives, falsePositives, falseNegatives, precision, recall };
}

describe('dbt test error coverage transfer', () => {
  it('reports the lost last error-level witness and remaining warnings with stable ids', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.not_null_orders_status.err1',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.not_null_orders_status.warn_b',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.not_null_orders_status.warn_a',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.not_null_orders_status.err1',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'state',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.not_null_orders_status.warn_b',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.not_null_orders_status.warn_a',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION,
      evidenceLevel: 'model_inferred',
      transfers: [
        {
          modelId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          lostErrorTestIds: ['test.analytics.not_null_orders_status.err1'],
          remainingWarnTestIds: [
            'test.analytics.not_null_orders_status.warn_a',
            'test.analytics.not_null_orders_status.warn_b',
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
      uncertain: [],
    });
  });

  it('keeps coverage when two tests swap columns', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.t_a',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_a',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.w_a',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_a',
          testKind: 'not_null',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.t_b',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_b',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.w_b',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_b',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.t_a',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_b',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.w_a',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_a',
          testKind: 'not_null',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.t_b',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_a',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.w_b',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'col_b',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
    );

    expect(result.transfers).toEqual([]);
    expect(result.uncertain).toEqual([]);
  });

  it('does not report a transfer when only one of two error tests moves away', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.err1',
          attachedResourceId: 'model.analytics.users',
          columnName: 'email',
          testKind: 'unique',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.err2',
          attachedResourceId: 'model.analytics.users',
          columnName: 'email',
          testKind: 'unique',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn1',
          attachedResourceId: 'model.analytics.users',
          columnName: 'email',
          testKind: 'unique',
          severity: 'warn',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.err1',
          attachedResourceId: 'model.analytics.users',
          columnName: 'backup_email',
          testKind: 'unique',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.err2',
          attachedResourceId: 'model.analytics.users',
          columnName: 'email',
          testKind: 'unique',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn1',
          attachedResourceId: 'model.analytics.users',
          columnName: 'email',
          testKind: 'unique',
          severity: 'warn',
        }),
      ]),
    );

    expect(result.transfers).toEqual([]);
    expect(result.uncertain).toEqual([]);
  });

  it('treats a renamed equivalent replacement as retained coverage', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.old_err',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'order_id',
          testKind: 'not_null',
          severity: 'error',
          failureConditionDigest: 'sha256:eq1',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn1',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'order_id',
          testKind: 'not_null',
          severity: 'warn',
          failureConditionDigest: 'sha256:eq1',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.new_err',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'order_id',
          testKind: 'not_null',
          severity: 'error',
          failureConditionDigest: 'sha256:eq1',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn1',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'order_id',
          testKind: 'not_null',
          severity: 'warn',
          failureConditionDigest: 'sha256:eq1',
        }),
      ]),
    );

    expect(result.transfers).toEqual([]);
    expect(result.uncertain).toEqual([]);
  });

  it('ignores an unrelated warning of a different test kind or column', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.err_not_null',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn_unique',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'unique',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn_other_col',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'region',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.err_not_null',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'state',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn_unique',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'unique',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.warn_other_col',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'region',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
    );

    expect(result.transfers).toEqual([]);
    expect(result.uncertain).toEqual([]);
  });

  it('keeps identical column names on different models strictly separated', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.orders_status_err',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.orders_status_warn',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.invoices_status_err',
          attachedResourceId: 'model.analytics.invoices',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.invoices_status_warn',
          attachedResourceId: 'model.analytics.invoices',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.orders_status_err',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'state',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.orders_status_warn',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.invoices_status_err',
          attachedResourceId: 'model.analytics.invoices',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.invoices_status_warn',
          attachedResourceId: 'model.analytics.invoices',
          columnName: 'status',
          testKind: 'not_null',
          severity: 'warn',
        }),
      ]),
    );

    expect(result.transfers).toEqual([
      {
        modelId: 'model.analytics.orders',
        columnName: 'status',
        testKind: 'not_null',
        lostErrorTestIds: ['test.analytics.orders_status_err'],
        remainingWarnTestIds: ['test.analytics.orders_status_warn'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.uncertain).toEqual([]);
  });

  it('treats custom failure conditions without comparable identities as uncertain', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.custom_err',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'amount',
          testKind: 'custom',
          severity: 'error',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.custom_warn',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'amount',
          testKind: 'custom',
          severity: 'warn',
        }),
      ]),
    );

    expect(result.transfers).toEqual([]);
    expect(result.uncertain).toEqual([
      {
        reason: 'missing-failure-condition-identity',
        testId: 'test.analytics.custom_err',
        modelId: 'model.analytics.orders',
        columnName: 'amount',
        testKind: 'custom',
        side: 'base',
        evidenceLevel: 'model_inferred',
      },
      {
        reason: 'missing-failure-condition-identity',
        testId: 'test.analytics.custom_warn',
        modelId: 'model.analytics.orders',
        columnName: 'amount',
        testKind: 'custom',
        side: 'head',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats incomplete base or head inventories as uncertain without emitting transfers', () => {
    const baseErr = inventory([
      testRecord({
        uniqueId: 'test.analytics.err1',
        attachedResourceId: 'model.analytics.orders',
        columnName: 'status',
        testKind: 'not_null',
        severity: 'error',
      }),
    ]);
    const headWarn = inventory([
      testRecord({
        uniqueId: 'test.analytics.warn1',
        attachedResourceId: 'model.analytics.orders',
        columnName: 'status',
        testKind: 'not_null',
        severity: 'warn',
      }),
    ]);

    expect(compare({ ...baseErr, complete: false }, headWarn)).toEqual({
      validatorVersion: DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION,
      evidenceLevel: 'model_inferred',
      transfers: [],
      uncertain: [{ reason: 'incomplete-base-inventory', evidenceLevel: 'model_inferred' }],
    });
    expect(compare(baseErr, { ...headWarn, complete: false })).toEqual({
      validatorVersion: DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION,
      evidenceLevel: 'model_inferred',
      transfers: [],
      uncertain: [{ reason: 'incomplete-head-inventory', evidenceLevel: 'model_inferred' }],
    });
  });

  it('treats unresolved configuration as uncertain and ignores non-column tests during grouping', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.table_level',
          attachedResourceId: 'model.analytics.orders',
          testKind: 'custom',
          configState: 'unresolved',
          severity: undefined,
        }),
        testRecord({
          uniqueId: 'test.analytics.col_err',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'region',
          testKind: 'not_null',
          severity: 'error',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.col_err',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'region',
          testKind: 'not_null',
          configState: 'unresolved',
          severity: undefined,
        }),
      ]),
    );

    expect(result.transfers).toEqual([]);
    expect(result.uncertain).toEqual([
      {
        reason: 'unresolved-configuration',
        testId: 'test.analytics.col_err',
        modelId: 'model.analytics.orders',
        columnName: 'region',
        testKind: 'not_null',
        side: 'head',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects duplicate ids, invalid SQL-like strings, bad config states, unsupported severities, and over-limit inventories', () => {
    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.dup',
            attachedResourceId: 'model.analytics.orders',
            testKind: 'not_null',
          }),
          testRecord({
            uniqueId: 'test.analytics.dup',
            attachedResourceId: 'model.analytics.orders',
            testKind: 'not_null',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/duplicate dbt test uniqueId/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'select * from orders',
            attachedResourceId: 'model.analytics.orders',
            testKind: 'not_null',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.bad_kind',
            attachedResourceId: 'model.analytics.orders',
            testKind: 'not null',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid testKind/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.bad_digest',
            attachedResourceId: 'model.analytics.orders',
            testKind: 'custom',
            failureConditionDigest: 'where total < 0',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid failureConditionDigest/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.bad_sev',
            attachedResourceId: 'model.analytics.orders',
            testKind: 'not_null',
            severity: 'fatal',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/unsupported severity/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.unresolved_with_sev',
            attachedResourceId: 'model.analytics.orders',
            testKind: 'not_null',
            configState: 'unresolved',
            severity: 'error',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid/i);

    const tooMany = Array.from({ length: 5001 }, (_, index) =>
      testRecord({
        uniqueId: `test.analytics.t.${index}`,
        attachedResourceId: 'model.analytics.orders',
        testKind: 'not_null',
      }),
    );
    expect(() => compare(inventory(tooMany), inventory([]))).toThrow(/limit/i);
  });

  it('sorts transfers deterministically regardless of input order', () => {
    const base = inventory([
      testRecord({
        uniqueId: 'test.analytics.z.err',
        attachedResourceId: 'model.analytics.b',
        columnName: 'status',
        testKind: 'not_null',
        severity: 'error',
      }),
      testRecord({
        uniqueId: 'test.analytics.a.err',
        attachedResourceId: 'model.analytics.a',
        columnName: 'email',
        testKind: 'unique',
        severity: 'error',
      }),
    ]);
    const head = inventory([
      testRecord({
        uniqueId: 'test.analytics.a.warn',
        attachedResourceId: 'model.analytics.a',
        columnName: 'email',
        testKind: 'unique',
        severity: 'warn',
      }),
      testRecord({
        uniqueId: 'test.analytics.z.warn',
        attachedResourceId: 'model.analytics.b',
        columnName: 'status',
        testKind: 'not_null',
        severity: 'warn',
      }),
    ]);
    expect(compare(base, head).transfers.map((item) => item.modelId)).toEqual([
      'model.analytics.a',
      'model.analytics.b',
    ]);
  });
});

describe('dbt test error coverage transfer corpus', () => {
  it('scores independent labels for local precision and recall while tracking uncertainty separately', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);

    const scoredExpected: TransferLabel[] = [];
    const scoredActual: TransferLabel[] = [];
    let uncertainCaseCount = 0;

    for (const item of corpus.cases) {
      const result = compare(item.base, item.head);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(
        result.transfers.every(({ evidenceLevel }) => evidenceLevel === 'model_inferred'),
        item.id,
      ).toBe(true);
      expect(
        result.uncertain.every(({ evidenceLevel }) => evidenceLevel === 'model_inferred'),
        item.id,
      ).toBe(true);
      expect(JSON.stringify(result), item.id).not.toMatch(/\bselect\b/i);

      const actual: TransferLabel[] = result.transfers.map(({ modelId, columnName, testKind }) => ({
        modelId,
        columnName,
        testKind,
      }));

      if (item.uncertain) {
        uncertainCaseCount += 1;
        expect(actual, item.id).toEqual([]);
        expect(
          result.uncertain.map(({ evidenceLevel: _ignored, ...rest }) => rest),
          item.id,
        ).toEqual(item.uncertain);
        continue;
      }

      expect(result.uncertain, item.id).toEqual([]);
      expect(score(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });
      scoredExpected.push(...item.expected);
      scoredActual.push(...actual);
    }

    expect(uncertainCaseCount).toBe(4);
    expect(score(scoredExpected, scoredActual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a mismatched label as both one false positive and one false negative', () => {
    const expected: TransferLabel[] = [
      { modelId: 'model.analytics.orders', columnName: 'status', testKind: 'not_null' },
    ];
    const actual: TransferLabel[] = [
      { modelId: 'model.analytics.orders', columnName: 'state', testKind: 'not_null' },
    ];
    expect(score(expected, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
