import { describe, expect, it } from 'vitest';
import type { StructuredLogContract } from '../src/structured-log-contract.js';
import {
  LOG_CONSUMER_CONTRACTS_VERSION,
  compareLogConsumerContracts,
  type LogConsumer,
} from '../src/log-consumer-contracts.js';

const before: StructuredLogContract = {
  version: '1.0.0',
  events: [
    {
      name: 'request',
      fields: [
        { name: 'id', type: 'string', required: true, nullable: false },
        { name: 'note', type: 'string', required: true, nullable: false },
      ],
    },
    { name: 'job', fields: [{ name: 'status', type: 'string', required: true, nullable: false }] },
  ],
};

const inventory = (contract: StructuredLogContract, complete = true) => ({ complete, contract });
const consumer = (
  id: string,
  event: string,
  field: string,
  requiresNonNull = true,
): LogConsumer => ({
  id,
  schemaVersion: 'consumer-2',
  requirements: [{ event, field, requiresNonNull }],
});

describe('log consumer contracts', () => {
  it('reports a newly optional or nullable guarantee only for consumers that require non-null values', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'request',
          fields: [
            { name: 'id', type: 'string', required: false, nullable: false },
            { name: 'note', type: 'string', required: true, nullable: true },
          ],
        },
        before.events[1]!,
      ],
    };
    expect(
      compareLogConsumerContracts({
        before: inventory(before),
        after: inventory(after),
        consumers: [
          consumer('consumer-a', 'request', 'id'),
          consumer('consumer-null-ok', 'request', 'note', false),
        ],
      }),
    ).toEqual({
      validatorVersion: LOG_CONSUMER_CONTRACTS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'not-guaranteed',
          consumerId: 'consumer-a',
          schemaVersion: 'consumer-2',
          event: 'request',
          field: 'id',
          state: 'newly-incompatible',
        },
      ],
    });
  });

  it('keeps two consumers of one field independent and scopes a same named field to its event', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'request',
          fields: [{ name: 'id', type: 'string', required: false, nullable: false }],
        },
        { name: 'job', fields: [{ name: 'id', type: 'string', required: true, nullable: false }] },
      ],
    };
    const result = compareLogConsumerContracts({
      before: inventory(before),
      after: inventory(after),
      consumers: [
        consumer('consumer-a', 'request', 'id'),
        consumer('consumer-b', 'request', 'id'),
        consumer('consumer-job', 'job', 'id'),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        consumerId: 'consumer-a',
        event: 'request',
        field: 'id',
      }),
      expect.objectContaining({
        consumerId: 'consumer-b',
        event: 'request',
        field: 'id',
      }),
    ]);
  });

  it('distinguishes missing declarations from unknown partial inventories and retains existing mismatches', () => {
    const old: StructuredLogContract = {
      version: '0.9.0',
      events: [
        {
          name: 'request',
          fields: [{ name: 'id', type: 'string', required: false, nullable: false }],
        },
        { name: 'gone', fields: [{ name: 'id', type: 'string', required: true, nullable: false }] },
      ],
    };
    const after: StructuredLogContract = { version: '2.0.0', events: [] };
    const result = compareLogConsumerContracts({
      before: inventory(old),
      after: inventory(after),
      consumers: [
        consumer('consumer-old', 'request', 'id'),
        consumer('consumer-new', 'gone', 'id'),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing-event',
        consumerId: 'consumer-new',
        state: 'newly-incompatible',
      }),
      expect.objectContaining({
        code: 'missing-event',
        consumerId: 'consumer-old',
        state: 'existing-mismatch',
      }),
    ]);

    expect(
      compareLogConsumerContracts({
        before: inventory(old, false),
        after: inventory(after),
        consumers: [consumer('consumer-old', 'request', 'id')],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('rejects malformed bounded input even when an inventory is incomplete', () => {
    expect(() =>
      compareLogConsumerContracts({
        before: inventory(before, false),
        after: inventory(before),
        consumers: [consumer('bad/id', 'request', 'id')],
      }),
    ).toThrow('invalid input');
  });
});
