import { describe, expect, it } from 'vitest';
import type { StructuredLogContract } from '../src/structured-log-contract.js';
import {
  LOG_CONSUMER_TYPE_COMPATIBILITY_VERSION,
  compareLogConsumerTypeCompatibility,
  type LogConsumerType,
  type LogTypeConsumer,
} from '../src/log-consumer-type-compatibility.js';

const contract = (
  version: string,
  event = 'request',
  type: LogConsumerType = 'string',
): StructuredLogContract => ({
  version,
  events: [{ name: event, fields: [{ name: 'id', type, required: true, nullable: false }] }],
});
const inventory = (
  version: string,
  event = 'request',
  type: LogConsumerType = 'string',
  complete = true,
) => ({
  complete,
  contract: contract(version, event, type),
});
const consumer = (id: string, acceptedTypes: readonly LogConsumerType[]): LogTypeConsumer => ({
  id,
  schemaVersion: `${id}-v2`,
  requirements: [{ event: 'request', field: 'id', acceptedTypes }],
});

describe('log consumer type compatibility', () => {
  it('reports newly unsupported and pre-existing types per consumer with versions and both types', () => {
    const result = compareLogConsumerTypeCompatibility({
      before: inventory('1.0.0', 'request', 'string'),
      after: inventory('2.0.0', 'request', 'number'),
      consumers: [consumer('accepts-number', ['number']), consumer('accepts-string', ['string'])],
    });
    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_TYPE_COMPATIBILITY_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'unsupported-type',
          consumerId: 'accepts-string',
          schemaVersion: 'accepts-string-v2',
          event: 'request',
          field: 'id',
          beforeType: 'string',
          afterType: 'number',
          state: 'newly-incompatible',
        },
      ],
    });
  });

  it('reports a mismatch already present before the change and no diagnostic for an unchanged type', () => {
    const result = compareLogConsumerTypeCompatibility({
      before: inventory('1.0.0', 'request', 'number'),
      after: inventory('2.0.0', 'request', 'number'),
      consumers: [consumer('strings-only', ['string']), consumer('numbers', ['number'])],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-type',
        consumerId: 'strings-only',
        schemaVersion: 'strings-only-v2',
        event: 'request',
        field: 'id',
        beforeType: 'number',
        afterType: 'number',
        state: 'existing-mismatch',
      },
    ]);
  });

  it('treats renamed events as missing and incomplete inventories as inconclusive', () => {
    expect(
      compareLogConsumerTypeCompatibility({
        before: inventory('1.0.0'),
        after: inventory('2.0.0', 'renamed'),
        consumers: [consumer('c', ['string'])],
      }).diagnostics,
    ).toEqual([]);
    expect(
      compareLogConsumerTypeCompatibility({
        before: inventory('1.0.0', 'request', 'string', false),
        after: inventory('2.0.0', 'request', 'number'),
        consumers: [consumer('c', ['string'])],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('rejects duplicate requirements and malformed accepted type sets', () => {
    const duplicate: LogTypeConsumer = {
      ...consumer('c', ['string']),
      requirements: [
        { event: 'request', field: 'id', acceptedTypes: ['string'] },
        { event: 'request', field: 'id', acceptedTypes: ['number'] },
      ],
    };
    expect(() =>
      compareLogConsumerTypeCompatibility({
        before: inventory('1'),
        after: inventory('2'),
        consumers: [duplicate],
      }),
    ).toThrow('invalid input');
    const invalid = consumer('c', ['string']);
    (invalid.requirements[0]!.acceptedTypes as LogConsumerType[]).push('string');
    expect(() =>
      compareLogConsumerTypeCompatibility({
        before: inventory('1'),
        after: inventory('2'),
        consumers: [invalid],
      }),
    ).toThrow('invalid input');
  });

  it('returns stable diagnostics when inventories and consumers are reordered', () => {
    const input = {
      before: {
        complete: true,
        contract: {
          version: '1',
          events: [
            {
              name: 'z',
              fields: [{ name: 'id', type: 'string' as const, required: true, nullable: false }],
            },
            {
              name: 'request',
              fields: [{ name: 'id', type: 'string' as const, required: true, nullable: false }],
            },
          ],
        },
      },
      after: {
        complete: true,
        contract: {
          version: '2',
          events: [
            {
              name: 'request',
              fields: [{ name: 'id', type: 'boolean' as const, required: true, nullable: false }],
            },
            {
              name: 'z',
              fields: [{ name: 'id', type: 'number' as const, required: true, nullable: false }],
            },
          ],
        },
      },
      consumers: [consumer('z-consumer', ['string']), consumer('a-consumer', ['string'])],
    };
    const first = compareLogConsumerTypeCompatibility(input);
    const reversed = compareLogConsumerTypeCompatibility({
      before: {
        ...input.before,
        contract: { ...input.before.contract, events: [...input.before.contract.events].reverse() },
      },
      after: {
        ...input.after,
        contract: { ...input.after.contract, events: [...input.after.contract.events].reverse() },
      },
      consumers: [...input.consumers].reverse(),
    });
    expect(reversed).toEqual(first);
  });
});
