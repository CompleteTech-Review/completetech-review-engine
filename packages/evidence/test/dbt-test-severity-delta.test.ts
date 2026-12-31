import { describe, expect, it } from 'vitest';
import {
  DBT_TEST_SEVERITY_DELTA_VERSION,
  compareDbtTestSeverityDelta,
  type DbtTestSeverityInventory,
  type DbtTestSeverityRecord,
} from '../src/dbt-test-severity-delta.js';

const testRecord = (
  overrides: Partial<DbtTestSeverityRecord> &
    Pick<DbtTestSeverityRecord, 'uniqueId' | 'attachedResourceId'>,
): DbtTestSeverityRecord => ({
  configState: 'resolved',
  severity: 'error',
  ...overrides,
});

const inventory = (
  tests: readonly DbtTestSeverityRecord[],
  complete = true,
): DbtTestSeverityInventory => ({ complete, tests });

const compare = (base: DbtTestSeverityInventory, head: DbtTestSeverityInventory) =>
  compareDbtTestSeverityDelta({ base, head });

describe('dbt test severity delta', () => {
  it('detects a downgraded accepted-values test with precise model and test attribution', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.accepted_values_orders_status__open__closed.a1b2c3d4',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          severity: 'error',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.accepted_values_orders_status__open__closed.a1b2c3d4',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          severity: 'warn',
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: DBT_TEST_SEVERITY_DELTA_VERSION,
      evidenceLevel: 'model_inferred',
      downgrades: [
        {
          testId: 'test.analytics.accepted_values_orders_status__open__closed.a1b2c3d4',
          modelId: 'model.analytics.orders',
          columnName: 'status',
          baseSeverity: 'error',
          headSeverity: 'warn',
          evidenceLevel: 'model_inferred',
        },
      ],
      uncomparable: [],
    });
  });

  it('ignores unchanged, strengthened, removed and added tests', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.unchanged_error.1',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.unchanged_warn.2',
          attachedResourceId: 'model.analytics.orders',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.strengthened.3',
          attachedResourceId: 'model.analytics.orders',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.removed.4',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.unchanged_error.1',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.unchanged_warn.2',
          attachedResourceId: 'model.analytics.orders',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.strengthened.3',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.added.5',
          attachedResourceId: 'model.analytics.orders',
          severity: 'warn',
        }),
      ]),
    );

    expect(result.downgrades).toEqual([]);
    expect(result.uncomparable).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('normalizes supported severity names case-insensitively and rejects unsupported values', () => {
    const downgraded = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.case_norm.1',
          attachedResourceId: 'model.analytics.orders',
          severity: 'ERROR',
        }),
        testRecord({
          uniqueId: 'test.analytics.case_same.2',
          attachedResourceId: 'model.analytics.orders',
          severity: ' Error ',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.case_norm.1',
          attachedResourceId: 'model.analytics.orders',
          severity: ' WaRn ',
        }),
        testRecord({
          uniqueId: 'test.analytics.case_same.2',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
      ]),
    );

    expect(downgraded.downgrades).toEqual([
      {
        testId: 'test.analytics.case_norm.1',
        modelId: 'model.analytics.orders',
        baseSeverity: 'error',
        headSeverity: 'warn',
        evidenceLevel: 'model_inferred',
      },
    ]);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.bad_sev.1',
            attachedResourceId: 'model.analytics.orders',
            severity: 'fatal',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/unsupported severity/i);
  });

  it('treats a test moved to another model or column as uncomparable instead of a downgrade', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.moved_model.1',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.moved_col.2',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'status',
          severity: 'error',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.moved_model.1',
          attachedResourceId: 'model.analytics.order_items',
          severity: 'warn',
        }),
        testRecord({
          uniqueId: 'test.analytics.moved_col.2',
          attachedResourceId: 'model.analytics.orders',
          columnName: 'state',
          severity: 'warn',
        }),
      ]),
    );

    expect(result.downgrades).toEqual([]);
    expect(result.uncomparable).toEqual([
      {
        reason: 'attachment-changed',
        testId: 'test.analytics.moved_col.2',
        modelId: 'model.analytics.orders',
        headModelId: 'model.analytics.orders',
        columnName: 'status',
        headColumnName: 'state',
        evidenceLevel: 'model_inferred',
      },
      {
        reason: 'attachment-changed',
        testId: 'test.analytics.moved_model.1',
        modelId: 'model.analytics.orders',
        headModelId: 'model.analytics.order_items',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps unresolved configuration and changed custom failure conditions separate from definite downgrades', () => {
    const result = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.unresolved_head.1',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
        testRecord({
          uniqueId: 'test.analytics.unresolved_both.2',
          attachedResourceId: 'model.analytics.orders',
          configState: 'unresolved',
          severity: undefined,
        }),
        testRecord({
          uniqueId: 'test.analytics.changed_cond.3',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
          failureConditionDigest: 'sha256:aaa111',
        }),
        testRecord({
          uniqueId: 'test.analytics.same_cond.4',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
          failureConditionDigest: 'sha256:bbb222',
        }),
      ]),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.unresolved_head.1',
          attachedResourceId: 'model.analytics.orders',
          configState: 'unresolved',
          severity: undefined,
        }),
        testRecord({
          uniqueId: 'test.analytics.unresolved_both.2',
          attachedResourceId: 'model.analytics.orders',
          configState: 'unresolved',
          severity: undefined,
        }),
        testRecord({
          uniqueId: 'test.analytics.changed_cond.3',
          attachedResourceId: 'model.analytics.orders',
          severity: 'warn',
          failureConditionDigest: 'sha256:ccc333',
        }),
        testRecord({
          uniqueId: 'test.analytics.same_cond.4',
          attachedResourceId: 'model.analytics.orders',
          severity: 'warn',
          failureConditionDigest: 'sha256:bbb222',
        }),
      ]),
    );

    expect(result.downgrades).toEqual([
      {
        testId: 'test.analytics.same_cond.4',
        modelId: 'model.analytics.orders',
        baseSeverity: 'error',
        headSeverity: 'warn',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.uncomparable).toEqual([
      {
        reason: 'failure-condition-changed',
        testId: 'test.analytics.changed_cond.3',
        modelId: 'model.analytics.orders',
        baseSeverity: 'error',
        headSeverity: 'warn',
        evidenceLevel: 'model_inferred',
      },
      {
        reason: 'unresolved-configuration',
        testId: 'test.analytics.unresolved_both.2',
        modelId: 'model.analytics.orders',
        side: 'base',
        evidenceLevel: 'model_inferred',
      },
      {
        reason: 'unresolved-configuration',
        testId: 'test.analytics.unresolved_both.2',
        modelId: 'model.analytics.orders',
        side: 'head',
        evidenceLevel: 'model_inferred',
      },
      {
        reason: 'unresolved-configuration',
        testId: 'test.analytics.unresolved_head.1',
        modelId: 'model.analytics.orders',
        side: 'head',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects duplicate test identifiers in either inventory', () => {
    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.dup.1',
            attachedResourceId: 'model.analytics.orders',
          }),
          testRecord({
            uniqueId: 'test.analytics.dup.1',
            attachedResourceId: 'model.analytics.orders',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/duplicate dbt test uniqueId/i);

    expect(() =>
      compare(
        inventory([]),
        inventory([
          testRecord({
            uniqueId: 'test.analytics.dup.2',
            attachedResourceId: 'model.analytics.orders',
          }),
          testRecord({
            uniqueId: 'test.analytics.dup.2',
            attachedResourceId: 'model.analytics.orders',
          }),
        ]),
      ),
    ).toThrow(/duplicate dbt test uniqueId/i);
  });

  it('withholds downgrades when base or head inventory is incomplete', () => {
    const incompleteBase = compare(
      inventory(
        [
          testRecord({
            uniqueId: 'test.analytics.t.1',
            attachedResourceId: 'model.analytics.orders',
            severity: 'error',
          }),
        ],
        false,
      ),
      inventory([
        testRecord({
          uniqueId: 'test.analytics.t.1',
          attachedResourceId: 'model.analytics.orders',
          severity: 'warn',
        }),
      ]),
    );
    expect(incompleteBase.downgrades).toEqual([]);
    expect(incompleteBase.uncomparable).toEqual([
      { reason: 'incomplete-base-inventory', evidenceLevel: 'model_inferred' },
    ]);

    const incompleteHead = compare(
      inventory([
        testRecord({
          uniqueId: 'test.analytics.t.1',
          attachedResourceId: 'model.analytics.orders',
          severity: 'error',
        }),
      ]),
      inventory(
        [
          testRecord({
            uniqueId: 'test.analytics.t.1',
            attachedResourceId: 'model.analytics.orders',
            severity: 'warn',
          }),
        ],
        false,
      ),
    );
    expect(incompleteHead.downgrades).toEqual([]);
    expect(incompleteHead.uncomparable).toEqual([
      { reason: 'incomplete-head-inventory', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('rejects raw SQL-like strings, invalid configuration states, and over-limit inventories', () => {
    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'select * from orders',
            attachedResourceId: 'model.analytics.orders',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.t.1',
            attachedResourceId: 'model.analytics.orders',
            failureConditionDigest: 'select count(*) > 0 from orders',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.t.1',
            attachedResourceId: 'model.analytics.orders',
            configState: 'unresolved',
            severity: 'error',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid/i);

    expect(() =>
      compare(
        inventory([
          testRecord({
            uniqueId: 'test.analytics.t.1',
            attachedResourceId: 'model.analytics.orders',
            configState: 'resolved',
            severity: undefined,
          }),
        ]),
        inventory([]),
      ),
    ).toThrow(/invalid/i);

    const tooMany = Array.from({ length: 5001 }, (_, index) =>
      testRecord({
        uniqueId: `test.analytics.t.${index}`,
        attachedResourceId: 'model.analytics.orders',
      }),
    );
    expect(() => compare(inventory(tooMany), inventory([]))).toThrow(/limit/i);
  });

  it('sorts downgrades and uncomparable entries deterministically regardless of input order', () => {
    const base = inventory([
      testRecord({
        uniqueId: 'test.analytics.z.2',
        attachedResourceId: 'model.analytics.b',
        severity: 'error',
      }),
      testRecord({
        uniqueId: 'test.analytics.a.1',
        attachedResourceId: 'model.analytics.a',
        severity: 'error',
      }),
    ]);
    const head = inventory([
      testRecord({
        uniqueId: 'test.analytics.a.1',
        attachedResourceId: 'model.analytics.a',
        severity: 'warn',
      }),
      testRecord({
        uniqueId: 'test.analytics.z.2',
        attachedResourceId: 'model.analytics.b',
        severity: 'warn',
      }),
    ]);
    expect(compare(base, head).downgrades.map((item) => item.testId)).toEqual([
      'test.analytics.a.1',
      'test.analytics.z.2',
    ]);
  });
});
