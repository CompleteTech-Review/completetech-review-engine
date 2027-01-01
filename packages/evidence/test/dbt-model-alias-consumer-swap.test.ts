import { describe, expect, it } from 'vitest';
import {
  DBT_MODEL_ALIAS_CONSUMER_SWAP_VERSION,
  detectDbtModelAliasConsumerSwaps,
  type DbtRelationConsumerBinding,
} from '../src/dbt-model-alias-consumer-swap.js';
import type { DbtRelationModel } from '../src/dbt-model-alias-collisions.js';

const model = (
  unique_id: string,
  identifier: string | null,
  options: Partial<{
    enabled: boolean;
    materialization: string;
    database: string | null;
    schema: string | null;
  }> = {},
): DbtRelationModel => ({
  unique_id,
  enabled: options.enabled ?? true,
  materialization: options.materialization ?? 'table',
  database: options.database === undefined ? 'warehouse' : options.database,
  schema: options.schema === undefined ? 'analytics' : options.schema,
  identifier,
});

const physicalConsumer = (
  consumer_id: string,
  identifier: string | null,
  options: Partial<{ database: string | null; schema: string | null }> = {},
): DbtRelationConsumerBinding => ({
  consumer_id,
  target: {
    kind: 'physical_relation',
    database: options.database === undefined ? 'warehouse' : options.database,
    schema: options.schema === undefined ? 'analytics' : options.schema,
    identifier,
  },
});

const logicalConsumer = (consumer_id: string, unique_id: string): DbtRelationConsumerBinding => ({
  consumer_id,
  target: {
    kind: 'logical_model',
    unique_id,
  },
});

describe('dbt model alias consumer swap', () => {
  it('detects a two-way alias exchange without any collision', () => {
    const result = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [model('model.pkg.a', 'orders'), model('model.pkg.b', 'legacy_orders')],
        consumers: [
          physicalConsumer('consumer.orders_dashboard', 'orders'),
          physicalConsumer('consumer.legacy_export', 'legacy_orders'),
          logicalConsumer('consumer.logical_a', 'model.pkg.a'),
        ],
      },
      after: {
        models: [model('model.pkg.a', 'legacy_orders'), model('model.pkg.b', 'orders')],
        consumers: [
          physicalConsumer('consumer.orders_dashboard', 'orders'),
          physicalConsumer('consumer.legacy_export', 'legacy_orders'),
          logicalConsumer('consumer.logical_a', 'model.pkg.a'),
        ],
      },
    });

    expect(result.validatorVersion).toBe(DBT_MODEL_ALIAS_CONSUMER_SWAP_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.logical_model_consumers).toEqual(['consumer.logical_a']);
    expect(result.physical_relation_consumers).toEqual([
      'consumer.legacy_export',
      'consumer.orders_dashboard',
    ]);
    expect(result.swaps).toEqual([
      {
        consumer_id: 'consumer.legacy_export',
        binding_kind: 'physical_relation',
        database: 'warehouse',
        schema: 'analytics',
        identifier: 'legacy_orders',
        before_producer_id: 'model.pkg.b',
        after_producer_id: 'model.pkg.a',
        evidenceLevel: 'model_inferred',
      },
      {
        consumer_id: 'consumer.orders_dashboard',
        binding_kind: 'physical_relation',
        database: 'warehouse',
        schema: 'analytics',
        identifier: 'orders',
        before_producer_id: 'model.pkg.a',
        after_producer_id: 'model.pkg.b',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.omitted_swap_count).toBe(0);
    expect(result.omitted_diagnostic_count).toBe(0);
  });

  it('does not report a swap when a moved consumer preserves its producer', () => {
    const result = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [model('model.pkg.a', 'orders_v1'), model('model.pkg.b', 'orders_v2')],
        consumers: [
          physicalConsumer('consumer.orders_feed', 'orders_v1'),
          logicalConsumer('consumer.orders_logical', 'model.pkg.a'),
        ],
      },
      after: {
        models: [model('model.pkg.a', 'orders_v2'), model('model.pkg.b', 'orders_v1')],
        consumers: [
          physicalConsumer('consumer.orders_feed', 'orders_v2'),
          logicalConsumer('consumer.orders_logical', 'model.pkg.a'),
        ],
      },
    });

    expect(result.status).toBe('complete');
    expect(result.swaps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps identical aliases in different schemas independent', () => {
    const result = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [
          model('model.pkg.one_orders', 'orders', { schema: 'schema_one' }),
          model('model.pkg.two_orders', 'orders', { schema: 'schema_two' }),
          model('model.pkg.two_alt', 'orders_alt', { schema: 'schema_two' }),
        ],
        consumers: [
          physicalConsumer('consumer.schema_one', 'orders', { schema: 'schema_one' }),
          physicalConsumer('consumer.schema_two', 'orders', { schema: 'schema_two' }),
        ],
      },
      after: {
        models: [
          model('model.pkg.one_orders', 'orders', { schema: 'schema_one' }),
          model('model.pkg.two_orders', 'orders_alt', { schema: 'schema_two' }),
          model('model.pkg.two_alt', 'orders', { schema: 'schema_two' }),
        ],
        consumers: [
          physicalConsumer('consumer.schema_one', 'orders', { schema: 'schema_one' }),
          physicalConsumer('consumer.schema_two', 'orders', { schema: 'schema_two' }),
        ],
      },
    });

    expect(result.status).toBe('complete');
    expect(result.swaps).toEqual([
      {
        consumer_id: 'consumer.schema_two',
        binding_kind: 'physical_relation',
        database: 'warehouse',
        schema: 'schema_two',
        identifier: 'orders',
        before_producer_id: 'model.pkg.two_orders',
        after_producer_id: 'model.pkg.two_alt',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores disabled models for ownership and flags disabled logical bindings inconclusive', () => {
    const takeover = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [
          model('model.pkg.old', 'orders'),
          model('model.pkg.new', 'orders', { enabled: false }),
        ],
        consumers: [physicalConsumer('consumer.feed', 'orders')],
      },
      after: {
        models: [
          model('model.pkg.old', 'orders', { enabled: false }),
          model('model.pkg.new', 'orders'),
        ],
        consumers: [physicalConsumer('consumer.feed', 'orders')],
      },
    });

    expect(takeover.status).toBe('complete');
    expect(takeover.swaps).toEqual([
      {
        consumer_id: 'consumer.feed',
        binding_kind: 'physical_relation',
        database: 'warehouse',
        schema: 'analytics',
        identifier: 'orders',
        before_producer_id: 'model.pkg.old',
        after_producer_id: 'model.pkg.new',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const disabledLogical = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [model('model.pkg.a', 'orders')],
        consumers: [logicalConsumer('consumer.logical', 'model.pkg.a')],
      },
      after: {
        models: [model('model.pkg.a', 'orders', { enabled: false })],
        consumers: [logicalConsumer('consumer.logical', 'model.pkg.a')],
      },
    });

    expect(disabledLogical.status).toBe('inconclusive');
    expect(disabledLogical.swaps).toEqual([]);
    expect(disabledLogical.diagnostics).toEqual([
      {
        code: 'disabled-model',
        side: 'after',
        consumer_id: 'consumer.logical',
        binding_kind: 'logical_model',
        reason: 'bound logical model is disabled',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks ambiguous case variants inconclusive without assuming warehouse folding', () => {
    const collidingCase = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [model('model.pkg.lower', 'orders')],
        consumers: [physicalConsumer('consumer.feed', 'orders')],
      },
      after: {
        models: [model('model.pkg.lower', 'orders'), model('model.pkg.mixed', 'Orders')],
        consumers: [physicalConsumer('consumer.feed', 'orders')],
      },
    });

    expect(collidingCase.status).toBe('inconclusive');
    expect(collidingCase.swaps).toEqual([]);
    expect(collidingCase.diagnostics).toEqual([
      {
        code: 'ambiguous-case',
        side: 'after',
        consumer_id: 'consumer.feed',
        binding_kind: 'physical_relation',
        reason: 'active models differ only by letter case for this relation tuple',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const mismatchedConsumerCase = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [model('model.pkg.lower', 'orders')],
        consumers: [physicalConsumer('consumer.feed', 'Orders')],
      },
      after: {
        models: [model('model.pkg.lower', 'orders')],
        consumers: [physicalConsumer('consumer.feed', 'Orders')],
      },
    });

    expect(mismatchedConsumerCase.status).toBe('inconclusive');
    expect(mismatchedConsumerCase.swaps).toEqual([]);
    expect(mismatchedConsumerCase.diagnostics).toEqual([
      {
        code: 'ambiguous-case',
        side: 'after',
        consumer_id: 'consumer.feed',
        binding_kind: 'physical_relation',
        reason: 'no exact match found; active model differs only by letter case',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'ambiguous-case',
        side: 'before',
        consumer_id: 'consumer.feed',
        binding_kind: 'physical_relation',
        reason: 'no exact match found; active model differs only by letter case',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps logical and physical consumer bindings separate when a binding kind changes', () => {
    const result = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [model('model.pkg.a', 'orders')],
        consumers: [logicalConsumer('consumer.mixed', 'model.pkg.a')],
      },
      after: {
        models: [model('model.pkg.b', 'orders')],
        consumers: [physicalConsumer('consumer.mixed', 'orders')],
      },
    });

    expect(result.status).toBe('inconclusive');
    expect(result.swaps).toEqual([]);
    expect(result.logical_model_consumers).toEqual(['consumer.mixed']);
    expect(result.physical_relation_consumers).toEqual(['consumer.mixed']);
    expect(result.diagnostics).toEqual([
      {
        code: 'binding-kind-changed',
        side: 'both',
        consumer_id: 'consumer.mixed',
        binding_kind: 'physical_relation',
        reason: 'consumer binding kind changed from logical_model to physical_relation',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects a logical consumer retargeted to a different model sharing the same physical name', () => {
    const result = detectDbtModelAliasConsumerSwaps({
      before: {
        models: [model('model.pkg.a', 'orders')],
        consumers: [logicalConsumer('consumer.logical', 'model.pkg.a')],
      },
      after: {
        models: [model('model.pkg.b', 'orders')],
        consumers: [logicalConsumer('consumer.logical', 'model.pkg.b')],
      },
    });

    expect(result.status).toBe('complete');
    expect(result.swaps).toEqual([
      {
        consumer_id: 'consumer.logical',
        binding_kind: 'logical_model',
        database: 'warehouse',
        schema: 'analytics',
        identifier: 'orders',
        before_producer_id: 'model.pkg.a',
        after_producer_id: 'model.pkg.b',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks partial inventories inconclusive and stays deterministic under reordering', () => {
    const beforeModels = [model('model.pkg.a', 'orders'), model('model.pkg.b', 'legacy')];
    const afterModels = [model('model.pkg.a', 'legacy'), model('model.pkg.b', 'orders')];
    const consumers = [
      physicalConsumer('consumer.z', 'orders'),
      physicalConsumer('consumer.a', 'legacy'),
    ];

    const forward = detectDbtModelAliasConsumerSwaps({
      before: { models: beforeModels, consumers },
      after: { models: afterModels, consumers },
    });
    const reversed = detectDbtModelAliasConsumerSwaps({
      before: { models: [...beforeModels].reverse(), consumers: [...consumers].reverse() },
      after: { models: [...afterModels].reverse(), consumers: [...consumers].reverse() },
    });
    expect(forward).toEqual(reversed);

    const partial = detectDbtModelAliasConsumerSwaps({
      before: { models: beforeModels, consumers, complete: false },
      after: { models: afterModels, consumers },
    });
    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics).toContainEqual({
      code: 'partial-inventory',
      side: 'before',
      reason: 'before inventory is marked incomplete',
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects duplicate IDs and inventories exceeding the model limit', () => {
    expect(() =>
      detectDbtModelAliasConsumerSwaps({
        before: {
          models: [model('model.pkg.a', 'x'), model('model.pkg.a', 'y')],
          consumers: [],
        },
        after: { models: [], consumers: [] },
      }),
    ).toThrow('invalid dbt model alias consumer swap input');

    expect(() =>
      detectDbtModelAliasConsumerSwaps({
        before: {
          models: [],
          consumers: [physicalConsumer('consumer.dup', 'x'), physicalConsumer('consumer.dup', 'y')],
        },
        after: { models: [], consumers: [] },
      }),
    ).toThrow('invalid dbt model alias consumer swap input');

    expect(() =>
      detectDbtModelAliasConsumerSwaps({
        before: {
          models: Array.from({ length: 5001 }, (_, i) => model(`model.pkg.${i}`, `t_${i}`)),
          consumers: [],
        },
        after: { models: [], consumers: [] },
      }),
    ).toThrow('invalid dbt model alias consumer swap input');
  });
});
