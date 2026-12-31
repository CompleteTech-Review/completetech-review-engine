import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_FIELD_COOCCURRENCE_VERSION,
  compareLogConsumerFieldCooccurrence,
  type LogConsumerFieldCooccurrenceConsumer,
  type LogConsumerVariantInventory,
} from '../src/log-consumer-field-cooccurrence.js';

const field = (name: string, required = true, nullable = false) => ({
  name,
  type: 'string' as const,
  required,
  nullable,
});

const inventory = (
  version: string,
  events: LogConsumerVariantInventory['contract']['events'],
  complete = true,
): LogConsumerVariantInventory => ({ complete, contract: { version, events } });

const consumer: LogConsumerFieldCooccurrenceConsumer = {
  id: 'warehouse_sink',
  schemaVersion: 'consumer-3',
  combinations: [
    { event: 'request', fields: ['trace_id', 'span_id'] },
    { event: 'request', fields: ['service'] },
  ],
};

describe('log consumer field co-occurrence', () => {
  it('finds a pair split across variants while retaining an unchanged common field', () => {
    const before = inventory('1.0.0', [
      {
        name: 'request',
        variants: [{ id: 'full', fields: [field('service'), field('trace_id'), field('span_id')] }],
      },
    ]);
    const after = inventory('2.0.0', [
      {
        name: 'request',
        variants: [
          { id: 'trace', fields: [field('service'), field('trace_id')] },
          { id: 'span', fields: [field('service'), field('span_id')] },
        ],
      },
    ]);

    expect(compareLogConsumerFieldCooccurrence({ before, after, consumers: [consumer] })).toEqual({
      validatorVersion: LOG_CONSUMER_FIELD_COOCCURRENCE_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'missing-combination',
          consumerId: 'warehouse_sink',
          schemaVersion: 'consumer-3',
          event: 'request',
          fields: ['span_id', 'trace_id'],
          state: 'newly-incompatible',
        },
      ],
    });
  });

  it('does not treat optional or nullable fields as guaranteed and reports unknown inventories as inconclusive', () => {
    const before = inventory('2.0.0', [
      {
        name: 'request',
        variants: [
          { id: 'optional', fields: [field('trace_id', false), field('span_id')] },
          { id: 'nullable', fields: [field('trace_id'), field('span_id', true, true)] },
        ],
      },
    ]);
    const input = {
      before,
      after: before,
      consumers: [
        {
          id: 'sink',
          schemaVersion: 'v2',
          combinations: [{ event: 'request', fields: ['trace_id', 'span_id'] }],
        },
      ],
    };
    expect(compareLogConsumerFieldCooccurrence(input).diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing-combination',
        state: 'existing-mismatch',
        fields: ['span_id', 'trace_id'],
      }),
    ]);
    expect(
      compareLogConsumerFieldCooccurrence({
        ...input,
        before: inventory('2.0.0', before.contract.events, false),
      }),
    ).toMatchObject({
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('matches the event name across contract versions and keeps consumer schema identity', () => {
    const before = inventory('consumer-log-7', [
      { name: 'request', variants: [{ id: 'v1', fields: [field('left'), field('right')] }] },
    ]);
    const after = inventory('consumer-log-8', [
      {
        name: 'request',
        variants: [
          { id: 'v2-left', fields: [field('left')] },
          { id: 'v2-right', fields: [field('right')] },
        ],
      },
    ]);
    expect(
      compareLogConsumerFieldCooccurrence({
        before,
        after,
        consumers: [
          {
            id: 'sink',
            schemaVersion: 'consumer-schema-8',
            combinations: [{ event: 'request', fields: ['left', 'right'] }],
          },
        ],
      }).diagnostics,
    ).toEqual([
      expect.objectContaining({
        consumerId: 'sink',
        schemaVersion: 'consumer-schema-8',
        event: 'request',
        state: 'newly-incompatible',
      }),
    ]);
  });

  it('rejects duplicate variant and combination identities', () => {
    const duplicateVariant = inventory('1.0.0', [
      {
        name: 'request',
        variants: [
          { id: 'same', fields: [] },
          { id: 'same', fields: [] },
        ],
      },
    ]);
    expect(() =>
      compareLogConsumerFieldCooccurrence({
        before: duplicateVariant,
        after: duplicateVariant,
        consumers: [],
      }),
    ).toThrow('invalid input');
    const valid = inventory('1.0.0', [{ name: 'request', variants: [{ id: 'v1', fields: [] }] }]);
    expect(() =>
      compareLogConsumerFieldCooccurrence({
        before: valid,
        after: valid,
        consumers: [
          {
            id: 'sink',
            schemaVersion: 'v1',
            combinations: [
              { event: 'request', fields: ['a', 'b'] },
              { event: 'request', fields: ['b', 'a'] },
            ],
          },
        ],
      }),
    ).toThrow('invalid input');
  });
});
