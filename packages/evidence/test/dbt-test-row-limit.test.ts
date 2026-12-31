import { describe, expect, it } from 'vitest';
import {
  compareDbtTestRowLimits,
  DBT_TEST_ROW_LIMIT_VERSION,
  type DbtTestFailureCalculation,
  type DbtTestRowLimit,
  type DbtTestRowLimitNode,
} from '../src/dbt-test-row-limit.js';

const model = (unique_id: string, nodes: string[] = []): DbtTestRowLimitNode => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});

const source = (unique_id: string) => ({ unique_id });

const testNode = (
  unique_id: string,
  opts: {
    nodes?: string[];
    limit?: DbtTestRowLimit;
    failure_calc?: DbtTestFailureCalculation;
  } = {},
): DbtTestRowLimitNode => ({
  unique_id,
  resource_type: 'test',
  ...(opts.nodes === undefined ? {} : { depends_on: { nodes: opts.nodes } }),
  ...(opts.limit === undefined ? {} : { limit: opts.limit }),
  ...(opts.failure_calc === undefined ? {} : { failure_calc: opts.failure_calc }),
});

const manifest = (nodes: DbtTestRowLimitNode[], sources: { unique_id: string }[] = []) => ({
  nodes,
  sources,
});

const compare = (
  before: ReturnType<typeof manifest>,
  after: ReturnType<typeof manifest>,
  classifiedModelIds: string[],
) => compareDbtTestRowLimits({ before, after, classifiedModelIds });

describe('dbt test row limit comparison', () => {
  it('flags a retained test when a new cap makes a previously reachable failure impossible', () => {
    const before = manifest([
      model('model.pkg.orders'),
      testNode('test.pkg.orders_dups', {
        nodes: ['model.pkg.orders'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
    ]);
    const after = manifest([
      model('model.pkg.orders'),
      testNode('test.pkg.orders_dups', {
        nodes: ['model.pkg.orders'],
        limit: { state: 'limited', max_rows: 4 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
    ]);

    const result = compare(before, after, ['model.pkg.orders']);

    expect(result.validatorVersion).toBe(DBT_TEST_ROW_LIMIT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([
      {
        code: 'row-limit-prevents-failure',
        model_id: 'model.pkg.orders',
        test_id: 'test.pkg.orders_dups',
        comparator: '>=',
        threshold: 5,
        cap: 4,
        previous_limit: { state: 'unlimited' },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles strict versus inclusive equality boundaries accurately', () => {
    const before = manifest([
      model('model.pkg.users'),
      testNode('test.pkg.gt_blocked', {
        nodes: ['model.pkg.users'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 5 },
      }),
      testNode('test.pkg.gte_reachable', {
        nodes: ['model.pkg.users'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.eq_reachable', {
        nodes: ['model.pkg.users'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '=', threshold: 5 },
      }),
      testNode('test.pkg.eq_blocked', {
        nodes: ['model.pkg.users'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '=', threshold: 6 },
      }),
    ]);
    const after = manifest([
      model('model.pkg.users'),
      testNode('test.pkg.gt_blocked', {
        nodes: ['model.pkg.users'],
        limit: { state: 'limited', max_rows: 5 },
        failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 5 },
      }),
      testNode('test.pkg.gte_reachable', {
        nodes: ['model.pkg.users'],
        limit: { state: 'limited', max_rows: 5 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.eq_reachable', {
        nodes: ['model.pkg.users'],
        limit: { state: 'limited', max_rows: 5 },
        failure_calc: { kind: 'returned_row_count', comparator: '=', threshold: 5 },
      }),
      testNode('test.pkg.eq_blocked', {
        nodes: ['model.pkg.users'],
        limit: { state: 'limited', max_rows: 5 },
        failure_calc: { kind: 'returned_row_count', comparator: '=', threshold: 6 },
      }),
    ]);

    const result = compare(before, after, ['model.pkg.users']);

    expect(result.findings.map((f) => f.test_id)).toEqual([
      'test.pkg.eq_blocked',
      'test.pkg.gt_blocked',
    ]);
    expect(result.findings).toEqual([
      {
        code: 'row-limit-prevents-failure',
        model_id: 'model.pkg.users',
        test_id: 'test.pkg.eq_blocked',
        comparator: '=',
        threshold: 6,
        cap: 5,
        previous_limit: { state: 'unlimited' },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'row-limit-prevents-failure',
        model_id: 'model.pkg.users',
        test_id: 'test.pkg.gt_blocked',
        comparator: '>',
        threshold: 5,
        cap: 5,
        previous_limit: { state: 'unlimited' },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('catches limit 0 blocking default != 0 failure checks and ignores cap 1', () => {
    const before = manifest([
      model('model.pkg.payments'),
      testNode('test.pkg.zero_cap', {
        nodes: ['model.pkg.payments'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '!=', threshold: 0 },
      }),
      testNode('test.pkg.one_cap', {
        nodes: ['model.pkg.payments'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '!=', threshold: 0 },
      }),
    ]);
    const after = manifest([
      model('model.pkg.payments'),
      testNode('test.pkg.zero_cap', {
        nodes: ['model.pkg.payments'],
        limit: { state: 'limited', max_rows: 0 },
        failure_calc: { kind: 'returned_row_count', comparator: '!=', threshold: 0 },
      }),
      testNode('test.pkg.one_cap', {
        nodes: ['model.pkg.payments'],
        limit: { state: 'limited', max_rows: 1 },
        failure_calc: { kind: 'returned_row_count', comparator: '!=', threshold: 0 },
      }),
    ]);

    const result = compare(before, after, ['model.pkg.payments']);

    expect(result.findings).toEqual([
      {
        code: 'row-limit-prevents-failure',
        model_id: 'model.pkg.payments',
        test_id: 'test.pkg.zero_cap',
        comparator: '!=',
        threshold: 0,
        cap: 0,
        previous_limit: { state: 'unlimited' },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not flag removal of a cap, a still-reachable threshold, or an already-impossible test', () => {
    const before = manifest([
      model('model.pkg.invoices'),
      testNode('test.pkg.cap_removed', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'limited', max_rows: 2 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.still_reachable', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.already_impossible', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'limited', max_rows: 3 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.lt_still_reachable', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '<', threshold: 5 },
      }),
    ]);
    const after = manifest([
      model('model.pkg.invoices'),
      testNode('test.pkg.cap_removed', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.still_reachable', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'limited', max_rows: 10 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.already_impossible', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'limited', max_rows: 2 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.lt_still_reachable', {
        nodes: ['model.pkg.invoices'],
        limit: { state: 'limited', max_rows: 1 },
        failure_calc: { kind: 'returned_row_count', comparator: '<', threshold: 5 },
      }),
    ]);

    const result = compare(before, after, ['model.pkg.invoices']);

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores unrelated models, removed models, and non-retained tests', () => {
    const before = manifest([
      model('model.pkg.classified'),
      model('model.pkg.unrelated'),
      model('model.pkg.removed'),
      testNode('test.pkg.unrelated_test', {
        nodes: ['model.pkg.unrelated'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 5 },
      }),
      testNode('test.pkg.removed_model_test', {
        nodes: ['model.pkg.removed'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 5 },
      }),
      testNode('test.pkg.dropped_test', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 5 },
      }),
    ]);
    const after = manifest([
      model('model.pkg.classified'),
      model('model.pkg.unrelated'),
      testNode('test.pkg.unrelated_test', {
        nodes: ['model.pkg.unrelated'],
        limit: { state: 'limited', max_rows: 1 },
        failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 5 },
      }),
      testNode('test.pkg.new_test', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'limited', max_rows: 1 },
        failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 5 },
      }),
    ]);

    const result = compare(before, after, ['model.pkg.classified', 'model.pkg.removed']);

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps custom calculations, unknown limits, missing dependencies, and ambiguous predicates inconclusive', () => {
    const before = manifest([
      model('model.pkg.classified'),
      testNode('test.pkg.custom_calc', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'custom' },
      }),
      testNode('test.pkg.unknown_limit', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'unknown' },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.ambiguous', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'ambiguous' },
      }),
      testNode('test.pkg.missing_deps', {
        limit: { state: 'unlimited' },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
    ]);
    const after = manifest([
      model('model.pkg.classified'),
      testNode('test.pkg.custom_calc', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'limited', max_rows: 0 },
        failure_calc: { kind: 'custom' },
      }),
      testNode('test.pkg.unknown_limit', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'limited', max_rows: 0 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
      testNode('test.pkg.ambiguous', {
        nodes: ['model.pkg.classified'],
        limit: { state: 'limited', max_rows: 0 },
        failure_calc: { kind: 'ambiguous' },
      }),
      testNode('test.pkg.missing_deps', {
        limit: { state: 'limited', max_rows: 0 },
        failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 5 },
      }),
    ]);

    const result = compare(before, after, ['model.pkg.classified']);

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      side: 'before',
      code: 'custom-failure-calculation',
      model_id: 'model.pkg.classified',
      test_id: 'test.pkg.custom_calc',
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics).toContainEqual({
      side: 'before',
      code: 'unknown-limit',
      model_id: 'model.pkg.classified',
      test_id: 'test.pkg.unknown_limit',
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics).toContainEqual({
      side: 'before',
      code: 'ambiguous-predicate',
      model_id: 'model.pkg.classified',
      test_id: 'test.pkg.ambiguous',
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics).toContainEqual({
      side: 'before',
      code: 'missing-dependency-evidence',
      model_id: 'model.pkg.classified',
      test_id: 'test.pkg.missing_deps',
      evidenceLevel: 'model_inferred',
    });
  });

  it('supports tests referencing declared sources alongside a classified model', () => {
    const before = manifest(
      [
        model('model.pkg.orders'),
        testNode('test.pkg.orders_rel', {
          nodes: ['model.pkg.orders', 'source.pkg.raw.orders'],
          limit: { state: 'unlimited' },
          failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 2 },
        }),
      ],
      [source('source.pkg.raw.orders')],
    );
    const after = manifest(
      [
        model('model.pkg.orders'),
        testNode('test.pkg.orders_rel', {
          nodes: ['model.pkg.orders', 'source.pkg.raw.orders'],
          limit: { state: 'limited', max_rows: 2 },
          failure_calc: { kind: 'returned_row_count', comparator: '>', threshold: 2 },
        }),
      ],
      [source('source.pkg.raw.orders')],
    );

    const result = compare(before, after, ['model.pkg.orders']);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.test_id).toBe('test.pkg.orders_rel');
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects invalid limits, thresholds, duplicate IDs, and malformed inputs', () => {
    expect(() =>
      compare(
        manifest([
          model('model.pkg.a'),
          testNode('test.pkg.t', {
            nodes: ['model.pkg.a'],
            limit: { state: 'limited', max_rows: -1 },
            failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 1 },
          }),
        ]),
        manifest([model('model.pkg.a')]),
        ['model.pkg.a'],
      ),
    ).toThrow('invalid dbt test row limit input');

    expect(() =>
      compare(
        manifest([
          model('model.pkg.a'),
          testNode('test.pkg.t', {
            nodes: ['model.pkg.a'],
            limit: { state: 'unlimited' },
            failure_calc: { kind: 'returned_row_count', comparator: '>=', threshold: 1.5 },
          }),
        ]),
        manifest([model('model.pkg.a')]),
        ['model.pkg.a'],
      ),
    ).toThrow('invalid dbt test row limit input');

    expect(() =>
      compare(manifest([model('model.pkg.a')]), manifest([]), ['model.pkg.a', 'model.pkg.a']),
    ).toThrow('invalid dbt test row limit input');
  });
});
