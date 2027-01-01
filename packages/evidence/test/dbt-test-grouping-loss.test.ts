import { describe, expect, it } from 'vitest';
import { compareDbtTestGroupingLoss } from '../src/dbt-test-grouping-loss.js';

const record = (
  testId: string,
  modelId = 'model.shop.orders',
  grouping: unknown = { state: 'columns', groupByColumns: ['region', 'day'] },
  overrides: Record<string, unknown> = {},
) => ({
  testId,
  modelId,
  kind: 'accepted_values',
  testedColumn: 'status',
  grouping,
  groupingSemanticsConfirmed: true,
  location: { file: 'models/orders.yml', line: 12 },
  ...overrides,
});
const inventory = (tests: unknown[], complete = true) => ({ complete, tests });
const compare = (base: unknown, head: unknown) =>
  compareDbtTestGroupingLoss({ base: base as never, head: head as never });

describe('dbt grouped test dimension loss', () => {
  it('normalizes reordered group keys and reports only removed dimensions on retained tests', () => {
    const result = compare(
      inventory([
        record('logical.status', 'model.shop.orders', {
          state: 'columns',
          groupByColumns: ['region', 'day'],
        }),
      ]),
      inventory([
        record('logical.status', 'model.shop.orders', {
          state: 'columns',
          groupByColumns: ['day', 'region'],
        }),
      ]),
    );
    expect(result.losses).toEqual([]);
  });

  it('reports complete grouping removal and the post-change test location', () => {
    const result = compare(
      inventory([record('logical.status')]),
      inventory([
        record(
          'logical.status',
          'model.shop.orders',
          { state: 'omitted' },
          { location: { file: 'models/orders.yml', line: 24 } },
        ),
      ]),
    );
    expect(result.losses).toEqual([
      {
        modelId: 'model.shop.orders',
        testId: 'logical.status',
        kind: 'accepted_values',
        testedColumn: 'status',
        lostDimensions: ['day', 'region'],
        testLocation: { file: 'models/orders.yml', line: 24 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('compares simultaneous model edits independently and ignores a different test on the same column', () => {
    const result = compare(
      inventory([
        record('logical.a', 'model.shop.a', { state: 'columns', groupByColumns: ['region'] }),
        record('logical.b', 'model.shop.b', { state: 'columns', groupByColumns: ['channel'] }),
        record(
          'logical.other-test',
          'model.shop.a',
          { state: 'columns', groupByColumns: ['region'] },
          { kind: 'not_null' },
        ),
      ]),
      inventory([
        record('logical.a', 'model.shop.a', { state: 'omitted' }),
        record('logical.b', 'model.shop.b', { state: 'omitted' }),
        record(
          'logical.other-test',
          'model.shop.a',
          { state: 'columns', groupByColumns: ['region'] },
          { kind: 'not_null' },
        ),
      ]),
    );
    expect(
      result.losses.map(({ modelId, testId, lostDimensions }) => ({
        modelId,
        testId,
        lostDimensions,
      })),
    ).toEqual([
      { modelId: 'model.shop.a', testId: 'logical.a', lostDimensions: ['region'] },
      { modelId: 'model.shop.b', testId: 'logical.b', lostDimensions: ['channel'] },
    ]);
  });

  it('does not treat an absent test in an incomplete inventory as removed or grouping-omitted', () => {
    const result = compare(inventory([record('logical.status')]), inventory([], false));
    expect(result.losses).toEqual([]);
    expect(result.uncomparable).toEqual([{ reason: 'incomplete-head-inventory' }]);
  });

  it('reports unsupported dynamic arguments and refuses unconfirmed grouping semantics', () => {
    const result = compare(
      inventory([record('logical.dynamic'), record('logical.unconfirmed')]),
      inventory([
        record('logical.dynamic', 'model.shop.orders', { state: 'unsupported' }),
        record(
          'logical.unconfirmed',
          'model.shop.orders',
          { state: 'omitted' },
          { groupingSemanticsConfirmed: false },
        ),
      ]),
    );
    expect(result.losses).toEqual([]);
    expect(result.uncomparable).toEqual([
      { modelId: 'model.shop.orders', testId: 'logical.dynamic', reason: 'unsupported-arguments' },
      {
        modelId: 'model.shop.orders',
        testId: 'logical.unconfirmed',
        reason: 'unconfirmed-grouping-semantics',
      },
    ]);
  });

  it('rejects duplicate and malformed identities', () => {
    expect(() => compare(inventory([record('same'), record('same')]), inventory([]))).toThrow(
      'invalid dbt test grouping inventory',
    );
    expect(() => compare(inventory([record('../private')]), inventory([]))).toThrow(
      'invalid dbt test grouping inventory',
    );
  });
});
