import { describe, expect, it } from 'vitest';
import {
  compareLogTimestampContracts,
  type LogTimestampConsumer,
  type LogTimestampInventory,
} from '../src/log-timestamp-contract.js';

const inventory = (
  version: string,
  encoding: LogTimestampInventory['contract']['events'][number]['fields'][number]['encoding'],
  complete = true,
): LogTimestampInventory => ({
  complete,
  contract: {
    version,
    events: [
      {
        name: 'request',
        fields: [{ name: 'at', type: encoding.format === 'epoch' ? 'number' : 'string', encoding }],
      },
    ],
  },
});
const consumer = (
  acceptedEncodings: LogTimestampConsumer['requirements'][number]['acceptedEncodings'],
  schemaVersion = 'consumer-v1',
): LogTimestampConsumer => ({
  id: 'warehouse',
  schemaVersion,
  requirements: [{ event: 'request', field: 'at', acceptedEncodings }],
});
const seconds = { format: 'epoch', epochUnit: 'seconds' } as const;
const millis = { format: 'epoch', epochUnit: 'milliseconds' } as const;
const local = { format: 'iso8601', zone: 'local' } as const;
const offset = { format: 'iso8601', zone: 'offset-required' } as const;

describe('log timestamp contracts', () => {
  it('detects epoch seconds to milliseconds while primitive type remains numeric', () => {
    const result = compareLogTimestampContracts({
      before: inventory('1.0.0', seconds),
      after: inventory('2.0.0', millis),
      consumers: [consumer([seconds])],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'incompatible-encoding',
        event: 'request',
        field: 'at',
        consumerId: 'warehouse',
        state: 'newly-incompatible',
      }),
    ]);
  });

  it('detects local text replacing offset-required text while type remains string', () => {
    const result = compareLogTimestampContracts({
      before: inventory('1.0.0', offset),
      after: inventory('2.0.0', local),
      consumers: [consumer([offset])],
    });
    expect(result.diagnostics[0]).toMatchObject({ code: 'incompatible-encoding' });
  });

  it('accepts any declared consumer format and isolates consumer schema versions', () => {
    const result = compareLogTimestampContracts({
      before: inventory('1.0.0', seconds),
      after: inventory('2.0.0', millis),
      consumers: [consumer([seconds, millis], 'consumer-v2'), consumer([seconds], 'consumer-v1')],
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      consumerId: 'warehouse',
      schemaVersion: 'consumer-v1',
      state: 'newly-incompatible',
    });
  });

  it('distinguishes unresolved metadata, pre-existing mismatches and incomplete inventories', () => {
    const unresolved = { format: 'epoch' } as const;
    const result = compareLogTimestampContracts({
      before: inventory('1.0.0', offset),
      after: inventory('2.0.0', unresolved),
      consumers: [consumer([offset])],
    });
    expect(result.diagnostics[0]).toMatchObject({
      code: 'unresolved-format',
      state: 'newly-incompatible',
    });
    const existing = compareLogTimestampContracts({
      before: inventory('1.0.0', local),
      after: inventory('2.0.0', local),
      consumers: [consumer([offset])],
    });
    expect(existing.diagnostics[0]).toMatchObject({
      code: 'incompatible-encoding',
      state: 'existing-mismatch',
    });
    expect(
      compareLogTimestampContracts({
        before: inventory('1.0.0', seconds, false),
        after: inventory('2.0.0', millis),
        consumers: [consumer([seconds])],
      }).status,
    ).toBe('inconclusive');
  });

  it('rejects incomplete consumer declarations and never returns raw values', () => {
    expect(() =>
      compareLogTimestampContracts({
        before: inventory('1.0.0', seconds),
        after: inventory('2.0.0', millis),
        consumers: [consumer([])],
      }),
    ).toThrow('invalid input');
    expect(
      JSON.stringify(
        compareLogTimestampContracts({
          before: inventory('1.0.0', seconds),
          after: inventory('2.0.0', millis),
          consumers: [consumer([seconds])],
        }),
      ),
    ).not.toContain('raw-value');
  });
});
