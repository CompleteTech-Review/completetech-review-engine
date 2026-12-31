import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_REQUIRED_ENUM_VERSION,
  compareLogConsumerRequiredEnum,
  type LogEnumProducerContract,
} from '../src/log-consumer-required-enum.js';

const contract = (
  version: string,
  events: LogEnumProducerContract['events'],
): LogEnumProducerContract => ({ version, events });
const inventory = (value: LogEnumProducerContract, complete = true) => ({
  complete,
  contract: value,
});
const event = (name: string, fieldName: string, values?: string[]) => ({
  name,
  fields: [
    {
      name: fieldName,
      type: 'string' as const,
      required: true,
      nullable: false,
      ...(values === undefined ? {} : { enum: values }),
    },
  ],
});
const consumer = (id: string, eventName: string, field: string, equals: string) => ({
  id,
  schemaVersion: 'consumer-1',
  filters: [{ event: eventName, field, equals }],
});

describe('log consumer required enum', () => {
  it('reports each independently pinned literal removed from a retained closed enum', () => {
    const before = contract('1.0.0', [event('request', 'status', ['queued', 'ready', 'done'])]);
    const after = contract('2.0.0', [event('request', 'status', ['done'])]);
    expect(
      compareLogConsumerRequiredEnum({
        before: inventory(before),
        after: inventory(after),
        consumers: [
          consumer('consumer-b', 'request', 'status', 'ready'),
          consumer('consumer-a', 'request', 'status', 'queued'),
        ],
      }),
    ).toEqual({
      validatorVersion: LOG_CONSUMER_REQUIRED_ENUM_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'required-value-unreachable',
          consumerId: 'consumer-a',
          schemaVersion: 'consumer-1',
          event: 'request',
          field: 'status',
        },
        {
          code: 'required-value-unreachable',
          consumerId: 'consumer-b',
          schemaVersion: 'consumer-1',
          event: 'request',
          field: 'status',
        },
      ],
    });
  });

  it('ignores reordered and additive enums, open domains, and removals under another event', () => {
    const before = contract('1.0.0', [
      event('request', 'state', ['a', 'b']),
      event('job', 'state', ['a', 'b']),
    ]);
    const after = contract('2.0.0', [
      event('job', 'state', ['b']),
      event('request', 'state', ['c', 'b', 'a']),
    ]);
    expect(
      compareLogConsumerRequiredEnum({
        before: inventory(before),
        after: inventory(after),
        consumers: [consumer('c', 'request', 'state', 'a')],
      }).diagnostics,
    ).toEqual([]);
    const narrowed = contract('2.1.0', [event('request', 'state', ['b']), event('job', 'state')]);
    expect(
      compareLogConsumerRequiredEnum({
        before: inventory(before),
        after: inventory(narrowed),
        consumers: [consumer('c', 'request', 'state', 'a'), consumer('j', 'job', 'state', 'a')],
      }).diagnostics,
    ).toEqual([
      {
        code: 'required-value-unreachable',
        consumerId: 'c',
        schemaVersion: 'consumer-1',
        event: 'request',
        field: 'state',
      },
    ]);
  });

  it('is inconclusive for incomplete inventories after validating supplied data', () => {
    const source = contract('1.0.0', [event('request', 'status', ['ready'])]);
    expect(
      compareLogConsumerRequiredEnum({
        before: inventory(source, false),
        after: inventory(source),
        consumers: [consumer('c', 'request', 'status', 'ready')],
      }),
    ).toMatchObject({
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(() =>
      compareLogConsumerRequiredEnum({
        before: inventory(source, false),
        after: inventory(source),
        consumers: [consumer('bad/id', 'request', 'status', 'ready')],
      }),
    ).toThrow('invalid input');
  });

  it('rejects malformed enum types, duplicate values, and duplicate identities', () => {
    const invalid = contract('1.0.0', [
      {
        name: 'request',
        fields: [
          { name: 'status', type: 'string', required: true, nullable: false, enum: ['a', 'a'] },
        ],
      },
    ]);
    const valid = contract('2.0.0', [event('request', 'status', ['a'])]);
    expect(() =>
      compareLogConsumerRequiredEnum({
        before: inventory(invalid),
        after: inventory(valid),
        consumers: [],
      }),
    ).toThrow('invalid input');
    const badType = contract('1.0.0', [
      {
        name: 'request',
        fields: [{ name: 'status', type: 'string', required: true, nullable: false, enum: [1] }],
      },
    ]);
    expect(() =>
      compareLogConsumerRequiredEnum({
        before: inventory(badType),
        after: inventory(valid),
        consumers: [],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareLogConsumerRequiredEnum({
        before: inventory(valid),
        after: inventory(valid),
        consumers: [
          consumer('c', 'request', 'status', 'a'),
          consumer('c', 'request', 'status', 'a'),
        ],
      }),
    ).toThrow('invalid input');
  });
});
