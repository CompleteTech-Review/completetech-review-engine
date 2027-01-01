import { describe, expect, it } from 'vitest';
import {
  compareDbtUnitInputColumnDrift,
  DBT_UNIT_INPUT_COLUMN_DRIFT_VERSION,
  type DbtUnitInputColumnSnapshot,
  type DbtUnitInputReference,
} from '../src/dbt-unit-input-column-drift.js';

const modelRef = (
  project: string,
  name: string,
  version?: string | number | null,
): DbtUnitInputReference =>
  version === undefined
    ? { kind: 'model', project, name }
    : { kind: 'model', project, name, version };

const sourceRef = (project: string, sourceName: string, name: string): DbtUnitInputReference => ({
  kind: 'source',
  project,
  sourceName,
  name,
});

describe('compareDbtUnitInputColumnDrift', () => {
  it('detects a renamed upstream column with test, input, and row attribution without row values', () => {
    const ref = modelRef('analytics', 'stg_orders');
    const secretValue = 'SENSITIVE-ROW-TOKEN-991';
    const base: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_orders_total',
          inputs: [
            {
              input: "ref('stg_orders')",
              reference: ref,
              format: 'rows',
              rows: [
                { order_id: 101, gross_amount: secretValue },
                { order_id: 102, status: 'paid' },
                { order_id: 103, gross_amount: 'another-secret-value' },
              ],
            },
          ],
        },
      ],
      contracts: [
        {
          reference: ref,
          complete: true,
          columns: ['order_id', 'gross_amount', 'status'],
        },
      ],
    };
    const head: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_orders_total',
          inputs: [
            {
              input: "ref('stg_orders')",
              reference: ref,
              format: 'rows',
              rows: [
                { order_id: 101, gross_amount: secretValue },
                { order_id: 102, status: 'paid' },
                { order_id: 103, gross_amount: 'another-secret-value' },
              ],
            },
          ],
        },
      ],
      contracts: [
        {
          reference: ref,
          complete: true,
          columns: ['order_id', 'gross_amount_cents', 'status'],
        },
      ],
    };

    const result = compareDbtUnitInputColumnDrift({ base, head });

    expect(result.validatorVersion).toBe(DBT_UNIT_INPUT_COLUMN_DRIFT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('ok');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'unit-input-column-removed',
        project: 'analytics',
        testName: 'test_orders_total',
        input: "ref('stg_orders')",
        rowIndex: 0,
        column: 'gross_amount',
        reference: ref,
        referenceId: 'model.analytics.stg_orders',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unit-input-column-removed',
        project: 'analytics',
        testName: 'test_orders_total',
        input: "ref('stg_orders')",
        rowIndex: 2,
        column: 'gross_amount',
        reference: ref,
        referenceId: 'model.analytics.stg_orders',
        evidenceLevel: 'model_inferred',
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretValue);
    expect(serialized).not.toContain('another-secret-value');
    expect(serialized).not.toContain('101');
  });

  it('does not allow the same column in another input to mask drift', () => {
    const ordersRef = sourceRef('analytics', 'raw', 'orders');
    const refundsRef = sourceRef('analytics', 'raw', 'refunds');
    const base: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_net_revenue',
          inputs: [
            {
              input: "source('raw', 'orders')",
              reference: ordersRef,
              format: 'rows',
              rows: [{ id: 1, currency: 'USD' }],
            },
            {
              input: "source('raw', 'refunds')",
              reference: refundsRef,
              format: 'rows',
              rows: [{ id: 2, currency: 'USD' }],
            },
          ],
        },
      ],
      contracts: [
        { reference: ordersRef, complete: true, columns: ['id', 'currency'] },
        { reference: refundsRef, complete: true, columns: ['id', 'currency'] },
      ],
    };
    const head: DbtUnitInputColumnSnapshot = {
      unitTests: base.unitTests,
      contracts: [
        { reference: ordersRef, complete: true, columns: ['id', 'currency_code'] },
        { reference: refundsRef, complete: true, columns: ['id', 'currency'] },
      ],
    };

    const result = compareDbtUnitInputColumnDrift({ base, head });

    expect(result.status).toBe('ok');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'unit-input-column-removed',
        project: 'analytics',
        testName: 'test_net_revenue',
        input: "source('raw', 'orders')",
        rowIndex: 0,
        column: 'currency',
        reference: ordersRef,
        referenceId: 'source.analytics.raw.orders',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores sparse fixtures that intentionally omit removed columns', () => {
    const ref = modelRef('analytics', 'stg_customers');
    const snapshot = (columns: readonly string[]): DbtUnitInputColumnSnapshot => ({
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_sparse_customers',
          inputs: [
            {
              input: "ref('stg_customers')",
              reference: ref,
              format: 'rows',
              rows: [{ customer_id: 7 }],
            },
          ],
        },
      ],
      contracts: [{ reference: ref, complete: true, columns }],
    });

    const result = compareDbtUnitInputColumnDrift({
      base: snapshot(['customer_id', 'legacy_tier', 'region']),
      head: snapshot(['customer_id', 'region']),
    });

    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles empty literal inputs without findings or diagnostics', () => {
    const ref = modelRef('analytics', 'stg_events');
    const snapshot = (columns: readonly string[]): DbtUnitInputColumnSnapshot => ({
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_empty_events',
          inputs: [
            {
              input: "ref('stg_events')",
              reference: ref,
              format: 'rows',
              rows: [],
            },
          ],
        },
      ],
      contracts: [{ reference: ref, complete: true, columns }],
    });

    const result = compareDbtUnitInputColumnDrift({
      base: snapshot(['event_id', 'payload']),
      head: snapshot(['event_id']),
    });

    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('resolves two versions of one model independently and respects project boundaries', () => {
    const v1Ref = modelRef('analytics', 'dim_orders', 1);
    const v2Ref = modelRef('analytics', 'dim_orders', 2);
    const otherProjectRef = modelRef('finance', 'dim_orders', 1);

    const base: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_orders_v1',
          inputs: [
            {
              input: "ref('dim_orders', v=1)",
              reference: v1Ref,
              format: 'rows',
              rows: [{ order_id: 1, legacy_flag: true }],
            },
          ],
        },
        {
          project: 'analytics',
          testName: 'test_orders_v2',
          inputs: [
            {
              input: "ref('dim_orders', v=2)",
              reference: v2Ref,
              format: 'rows',
              rows: [{ order_id: 1, legacy_flag: false }],
            },
          ],
        },
        {
          project: 'finance',
          testName: 'test_finance_orders_v1',
          inputs: [
            {
              input: "ref('dim_orders', v=1)",
              reference: otherProjectRef,
              format: 'rows',
              rows: [{ order_id: 1, legacy_flag: true }],
            },
          ],
        },
      ],
      contracts: [
        { reference: v1Ref, complete: true, columns: ['order_id', 'legacy_flag'] },
        { reference: v2Ref, complete: true, columns: ['order_id', 'legacy_flag'] },
        { reference: otherProjectRef, complete: true, columns: ['order_id', 'legacy_flag'] },
      ],
    };
    const head: DbtUnitInputColumnSnapshot = {
      unitTests: base.unitTests,
      contracts: [
        { reference: v1Ref, complete: true, columns: ['order_id'] },
        { reference: v2Ref, complete: true, columns: ['order_id', 'legacy_flag'] },
        { reference: otherProjectRef, complete: true, columns: ['order_id', 'legacy_flag'] },
      ],
    };

    const result = compareDbtUnitInputColumnDrift({ base, head });

    expect(result.status).toBe('ok');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toEqual({
      code: 'unit-input-column-removed',
      project: 'analytics',
      testName: 'test_orders_v1',
      input: "ref('dim_orders', v=1)",
      rowIndex: 0,
      column: 'legacy_flag',
      reference: v1Ref,
      referenceId: 'model.analytics.dim_orders.v1',
      evidenceLevel: 'model_inferred',
    });
  });

  it('marks unknown references, SQL fixtures, and incomplete contracts inconclusive', () => {
    const unknownRef = modelRef('analytics', 'missing_model');
    const sqlRef = modelRef('analytics', 'stg_sql');
    const incompleteHeadRef = modelRef('analytics', 'stg_partial_head');
    const incompleteBaseRef = modelRef('analytics', 'stg_partial_base');
    const driftRef = modelRef('analytics', 'stg_real_drift');

    const base: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_inconclusive_and_drift',
          inputs: [
            {
              input: "ref('missing_model')",
              reference: unknownRef,
              format: 'rows',
              rows: [{ id: 1 }],
            },
            {
              input: "ref('stg_sql')",
              reference: sqlRef,
              format: 'sql',
            },
            {
              input: "ref('stg_partial_head')",
              reference: incompleteHeadRef,
              format: 'rows',
              rows: [{ id: 1, dropped: 'x' }],
            },
            {
              input: "ref('stg_partial_base')",
              reference: incompleteBaseRef,
              format: 'rows',
              rows: [{ id: 1, maybe_in_base: 'y' }],
            },
            {
              input: "ref('stg_real_drift')",
              reference: driftRef,
              format: 'rows',
              rows: [{ id: 1, old_col: 'z' }],
            },
          ],
        },
      ],
      contracts: [
        { reference: sqlRef, complete: true, columns: ['id'] },
        { reference: incompleteHeadRef, complete: true, columns: ['id', 'dropped'] },
        { reference: incompleteBaseRef, complete: false, columns: ['id'] },
        { reference: driftRef, complete: true, columns: ['id', 'old_col'] },
      ],
    };
    const head: DbtUnitInputColumnSnapshot = {
      unitTests: base.unitTests,
      contracts: [
        { reference: sqlRef, complete: true, columns: ['id'] },
        { reference: incompleteHeadRef, complete: false, columns: ['id'] },
        { reference: incompleteBaseRef, complete: true, columns: ['id'] },
        { reference: driftRef, complete: true, columns: ['id'] },
      ],
    };

    const result = compareDbtUnitInputColumnDrift({ base, head });

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([
      {
        code: 'unit-input-column-removed',
        project: 'analytics',
        testName: 'test_inconclusive_and_drift',
        input: "ref('stg_real_drift')",
        rowIndex: 0,
        column: 'old_col',
        reference: driftRef,
        referenceId: 'model.analytics.stg_real_drift',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        {
          code: 'unknown-reference',
          project: 'analytics',
          testName: 'test_inconclusive_and_drift',
          input: "ref('missing_model')",
          referenceId: 'model.analytics.missing_model',
          side: 'base',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'unknown-reference',
          project: 'analytics',
          testName: 'test_inconclusive_and_drift',
          input: "ref('missing_model')",
          referenceId: 'model.analytics.missing_model',
          side: 'head',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'sql-fixture',
          project: 'analytics',
          testName: 'test_inconclusive_and_drift',
          input: "ref('stg_sql')",
          referenceId: 'model.analytics.stg_sql',
          side: 'head',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'incomplete-contract',
          project: 'analytics',
          testName: 'test_inconclusive_and_drift',
          input: "ref('stg_partial_head')",
          referenceId: 'model.analytics.stg_partial_head',
          side: 'head',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'incomplete-contract',
          project: 'analytics',
          testName: 'test_inconclusive_and_drift',
          input: "ref('stg_partial_base')",
          referenceId: 'model.analytics.stg_partial_base',
          side: 'base',
          evidenceLevel: 'model_inferred',
        },
      ]),
    );
  });

  it('ignores inputs that are not retained in head and keys that did not resolve in base', () => {
    const ref = modelRef('analytics', 'stg_orders');
    const base: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_removed',
          inputs: [
            {
              input: "ref('stg_orders')",
              reference: ref,
              format: 'rows',
              rows: [{ order_id: 1, old_col: 'a' }],
            },
          ],
        },
        {
          project: 'analytics',
          testName: 'test_retained_unknown_base_key',
          inputs: [
            {
              input: "ref('stg_orders')",
              reference: ref,
              format: 'rows',
              rows: [{ order_id: 1, never_existed: 'x' }],
            },
          ],
        },
      ],
      contracts: [{ reference: ref, complete: true, columns: ['order_id', 'old_col'] }],
    };
    const head: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_retained_unknown_base_key',
          inputs: [
            {
              input: "ref('stg_orders')",
              reference: ref,
              format: 'rows',
              rows: [{ order_id: 1, never_existed: 'x' }],
            },
          ],
        },
      ],
      contracts: [{ reference: ref, complete: true, columns: ['order_id'] }],
    };

    const result = compareDbtUnitInputColumnDrift({ base, head });

    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not treat unversioned refs as matching versioned model contracts', () => {
    const unversioned = modelRef('analytics', 'orders');
    const v1 = modelRef('analytics', 'orders', 1);
    const snapshot: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 'test_unversioned_orders',
          inputs: [
            {
              input: "ref('orders')",
              reference: unversioned,
              format: 'rows',
              rows: [{ order_id: 1 }],
            },
          ],
        },
      ],
      contracts: [{ reference: v1, complete: true, columns: ['order_id'] }],
    };

    const result = compareDbtUnitInputColumnDrift({ base: snapshot, head: snapshot });

    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.every((d) => d.code === 'unknown-reference')).toBe(true);
  });

  it('rejects malformed inputs, duplicate identities, and sql fixtures with rows', () => {
    const ref = modelRef('analytics', 'stg_orders');
    const valid: DbtUnitInputColumnSnapshot = {
      unitTests: [
        {
          project: 'analytics',
          testName: 't',
          inputs: [{ input: 'a', reference: ref, format: 'rows', rows: [{ id: 1 }] }],
        },
      ],
      contracts: [{ reference: ref, complete: true, columns: ['id'] }],
    };

    expect(() =>
      compareDbtUnitInputColumnDrift({
        base: {
          unitTests: [
            {
              project: 'analytics',
              testName: 't',
              inputs: [{ input: 'a', reference: ref, format: 'sql', rows: [{ id: 1 }] as never }],
            },
          ],
          contracts: [],
        },
        head: valid,
      }),
    ).toThrow(/invalid dbt unit input column drift input/i);

    expect(() =>
      compareDbtUnitInputColumnDrift({
        base: {
          unitTests: valid.unitTests,
          contracts: [
            { reference: ref, complete: true, columns: ['id'] },
            { reference: ref, complete: true, columns: ['id'] },
          ],
        },
        head: valid,
      }),
    ).toThrow(/invalid dbt unit input column drift input/i);

    expect(() =>
      compareDbtUnitInputColumnDrift({
        base: {
          unitTests: [
            {
              project: 'analytics',
              testName: 't',
              inputs: [{ input: 'a', reference: ref, format: 'rows', rows: [null as never] }],
            },
          ],
          contracts: [{ reference: ref, complete: true, columns: ['id'] }],
        },
        head: valid,
      }),
    ).toThrow(/invalid dbt unit input column drift input/i);
  });
});
