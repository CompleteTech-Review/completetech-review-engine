import { describe, expect, it, vi } from 'vitest';
import {
  DBT_MODEL_DEPRECATION_WINDOW_VERSION,
  compareDbtModelDeprecationWindows,
  type DbtDeprecationWindowSnapshot,
  type DbtVersionedModelNode,
} from '../src/dbt-model-deprecation-window.js';

const model = (
  overrides: Partial<DbtVersionedModelNode> &
    Pick<DbtVersionedModelNode, 'unique_id' | 'package_name' | 'name'>,
): DbtVersionedModelNode => ({
  resource_type: 'model',
  depends_on: { nodes: [] },
  ...overrides,
});

const snapshot = (
  nodes: DbtVersionedModelNode[],
  options: { project_id?: string; complete?: boolean } = {},
): DbtDeprecationWindowSnapshot => ({
  project_id: options.project_id ?? 'acme',
  complete: options.complete ?? true,
  nodes,
});

describe('dbt model deprecation window comparison', () => {
  it('surfaces a shortened deprecation window with affected direct dependants and both dates', () => {
    const before = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-09-30',
      }),
      model({
        unique_id: 'model.analytics.revenue',
        package_name: 'analytics',
        name: 'revenue',
        depends_on: { nodes: ['model.analytics.orders.v1'] },
      }),
      model({
        unique_id: 'model.finance.ledger',
        package_name: 'finance',
        name: 'ledger',
        depends_on: {
          refs: [{ package_name: 'analytics', name: 'orders', version: '1' }],
        },
      }),
      model({
        unique_id: 'model.analytics.orders.v2',
        package_name: 'analytics',
        name: 'orders',
        version: '2',
      }),
    ]);
    const after = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-06-15',
      }),
      model({
        unique_id: 'model.analytics.revenue',
        package_name: 'analytics',
        name: 'revenue',
        depends_on: { nodes: ['model.analytics.orders.v1'] },
      }),
      model({
        unique_id: 'model.finance.ledger',
        package_name: 'finance',
        name: 'ledger',
        depends_on: {
          refs: [{ package_name: 'analytics', name: 'orders', version: '1' }],
        },
      }),
      model({
        unique_id: 'model.analytics.orders.v2',
        package_name: 'analytics',
        name: 'orders',
        version: '2',
      }),
    ]);

    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => {
      throw new Error('system clock must not be used');
    });
    try {
      const result = compareDbtModelDeprecationWindows({ before, after });
      expect(result.validatorVersion).toBe(DBT_MODEL_DEPRECATION_WINDOW_VERSION);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.findings).toEqual([
        {
          model_id: 'model.analytics.orders.v1',
          package_name: 'analytics',
          name: 'orders',
          version: '1',
          previous_deprecation_date: '2026-09-30',
          next_deprecation_date: '2026-06-15',
          dependent_model_ids: ['model.analytics.revenue', 'model.finance.ledger'],
          evidenceLevel: 'model_inferred',
        },
      ]);
      expect(result.diagnostics).toEqual([]);
    } finally {
      dateNow.mockRestore();
    }
  });

  it('does not report a deprecation date pushed later or unchanged', () => {
    const before = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-06-15',
      }),
      model({
        unique_id: 'model.analytics.customers.v1',
        package_name: 'analytics',
        name: 'customers',
        version: '1',
        deprecation_date: '2026-08-01',
      }),
      model({
        unique_id: 'model.analytics.downstream',
        package_name: 'analytics',
        name: 'downstream',
        depends_on: {
          nodes: ['model.analytics.orders.v1', 'model.analytics.customers.v1'],
        },
      }),
    ]);
    const after = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-12-31',
      }),
      model({
        unique_id: 'model.analytics.customers.v1',
        package_name: 'analytics',
        name: 'customers',
        version: '1',
        deprecation_date: '2026-08-01',
      }),
      model({
        unique_id: 'model.analytics.downstream',
        package_name: 'analytics',
        name: 'downstream',
        depends_on: {
          nodes: ['model.analytics.orders.v1', 'model.analytics.customers.v1'],
        },
      }),
    ]);

    const result = compareDbtModelDeprecationWindows({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('omits a shortened version when the consumer upgraded in the same revision', () => {
    const before = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-12-01',
      }),
      model({
        unique_id: 'model.analytics.orders.v2',
        package_name: 'analytics',
        name: 'orders',
        version: '2',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: { nodes: ['model.analytics.orders.v1'] },
      }),
    ]);
    const after = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-03-01',
      }),
      model({
        unique_id: 'model.analytics.orders.v2',
        package_name: 'analytics',
        name: 'orders',
        version: '2',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: { nodes: ['model.analytics.orders.v2'] },
      }),
    ]);

    const result = compareDbtModelDeprecationWindows({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not implicitly resolve unversioned references to any model version', () => {
    const before = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-12-01',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: {
          refs: [{ package_name: 'analytics', name: 'orders' }],
        },
      }),
    ]);
    const after = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-04-01',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: {
          refs: [{ package_name: 'analytics', name: 'orders' }],
        },
      }),
    ]);

    const result = compareDbtModelDeprecationWindows({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unversioned-ref',
        model_id: 'model.analytics.report',
        target_package: 'analytics',
        target_name: 'orders',
      },
    ]);
  });

  it('keeps identical model names in different packages separate', () => {
    const before = snapshot([
      model({
        unique_id: 'model.alpha.orders.v1',
        package_name: 'alpha',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-11-01',
      }),
      model({
        unique_id: 'model.beta.orders.v1',
        package_name: 'beta',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-11-01',
      }),
      model({
        unique_id: 'model.beta.report',
        package_name: 'beta',
        name: 'report',
        depends_on: {
          refs: [{ package_name: 'beta', name: 'orders', version: '1' }],
        },
      }),
    ]);
    const after = snapshot([
      model({
        unique_id: 'model.alpha.orders.v1',
        package_name: 'alpha',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-05-01',
      }),
      model({
        unique_id: 'model.beta.orders.v1',
        package_name: 'beta',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-11-01',
      }),
      model({
        unique_id: 'model.beta.report',
        package_name: 'beta',
        name: 'report',
        depends_on: {
          refs: [{ package_name: 'beta', name: 'orders', version: '1' }],
        },
      }),
    ]);

    const result = compareDbtModelDeprecationWindows({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles leap day dates accurately and rejects invalid calendar dates', () => {
    const before = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2024-03-01',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: { nodes: ['model.analytics.orders.v1'] },
      }),
    ]);
    const after = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2024-02-29',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: { nodes: ['model.analytics.orders.v1'] },
      }),
    ]);

    const result = compareDbtModelDeprecationWindows({ before, after });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.previous_deprecation_date).toBe('2024-03-01');
    expect(result.findings[0]?.next_deprecation_date).toBe('2024-02-29');

    for (const badDate of ['2025-02-29', '1900-02-29', '2026-04-31', '2026-13-01', '2026-2-9']) {
      expect(() =>
        compareDbtModelDeprecationWindows({
          before,
          after: snapshot([
            model({
              unique_id: 'model.analytics.orders.v1',
              package_name: 'analytics',
              name: 'orders',
              version: '1',
              deprecation_date: badDate,
            }),
          ]),
        }),
      ).toThrow('invalid dbt model deprecation window input');
    }
  });

  it('reports ambiguous version identities and omits findings for them', () => {
    const before = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-12-01',
      }),
    ]);
    const after = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1a',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-03-01',
      }),
      model({
        unique_id: 'model.analytics.orders.v1b',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-04-01',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: {
          refs: [{ package_name: 'analytics', name: 'orders', version: '1' }],
        },
      }),
    ]);

    const result = compareDbtModelDeprecationWindows({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-node',
        side: 'after',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        node_ids: ['model.analytics.orders.v1a', 'model.analytics.orders.v1b'],
      },
    ]);
  });

  it('refuses findings on partial inventories and reports incomplete dependency nodes', () => {
    const partialBefore = snapshot(
      [
        model({
          unique_id: 'model.analytics.orders.v1',
          package_name: 'analytics',
          name: 'orders',
          version: '1',
          deprecation_date: '2026-12-01',
        }),
      ],
      { complete: false },
    );
    const completeAfter = snapshot([
      model({
        unique_id: 'model.analytics.orders.v1',
        package_name: 'analytics',
        name: 'orders',
        version: '1',
        deprecation_date: '2026-02-01',
      }),
      model({
        unique_id: 'model.analytics.report',
        package_name: 'analytics',
        name: 'report',
        depends_on: { nodes: ['model.analytics.orders.v1'] },
      }),
    ]);

    const partialResult = compareDbtModelDeprecationWindows({
      before: partialBefore,
      after: completeAfter,
    });
    expect(partialResult.findings).toEqual([]);
    expect(partialResult.diagnostics).toEqual([{ code: 'incomplete-inventory', side: 'before' }]);

    const unknownDeps = compareDbtModelDeprecationWindows({
      before: snapshot([
        model({
          unique_id: 'model.analytics.orders.v1',
          package_name: 'analytics',
          name: 'orders',
          version: '1',
          deprecation_date: '2026-12-01',
        }),
      ]),
      after: snapshot([
        model({
          unique_id: 'model.analytics.orders.v1',
          package_name: 'analytics',
          name: 'orders',
          version: '1',
          deprecation_date: '2026-02-01',
        }),
        {
          unique_id: 'model.analytics.unknown_consumer',
          package_name: 'analytics',
          name: 'unknown_consumer',
          resource_type: 'model',
        },
      ]),
    });
    expect(unknownDeps.findings).toEqual([]);
    expect(unknownDeps.diagnostics).toEqual([
      { code: 'incomplete-dependencies', model_id: 'model.analytics.unknown_consumer' },
    ]);
  });

  it('rejects malformed, duplicate, cross-project and oversized inputs', () => {
    const valid = snapshot([]);
    expect(() =>
      compareDbtModelDeprecationWindows({
        before: snapshot([], { project_id: 'alpha' }),
        after: snapshot([], { project_id: 'beta' }),
      }),
    ).toThrow('dbt snapshots must share project_id');

    expect(() =>
      compareDbtModelDeprecationWindows({
        before: snapshot([
          model({ unique_id: 'model.a.x', package_name: 'a', name: 'x' }),
          model({ unique_id: 'model.a.x', package_name: 'a', name: 'x' }),
        ]),
        after: valid,
      }),
    ).toThrow('invalid dbt model deprecation window input');

    expect(() =>
      compareDbtModelDeprecationWindows({
        before: snapshot(
          Array.from({ length: 5001 }, (_, i) =>
            model({ unique_id: `model.pkg.m${i}`, package_name: 'pkg', name: `m${i}` }),
          ),
        ),
        after: valid,
      }),
    ).toThrow('invalid dbt model deprecation window input');
  });
});
