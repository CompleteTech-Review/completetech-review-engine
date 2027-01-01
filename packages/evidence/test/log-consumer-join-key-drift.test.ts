import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION,
  compareLogConsumerJoinKeyDrift,
  type LogConsumerJoinKeyConsumer,
  type LogJoinContractInventory,
  type LogJoinFieldContract,
} from '../src/log-consumer-join-key-drift.js';

const field = (
  path: readonly string[],
  type: LogJoinFieldContract['type'] = 'string',
  required = true,
  nullable = false,
): LogJoinFieldContract => ({
  path,
  type,
  required,
  nullable,
});

const inventory = (
  version: string,
  events: LogJoinContractInventory['contract']['events'],
  complete = true,
): LogJoinContractInventory => ({
  complete,
  contract: { version, events },
});

const consumer = (
  id: string,
  schemaVersion: string,
  joins: LogConsumerJoinKeyConsumer['joins'],
): LogConsumerJoinKeyConsumer => ({
  id,
  schemaVersion,
  joins,
});

describe('log consumer join key drift', () => {
  it('reports a unilateral scalar type change while preserving consumer identity and field paths', () => {
    const before = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['trace', 'order_id'], 'string')] },
      { name: 'payment.settled', fields: [field(['meta', 'order_id'], 'string')] },
    ]);
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['trace', 'order_id'], 'string')] },
      { name: 'payment.settled', fields: [field(['meta', 'order_id'], 'number')] },
    ]);

    const result = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('billing_correlator', 'consumer-v4', [
          {
            left: { event: 'order.created', path: ['trace', 'order_id'] },
            right: { event: 'payment.settled', path: ['meta', 'order_id'] },
          },
        ]),
      ],
    });

    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'incompatible-join-key',
          consumerId: 'billing_correlator',
          schemaVersion: 'consumer-v4',
          left: {
            event: 'order.created',
            path: ['trace', 'order_id'],
            beforeType: 'string',
            afterType: 'string',
            beforeRequired: true,
            afterRequired: true,
            beforeNullable: false,
            afterNullable: false,
          },
          right: {
            event: 'payment.settled',
            path: ['meta', 'order_id'],
            beforeType: 'string',
            afterType: 'number',
            beforeRequired: true,
            afterRequired: true,
            beforeNullable: false,
            afterNullable: false,
          },
          reasons: ['type-mismatch'],
        },
      ],
    });
  });

  it('allows a coordinated migration when both endpoints change to the same scalar type', () => {
    const before = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'string')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string')] },
    ]);
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'number')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'number')] },
    ]);

    const result = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('billing_correlator', 'consumer-v5', [
          {
            left: { event: 'order.created', path: ['order_id'] },
            right: { event: 'payment.settled', path: ['order_id'] },
          },
        ]),
      ],
    });

    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    });
  });

  it('skips pairs that were not previously comparable due to optional or nullable keys', () => {
    const before = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'string', false, false)] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string', true, false)] },
      { name: 'refund.issued', fields: [field(['order_id'], 'string', true, true)] },
    ]);
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'number', false, false)] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string', true, false)] },
      { name: 'refund.issued', fields: [field(['order_id'], 'number', true, true)] },
    ]);

    const result = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('sink', 'v1', [
          {
            left: { event: 'order.created', path: ['order_id'] },
            right: { event: 'payment.settled', path: ['order_id'] },
          },
          {
            left: { event: 'payment.settled', path: ['order_id'] },
            right: { event: 'refund.issued', path: ['order_id'] },
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('reports required keys that become optional or nullable alongside type drift', () => {
    const before = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'string', true, false)] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string', true, false)] },
    ]);
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'string', false, true)] },
      { name: 'payment.settled', fields: [field(['order_id'], 'number', true, false)] },
    ]);

    const result = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('sink', 'v2', [
          {
            left: { event: 'order.created', path: ['order_id'] },
            right: { event: 'payment.settled', path: ['order_id'] },
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'incompatible-join-key',
        consumerId: 'sink',
        schemaVersion: 'v2',
        reasons: ['endpoint-became-nullable', 'endpoint-became-optional', 'type-mismatch'],
      }),
    ]);
  });

  it('canonicalizes reversed endpoint ordering to produce identical diagnostics', () => {
    const before = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['id'], 'string')] },
      { name: 'shipment.dispatched', fields: [field(['order_id'], 'string')] },
    ]);
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['id'], 'boolean')] },
      { name: 'shipment.dispatched', fields: [field(['order_id'], 'string')] },
    ]);

    const forward = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('fulfillment', 'v1', [
          {
            left: { event: 'order.created', path: ['id'] },
            right: { event: 'shipment.dispatched', path: ['order_id'] },
          },
        ]),
      ],
    });

    const reversed = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('fulfillment', 'v1', [
          {
            left: { event: 'shipment.dispatched', path: ['order_id'] },
            right: { event: 'order.created', path: ['id'] },
          },
        ]),
      ],
    });

    expect(reversed).toEqual(forward);
    expect(reversed.diagnostics).toEqual([
      expect.objectContaining({
        left: expect.objectContaining({ event: 'order.created', path: ['id'] }),
        right: expect.objectContaining({ event: 'shipment.dispatched', path: ['order_id'] }),
      }),
    ]);
  });

  it('does not confuse similarly named events or unknown endpoints', () => {
    const before = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'string')] },
      { name: 'order.created_v2', fields: [field(['order_id'], 'string')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string')] },
    ]);
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'number')] },
      { name: 'order.created_v2', fields: [field(['order_id'], 'string')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string')] },
    ]);

    const result = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('sink', 'v1', [
          {
            left: { event: 'order.created_v2', path: ['order_id'] },
            right: { event: 'payment.settled', path: ['order_id'] },
          },
          {
            left: { event: 'order.created_v3', path: ['order_id'] },
            right: { event: 'payment.settled', path: ['order_id'] },
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('skips pairs that were already mismatched before the change', () => {
    const before = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'string')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'number')] },
    ]);
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'boolean')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'number')] },
    ]);

    const result = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('sink', 'v1', [
          {
            left: { event: 'order.created', path: ['order_id'] },
            right: { event: 'payment.settled', path: ['order_id'] },
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive when either inventory is incomplete', () => {
    const complete = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'string')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string')] },
    ]);
    const incompleteAfter = inventory(
      '2.0.0',
      [
        { name: 'order.created', fields: [field(['order_id'], 'string')] },
        { name: 'payment.settled', fields: [field(['order_id'], 'number')] },
      ],
      false,
    );

    expect(
      compareLogConsumerJoinKeyDrift({
        before: { ...complete, complete: false },
        after: incompleteAfter,
        consumers: [],
      }),
    ).toEqual({
      validatorVersion: LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });

    expect(
      compareLogConsumerJoinKeyDrift({
        before: complete,
        after: incompleteAfter,
        consumers: [],
      }),
    ).toMatchObject({
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('does not copy extra sample log fields from caller objects', () => {
    const before = {
      complete: true,
      sampleLog: '{"order_id":"secret-123"}',
      contract: {
        version: '1.0.0',
        events: [
          {
            name: 'order.created',
            fields: [
              {
                ...field(['order_id'], 'string'),
                sampleValue: 'secret-123',
              },
            ],
          },
          {
            name: 'payment.settled',
            fields: [field(['order_id'], 'string')],
          },
        ],
      },
    } as LogJoinContractInventory;
    const after = inventory('2.0.0', [
      { name: 'order.created', fields: [field(['order_id'], 'number')] },
      { name: 'payment.settled', fields: [field(['order_id'], 'string')] },
    ]);

    const result = compareLogConsumerJoinKeyDrift({
      before,
      after,
      consumers: [
        consumer('sink', 'v1', [
          {
            left: { event: 'order.created', path: ['order_id'] },
            right: { event: 'payment.settled', path: ['order_id'] },
          },
        ]),
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-123');
    expect(serialized).not.toContain('sampleLog');
    expect(serialized).not.toContain('sampleValue');
  });

  it('rejects same-event joins, duplicate reversed joins, and malformed inputs', () => {
    const valid = inventory('1.0.0', [
      { name: 'order.created', fields: [field(['a']), field(['b'])] },
      { name: 'payment.settled', fields: [field(['a'])] },
    ]);

    expect(() =>
      compareLogConsumerJoinKeyDrift({
        before: valid,
        after: valid,
        consumers: [
          consumer('sink', 'v1', [
            {
              left: { event: 'order.created', path: ['a'] },
              right: { event: 'order.created', path: ['b'] },
            },
          ]),
        ],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareLogConsumerJoinKeyDrift({
        before: valid,
        after: valid,
        consumers: [
          consumer('sink', 'v1', [
            {
              left: { event: 'order.created', path: ['a'] },
              right: { event: 'payment.settled', path: ['a'] },
            },
            {
              left: { event: 'payment.settled', path: ['a'] },
              right: { event: 'order.created', path: ['a'] },
            },
          ]),
        ],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareLogConsumerJoinKeyDrift({
        before: inventory('1.0.0', [
          {
            name: 'order.created',
            fields: [field(['a'], 'string'), field(['a'], 'number')],
          },
        ]),
        after: valid,
        consumers: [],
      }),
    ).toThrow('invalid input');
  });
});
