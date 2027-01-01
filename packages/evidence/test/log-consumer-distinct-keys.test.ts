import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_DISTINCT_KEYS_LIMITS,
  LOG_CONSUMER_DISTINCT_KEYS_VERSION,
  compareLogConsumerDistinctKeys,
  type LogConsumerDistinctKeysConsumer,
  type LogConsumerDistinctKeysInput,
  type LogDistinctKeyField,
  type LogDistinctKeyInventory,
  type LogDistinctKeyScalarValue,
  type LogDistinctKeyVariant,
} from '../src/log-consumer-distinct-keys.js';

const str = (value: string): LogDistinctKeyScalarValue => ({ type: 'string', value });
const int = (value: number): LogDistinctKeyScalarValue => ({ type: 'integer', value });
const bool = (value: boolean): LogDistinctKeyScalarValue => ({ type: 'boolean', value });

const field = (
  name: string,
  values: readonly LogDistinctKeyScalarValue[],
  options: { required?: boolean; nullable?: boolean } = {},
): LogDistinctKeyField => ({
  name,
  required: options.required ?? true,
  nullable: options.nullable ?? false,
  domain: { kind: 'finite', values },
});

const unboundedField = (
  name: string,
  options: { required?: boolean; nullable?: boolean } = {},
): LogDistinctKeyField => ({
  name,
  required: options.required ?? true,
  nullable: options.nullable ?? false,
  domain: { kind: 'unbounded' },
});

const inventory = (
  version: string,
  events: LogDistinctKeyInventory['contract']['events'],
  complete = true,
): LogDistinctKeyInventory => ({
  complete,
  contract: { version, events },
});

const consumer = (
  id: string,
  event: string,
  fields: readonly string[],
  keyId = 'dedup_key',
  schemaVersion = 'consumer-1',
): LogConsumerDistinctKeysConsumer => ({
  id,
  schemaVersion,
  keys: [{ id: keyId, event, fields }],
});

describe('log consumer distinct keys', () => {
  it('detects newly overlapping compound keys and emits a deterministic synthetic witness', () => {
    const before = inventory('1.0.0', [
      {
        name: 'payment_event',
        variants: [
          {
            id: 'charge_created',
            fields: [
              field('tenant', [str('acme'), str('beta')]),
              field('action', [str('charge'), str('capture')]),
              field('attempt', [int(1), int(2)]),
            ],
          },
          {
            id: 'charge_refunded',
            fields: [
              field('tenant', [str('beta'), str('gamma')]),
              field('action', [str('refund')]),
              field('attempt', [int(2), int(3)]),
            ],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'payment_event',
        variants: [
          {
            id: 'charge_created',
            fields: [
              field('tenant', [str('acme'), str('beta')]),
              field('action', [str('charge'), str('capture')]),
              field('attempt', [int(1), int(2)]),
            ],
          },
          {
            id: 'charge_refunded',
            fields: [
              field('tenant', [str('beta'), str('gamma')]),
              field('action', [str('refund'), str('capture'), str('charge')]),
              field('attempt', [int(2), int(3), int(1)]),
            ],
          },
        ],
      },
    ]);

    const result = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('billing_dedup', 'payment_event', ['tenant', 'action', 'attempt'])],
    });

    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_DISTINCT_KEYS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      truncated: false,
      diagnostics: [
        {
          code: 'key-overlap',
          consumerId: 'billing_dedup',
          schemaVersion: 'consumer-1',
          keyId: 'dedup_key',
          event: 'payment_event',
          keyFields: ['tenant', 'action', 'attempt'],
          variants: ['charge_created', 'charge_refunded'],
          witness: [
            { field: 'tenant', valueType: 'string', value: 'beta' },
            { field: 'action', valueType: 'string', value: 'capture' },
            { field: 'attempt', valueType: 'integer', value: 1 },
          ],
        },
      ],
    });
  });

  it('keeps compound keys clean when the final component still separates the variants', () => {
    const before = inventory('1.0.0', [
      {
        name: 'job_lifecycle',
        variants: [
          {
            id: 'job_started',
            fields: [
              field('region', [str('us-east')]),
              field('queue', [str('primary')]),
              field('phase', [str('start')]),
            ],
          },
          {
            id: 'job_finished',
            fields: [
              field('region', [str('eu-west')]),
              field('queue', [str('secondary')]),
              field('phase', [str('finish')]),
            ],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'job_lifecycle',
        variants: [
          {
            id: 'job_started',
            fields: [
              field('region', [str('us-east'), str('eu-west')]),
              field('queue', [str('primary'), str('secondary')]),
              field('phase', [str('start')]),
            ],
          },
          {
            id: 'job_finished',
            fields: [
              field('region', [str('eu-west'), str('us-east')]),
              field('queue', [str('secondary'), str('primary')]),
              field('phase', [str('finish')]),
            ],
          },
        ],
      },
    ]);

    const result = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('job_dedup', 'job_lifecycle', ['region', 'queue', 'phase'])],
    });

    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_DISTINCT_KEYS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      truncated: false,
      diagnostics: [],
    });
  });

  it('distinguishes integer versus string values and reports overlap only when type and value both match', () => {
    const before = inventory('1.0.0', [
      {
        name: 'status_log',
        variants: [
          {
            id: 'numeric_code',
            fields: [field('service', [str('api')]), field('code', [int(200), int(404)])],
          },
          {
            id: 'string_code',
            fields: [field('service', [str('api')]), field('code', [str('200'), str('404')])],
          },
        ],
      },
    ]);

    // Still distinct: integer 200 vs string "200", boolean true vs string "true", string "null" vs null
    const stillDistinct = inventory('1.1.0', [
      {
        name: 'status_log',
        variants: [
          {
            id: 'numeric_code',
            fields: [
              field('service', [str('api')]),
              field('code', [int(200), int(404), bool(true)], { nullable: true }),
            ],
          },
          {
            id: 'string_code',
            fields: [
              field('service', [str('api')]),
              field('code', [str('200'), str('404'), str('true'), str('null')]),
            ],
          },
        ],
      },
    ]);

    const clean = compareLogConsumerDistinctKeys({
      before,
      after: stillDistinct,
      consumers: [consumer('metrics_sink', 'status_log', ['service', 'code'])],
    });
    expect(clean.status).toBe('complete');
    expect(clean.diagnostics).toEqual([]);

    // Now string_code also admits integer 200 -> type and value both match
    const overlapping = inventory('2.0.0', [
      {
        name: 'status_log',
        variants: [
          {
            id: 'numeric_code',
            fields: [field('service', [str('api')]), field('code', [int(200), int(404)])],
          },
          {
            id: 'string_code',
            fields: [
              field('service', [str('api')]),
              field('code', [str('200'), int(200), str('404')]),
            ],
          },
        ],
      },
    ]);

    const overlap = compareLogConsumerDistinctKeys({
      before,
      after: overlapping,
      consumers: [consumer('metrics_sink', 'status_log', ['service', 'code'])],
    });
    expect(overlap.status).toBe('complete');
    expect(overlap.diagnostics).toEqual([
      {
        code: 'key-overlap',
        consumerId: 'metrics_sink',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'status_log',
        keyFields: ['service', 'code'],
        variants: ['numeric_code', 'string_code'],
        witness: [
          { field: 'service', valueType: 'string', value: 'api' },
          { field: 'code', valueType: 'integer', value: 200 },
        ],
      },
    ]);
  });

  it('detects a newly shared null across variants even when non-null domains stay disjoint', () => {
    const before = inventory('1.0.0', [
      {
        name: 'audit_event',
        variants: [
          {
            id: 'system_actor',
            fields: [
              field('tenant', [str('acme')]),
              field('actor_kind', [str('system')], { nullable: true }),
            ],
          },
          {
            id: 'user_actor',
            fields: [
              field('tenant', [str('acme')]),
              field('actor_kind', [str('user')], { nullable: false }),
            ],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'audit_event',
        variants: [
          {
            id: 'system_actor',
            fields: [
              field('tenant', [str('acme')]),
              field('actor_kind', [str('system')], { nullable: true }),
            ],
          },
          {
            id: 'user_actor',
            fields: [
              field('tenant', [str('acme')]),
              field('actor_kind', [str('user')], { nullable: true }),
            ],
          },
        ],
      },
    ]);

    const result = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('audit_dedup', 'audit_event', ['tenant', 'actor_kind'])],
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'key-overlap',
        consumerId: 'audit_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'audit_event',
        keyFields: ['tenant', 'actor_kind'],
        variants: ['system_actor', 'user_actor'],
        witness: [
          { field: 'tenant', valueType: 'string', value: 'acme' },
          { field: 'actor_kind', valueType: 'null', value: null },
        ],
      },
    ]);
  });

  it('keeps disjoint variants clean and does not report pre-existing overlap as newly introduced', () => {
    const before = inventory('1.0.0', [
      {
        name: 'order_event',
        variants: [
          {
            id: 'disjoint_a',
            fields: [field('kind', [str('a1')]), field('tier', [int(1)])],
          },
          {
            id: 'disjoint_b',
            fields: [field('kind', [str('b1')]), field('tier', [int(1)])],
          },
          {
            id: 'existing_c',
            fields: [field('kind', [str('a1'), str('c1')]), field('tier', [int(1)])],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'order_event',
        variants: [
          {
            id: 'disjoint_a',
            fields: [field('kind', [str('a1'), str('a2')]), field('tier', [int(1)])],
          },
          {
            id: 'disjoint_b',
            fields: [field('kind', [str('b1'), str('b2')]), field('tier', [int(1)])],
          },
          {
            id: 'existing_c',
            fields: [field('kind', [str('a1'), str('c1')]), field('tier', [int(1)])],
          },
        ],
      },
    ]);

    const result = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('order_dedup', 'order_event', ['kind', 'tier'])],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports missing and optional required key fields as inconclusive without claiming overlap', () => {
    const before = inventory('1.0.0', [
      {
        name: 'delivery_event',
        variants: [
          {
            id: 'sms',
            fields: [field('channel', [str('sms')]), field('region', [str('us')])],
          },
          {
            id: 'email',
            fields: [field('channel', [str('email')]), field('region', [str('us')])],
          },
          {
            id: 'push',
            fields: [field('channel', [str('push')]), field('region', [str('us')])],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'delivery_event',
        variants: [
          {
            id: 'sms',
            fields: [field('channel', [str('sms')]), field('region', [str('us')])],
          },
          {
            id: 'email',
            // missing 'region' entirely
            fields: [field('channel', [str('sms'), str('email')])],
          },
          {
            id: 'push',
            // 'region' became optional
            fields: [
              field('channel', [str('sms'), str('push')]),
              field('region', [str('us')], { required: false }),
            ],
          },
        ],
      },
    ]);

    const result = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('notify_dedup', 'delivery_event', ['channel', 'region'])],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-required-field',
        consumerId: 'notify_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'delivery_event',
        variantId: 'email',
        field: 'region',
        revision: 'after',
        reason: 'missing-field',
      },
      {
        code: 'missing-required-field',
        consumerId: 'notify_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'delivery_event',
        variantId: 'push',
        field: 'region',
        revision: 'after',
        reason: 'optional-field',
      },
    ]);
  });

  it('refuses component-wise claims on unsupported correlated domains and ignores unrelated correlations', () => {
    const correlatedVariant = (id: string): LogDistinctKeyVariant => ({
      id,
      fields: [
        field('status', [str('ok'), str('err')]),
        field('code', [int(200), int(500)]),
        field('region', [str('us')]),
        field('note_a', [str('x')]),
        field('note_b', [str('y')]),
      ],
      correlatedFieldGroups: [
        ['status', 'code'],
        ['note_a', 'note_b'],
      ],
    });

    const before = inventory('1.0.0', [
      {
        name: 'http_event',
        variants: [
          {
            id: 'v_independent',
            fields: [
              field('status', [str('ok')]),
              field('code', [int(200)]),
              field('region', [str('eu')]),
              field('note_a', [str('x')]),
              field('note_b', [str('y')]),
            ],
            correlatedFieldGroups: [['note_a', 'note_b']],
          },
          correlatedVariant('v_correlated'),
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'http_event',
        variants: [
          {
            id: 'v_independent',
            fields: [
              field('status', [str('ok'), str('err')]),
              field('code', [int(200), int(500)]),
              field('region', [str('eu'), str('us')]),
              field('note_a', [str('x')]),
              field('note_b', [str('y')]),
            ],
            correlatedFieldGroups: [['note_a', 'note_b']],
          },
          correlatedVariant('v_correlated'),
        ],
      },
    ]);

    // Key touching correlated fields ['status', 'code'] must be reported as unsupported/inconclusive
    const correlatedResult = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('http_dedup', 'http_event', ['status', 'code'])],
    });
    expect(correlatedResult.status).toBe('inconclusive');
    expect(correlatedResult.diagnostics).toEqual([
      {
        code: 'unsupported-correlated-domain',
        consumerId: 'http_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'http_event',
        variantId: 'v_correlated',
        fields: ['status', 'code'],
        revision: 'before',
      },
      {
        code: 'unsupported-correlated-domain',
        consumerId: 'http_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'http_event',
        variantId: 'v_correlated',
        fields: ['status', 'code'],
        revision: 'after',
      },
    ]);

    // Key using only uncorrelated field ['region'] is still analyzed cleanly
    const unrelatedResult = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('region_dedup', 'http_event', ['region'])],
    });
    expect(unrelatedResult.status).toBe('complete');
    expect(unrelatedResult.diagnostics).toEqual([
      {
        code: 'key-overlap',
        consumerId: 'region_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'http_event',
        keyFields: ['region'],
        variants: ['v_correlated', 'v_independent'],
        witness: [{ field: 'region', valueType: 'string', value: 'us' }],
      },
    ]);
  });

  it('reports unbounded domains on key fields as inconclusive while ignoring unbounded non-key fields', () => {
    const before = inventory('1.0.0', [
      {
        name: 'trace_event',
        variants: [
          {
            id: 'v1',
            fields: [field('kind', [str('a')]), unboundedField('trace_id')],
          },
          {
            id: 'v2',
            fields: [field('kind', [str('b')]), unboundedField('trace_id')],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'trace_event',
        variants: [
          {
            id: 'v1',
            fields: [field('kind', [str('a'), str('b')]), unboundedField('trace_id')],
          },
          {
            id: 'v2',
            fields: [field('kind', [str('b')]), unboundedField('trace_id')],
          },
        ],
      },
    ]);

    const finiteKeyOnly = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('finite_sink', 'trace_event', ['kind'])],
    });
    expect(finiteKeyOnly.status).toBe('complete');
    expect(finiteKeyOnly.diagnostics).toHaveLength(1);
    expect(finiteKeyOnly.diagnostics[0]).toMatchObject({ code: 'key-overlap' });

    const unboundedKey = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('unbounded_sink', 'trace_event', ['kind', 'trace_id'])],
    });
    expect(unboundedKey.status).toBe('inconclusive');
    expect(unboundedKey.diagnostics.every((d) => d.code === 'unsupported-non-finite-domain')).toBe(
      true,
    );
  });

  it('intersects wide compound keys component-wise without enumerating the Cartesian product', () => {
    // 20 components * 10 values each = 10^20 Cartesian tuples
    const componentNames = Array.from({ length: 20 }, (_, idx) => `k_${idx}`);
    const valuesA = Array.from({ length: 10 }, (_, idx) => int(idx));
    const valuesB = Array.from({ length: 10 }, (_, idx) => int(idx + 5));

    const before = inventory('1.0.0', [
      {
        name: 'wide_event',
        variants: [
          {
            id: 'left',
            fields: componentNames.map((name, idx) => field(name, idx === 19 ? [int(0)] : valuesA)),
          },
          {
            id: 'right',
            fields: componentNames.map((name, idx) =>
              field(name, idx === 19 ? [int(99)] : valuesB),
            ),
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'wide_event',
        variants: [
          {
            id: 'left',
            fields: componentNames.map((name) => field(name, valuesA)),
          },
          {
            id: 'right',
            fields: componentNames.map((name) => field(name, valuesB)),
          },
        ],
      },
    ]);

    const result = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers: [consumer('wide_dedup', 'wide_event', componentNames)],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    const finding = result.diagnostics[0];
    expect(finding?.code).toBe('key-overlap');
    if (finding?.code === 'key-overlap') {
      expect(finding.witness).toEqual(
        componentNames.map((name) => ({ field: name, valueType: 'integer', value: 5 })),
      );
    }
  });

  it('produces identical output for reordered events, variants, fields, values, consumers, and keys', () => {
    const beforeOrdered = inventory('1.0.0', [
      {
        name: 'alpha',
        variants: [
          {
            id: 'v1',
            fields: [field('a', [int(1), int(2), str('a')]), field('b', [str('x'), str('y')])],
          },
          {
            id: 'v2',
            fields: [field('a', [int(2), int(1), str('a')]), field('b', [str('z')])],
          },
        ],
      },
      {
        name: 'beta',
        variants: [
          { id: 'b1', fields: [field('k', [bool(false)])] },
          { id: 'b2', fields: [field('k', [bool(true)])] },
        ],
      },
    ]);
    const afterOrdered = inventory('2.0.0', [
      {
        name: 'alpha',
        variants: [
          {
            id: 'v1',
            fields: [field('a', [int(1), int(2), str('a')]), field('b', [str('x'), str('y')])],
          },
          {
            id: 'v2',
            fields: [
              field('a', [int(2), int(1), str('a')]),
              field('b', [str('z'), str('y'), str('x')]),
            ],
          },
        ],
      },
      {
        name: 'beta',
        variants: [
          { id: 'b1', fields: [field('k', [bool(false), bool(true)])] },
          { id: 'b2', fields: [field('k', [bool(true), bool(false)])] },
        ],
      },
    ]);

    const consumersOrdered: LogConsumerDistinctKeysConsumer[] = [
      {
        id: 'c_one',
        schemaVersion: 's1',
        keys: [
          { id: 'k_alpha', event: 'alpha', fields: ['a', 'b'] },
          { id: 'k_beta', event: 'beta', fields: ['k'] },
        ],
      },
      {
        id: 'c_two',
        schemaVersion: 's2',
        keys: [{ id: 'k_alpha_2', event: 'alpha', fields: ['b', 'a'] }],
      },
    ];

    const beforeReordered = inventory('1.0.0', [
      {
        name: 'beta',
        variants: [
          { id: 'b2', fields: [field('k', [bool(true)])] },
          { id: 'b1', fields: [field('k', [bool(false)])] },
        ],
      },
      {
        name: 'alpha',
        variants: [
          {
            id: 'v2',
            fields: [field('b', [str('z')]), field('a', [str('a'), int(2), int(1)])],
          },
          {
            id: 'v1',
            fields: [field('b', [str('y'), str('x')]), field('a', [str('a'), int(2), int(1)])],
          },
        ],
      },
    ]);
    const afterReordered = inventory('2.0.0', [
      {
        name: 'beta',
        variants: [
          { id: 'b2', fields: [field('k', [bool(false), bool(true)])] },
          { id: 'b1', fields: [field('k', [bool(true), bool(false)])] },
        ],
      },
      {
        name: 'alpha',
        variants: [
          {
            id: 'v2',
            fields: [
              field('b', [str('x'), str('y'), str('z')]),
              field('a', [str('a'), int(1), int(2)]),
            ],
          },
          {
            id: 'v1',
            fields: [field('b', [str('y'), str('x')]), field('a', [int(2), str('a'), int(1)])],
          },
        ],
      },
    ]);
    const consumersReordered: LogConsumerDistinctKeysConsumer[] = [
      consumersOrdered[1]!,
      {
        id: 'c_one',
        schemaVersion: 's1',
        keys: [consumersOrdered[0]!.keys[1]!, consumersOrdered[0]!.keys[0]!],
      },
    ];

    const baseline = compareLogConsumerDistinctKeys({
      before: beforeOrdered,
      after: afterOrdered,
      consumers: consumersOrdered,
    });
    const reordered = compareLogConsumerDistinctKeys({
      before: beforeReordered,
      after: afterReordered,
      consumers: consumersReordered,
    });

    expect(reordered).toEqual(baseline);
    expect(baseline.diagnostics).toHaveLength(3);
  });

  it('returns inconclusive for incomplete inventories and missing events', () => {
    const partial = inventory(
      '1.0.0',
      [{ name: 'evt', variants: [{ id: 'v1', fields: [field('k', [str('a')])] }] }],
      false,
    );
    const complete = inventory('2.0.0', partial.contract.events, true);

    expect(
      compareLogConsumerDistinctKeys({
        before: partial,
        after: complete,
        consumers: [consumer('c1', 'evt', ['k'])],
      }),
    ).toEqual({
      validatorVersion: LOG_CONSUMER_DISTINCT_KEYS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      truncated: false,
      diagnostics: [{ code: 'inconclusive' }],
    });

    const missingEvent = compareLogConsumerDistinctKeys({
      before: complete,
      after: complete,
      consumers: [consumer('c1', 'other_evt', ['k'])],
    });
    expect(missingEvent.status).toBe('inconclusive');
    expect(missingEvent.diagnostics).toEqual([
      {
        code: 'missing-event',
        consumerId: 'c1',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'other_evt',
        revision: 'before',
      },
      {
        code: 'missing-event',
        consumerId: 'c1',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'other_evt',
        revision: 'after',
      },
    ]);
  });

  it('bounds output deterministically via maxDiagnostics and the hard diagnostic limit', () => {
    const variantsBefore = Array.from({ length: 65 }, (_, idx) => ({
      id: `v_${String(idx).padStart(3, '0')}`,
      fields: [field('k', [int(idx)])],
    }));
    const variantsAfter = Array.from({ length: 65 }, (_, idx) => ({
      id: `v_${String(idx).padStart(3, '0')}`,
      fields: [field('k', [int(0)])],
    }));
    const before = inventory('1.0.0', [{ name: 'burst', variants: variantsBefore }]);
    const after = inventory('2.0.0', [{ name: 'burst', variants: variantsAfter }]);
    const consumers = [consumer('c1', 'burst', ['k'])];

    // Custom small output cap is deterministic under reversed variant order
    const cappedA = compareLogConsumerDistinctKeys({
      before,
      after,
      consumers,
      maxDiagnostics: 2,
    });
    const cappedB = compareLogConsumerDistinctKeys({
      before: inventory('1.0.0', [{ name: 'burst', variants: [...variantsBefore].reverse() }]),
      after: inventory('2.0.0', [{ name: 'burst', variants: [...variantsAfter].reverse() }]),
      consumers,
      maxDiagnostics: 2,
    });
    expect(cappedA).toEqual(cappedB);
    expect(cappedA.status).toBe('inconclusive');
    expect(cappedA.truncated).toBe(true);
    expect(cappedA.diagnostics).toHaveLength(2);

    // 65 variants => 2,080 overlapping pairs > default DIAGNOSTIC_LIMIT (2,000)
    const hardCapped = compareLogConsumerDistinctKeys({ before, after, consumers });
    expect(hardCapped.status).toBe('inconclusive');
    expect(hardCapped.truncated).toBe(true);
    expect(hardCapped.diagnostics).toHaveLength(LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxDiagnostics);
  });

  it('rejects malformed data, raw log fields, duplicate identities, and oversized inputs', () => {
    const valid = inventory('1.0.0', [
      {
        name: 'evt',
        variants: [{ id: 'v1', fields: [field('k', [str('a')])] }],
      },
    ]);

    const cases: unknown[] = [
      null,
      [],
      // Unexpected extra property (e.g., raw log ingestion attempt)
      { before: valid, after: valid, consumers: [], rawLogs: ['secret'] },
      // Invalid version or identifier
      {
        before: inventory('', valid.contract.events),
        after: valid,
        consumers: [],
      },
      // Empty variants list
      {
        before: inventory('1.0.0', [{ name: 'evt', variants: [] }]),
        after: valid,
        consumers: [],
      },
      // Duplicate variant IDs
      {
        before: inventory('1.0.0', [
          {
            name: 'evt',
            variants: [
              { id: 'dup', fields: [field('k', [str('a')])] },
              { id: 'dup', fields: [field('k', [str('b')])] },
            ],
          },
        ]),
        after: valid,
        consumers: [],
      },
      // Non-integer number in integer domain
      {
        before: inventory('1.0.0', [
          { name: 'evt', variants: [{ id: 'v1', fields: [field('k', [int(1.5)])] }] },
        ]),
        after: valid,
        consumers: [],
      },
      // Non-finite number in integer domain
      {
        before: inventory('1.0.0', [
          { name: 'evt', variants: [{ id: 'v1', fields: [field('k', [int(Number.NaN)])] }] },
        ]),
        after: valid,
        consumers: [],
      },
      // Control character in string value
      {
        before: inventory('1.0.0', [
          { name: 'evt', variants: [{ id: 'v1', fields: [field('k', [str('bad\nline')])] }] },
        ]),
        after: valid,
        consumers: [],
      },
      // Oversized string value
      {
        before: inventory('1.0.0', [
          {
            name: 'evt',
            variants: [
              {
                id: 'v1',
                fields: [
                  field('k', [
                    str('x'.repeat(LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxStringValueLength + 1)),
                  ]),
                ],
              },
            ],
          },
        ]),
        after: valid,
        consumers: [],
      },
      // Empty non-nullable finite domain
      {
        before: inventory('1.0.0', [
          { name: 'evt', variants: [{ id: 'v1', fields: [field('k', [])] }] },
        ]),
        after: valid,
        consumers: [],
      },
      // Duplicate typed values (including -0 and 0)
      {
        before: inventory('1.0.0', [
          {
            name: 'evt',
            variants: [{ id: 'v1', fields: [field('k', [int(0), int(-0)])] }],
          },
        ]),
        after: valid,
        consumers: [],
      },
      // Correlated group with fewer than 2 fields or referencing undeclared field
      {
        before: inventory('1.0.0', [
          {
            name: 'evt',
            variants: [
              {
                id: 'v1',
                fields: [field('k', [str('a')])],
                correlatedFieldGroups: [['k']],
              },
            ],
          },
        ]),
        after: valid,
        consumers: [],
      },
      {
        before: inventory('1.0.0', [
          {
            name: 'evt',
            variants: [
              {
                id: 'v1',
                fields: [field('k', [str('a')])],
                correlatedFieldGroups: [['k', 'missing_field']],
              },
            ],
          },
        ]),
        after: valid,
        consumers: [],
      },
      // Duplicate fields in consumer deduplication key or empty key fields
      {
        before: valid,
        after: valid,
        consumers: [consumer('c1', 'evt', ['k', 'k'])],
      },
      {
        before: valid,
        after: valid,
        consumers: [consumer('c1', 'evt', [])],
      },
      // Invalid maxDiagnostics
      { before: valid, after: valid, consumers: [], maxDiagnostics: 0 },
      {
        before: valid,
        after: valid,
        consumers: [],
        maxDiagnostics: LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxDiagnostics + 1,
      },
      // Exceeding variants-per-event bound
      {
        before: inventory('1.0.0', [
          {
            name: 'evt',
            variants: Array.from(
              { length: LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxVariantsPerEvent + 1 },
              (_, idx) => ({ id: `v_${idx}`, fields: [field('k', [int(idx)])] }),
            ),
          },
        ]),
        after: valid,
        consumers: [],
      },
      // Exceeding key component bound
      {
        before: valid,
        after: valid,
        consumers: [
          consumer(
            'c1',
            'evt',
            Array.from(
              { length: LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxKeyComponents + 1 },
              (_, idx) => `f_${idx}`,
            ),
          ),
        ],
      },
      // Duplicate correlated field group in reversed field order
      {
        before: inventory('1.0.0', [
          {
            name: 'evt',
            variants: [
              {
                id: 'v1',
                fields: [field('a', [str('x')]), field('b', [str('y')])],
                correlatedFieldGroups: [
                  ['a', 'b'],
                  ['b', 'a'],
                ],
              },
            ],
          },
        ]),
        after: valid,
        consumers: [],
      },
    ];

    for (const invalidInput of cases) {
      expect(() =>
        compareLogConsumerDistinctKeys(invalidInput as LogConsumerDistinctKeysInput),
      ).toThrow('invalid input');
    }

    // Error messages never echo untrusted values
    expect(() =>
      compareLogConsumerDistinctKeys({
        before: inventory('1.0.0', [
          { name: 'evt', variants: [{ id: 'v1', fields: [field('k', [str('secret\nvalue')])] }] },
        ]),
        after: valid,
        consumers: [],
      }),
    ).toThrow(/^invalid input$/);
  });

  it('handles null-only domains, empty strings vs falsy types, extreme safe integers, and before-revision missing fields', () => {
    const before = inventory('1.0.0', [
      {
        name: 'edge_event',
        variants: [
          {
            id: 'constructor',
            fields: [
              field('toString', [str(''), int(Number.MIN_SAFE_INTEGER)]),
              field('nullable_only', [], { nullable: true }),
            ],
          },
          {
            id: 'toString',
            fields: [
              field('toString', [int(0), bool(false), int(Number.MAX_SAFE_INTEGER)], {
                nullable: true,
              }),
              field('nullable_only', [str('non_null')], { nullable: false }),
            ],
          },
          {
            id: 'was_incomplete',
            // Missing nullable_only in before prevents claiming a newly introduced overlap
            fields: [field('toString', [str('')])],
          },
        ],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'edge_event',
        variants: [
          {
            id: 'constructor',
            fields: [
              field('toString', [
                str(''),
                int(Number.MIN_SAFE_INTEGER),
                int(Number.MAX_SAFE_INTEGER),
              ]),
              field('nullable_only', [], { nullable: true }),
            ],
          },
          {
            id: 'toString',
            fields: [
              field('toString', [int(0), bool(false), int(Number.MAX_SAFE_INTEGER)], {
                nullable: true,
              }),
              field('nullable_only', [str('non_null')], { nullable: true }),
            ],
          },
          {
            id: 'was_incomplete',
            fields: [field('toString', [str('')]), field('nullable_only', [], { nullable: true })],
          },
          {
            id: 'newly_added_variant',
            // Brand-new variant in after was not previously distinguishable in before
            fields: [field('toString', [str('')]), field('nullable_only', [], { nullable: true })],
          },
        ],
      },
    ]);

    const deepFreeze = <T>(obj: T): T => {
      if (obj && typeof obj === 'object') {
        Object.freeze(obj);
        for (const value of Object.values(obj as Record<string, unknown>)) {
          deepFreeze(value);
        }
      }
      return obj;
    };

    const frozenInput = deepFreeze({
      before,
      after,
      consumers: [consumer('edge_dedup', 'edge_event', ['toString', 'nullable_only'])],
    });

    const result = compareLogConsumerDistinctKeys(frozenInput);

    expect(result.status).toBe('inconclusive');
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([
      {
        code: 'key-overlap',
        consumerId: 'edge_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'edge_event',
        keyFields: ['toString', 'nullable_only'],
        variants: ['constructor', 'toString'],
        witness: [
          { field: 'toString', valueType: 'integer', value: Number.MAX_SAFE_INTEGER },
          { field: 'nullable_only', valueType: 'null', value: null },
        ],
      },
      {
        code: 'missing-required-field',
        consumerId: 'edge_dedup',
        schemaVersion: 'consumer-1',
        keyId: 'dedup_key',
        event: 'edge_event',
        variantId: 'was_incomplete',
        field: 'nullable_only',
        revision: 'before',
        reason: 'missing-field',
      },
    ]);
  });
});
