import { describe, expect, it } from 'vitest';
import {
  LOG_NUMERIC_CONSUMER_RANGE_VERSION,
  compareLogNumericConsumerRanges,
  type LogNumericConsumer,
  type LogNumericInventory,
} from '../src/log-numeric-consumer-range.js';

const inventory = (
  version: string,
  ranges: LogNumericInventory['ranges'],
  complete = true,
): LogNumericInventory => ({
  complete,
  contract: {
    version,
    events: [
      {
        name: 'request',
        fields: [{ name: 'latency', type: 'number', required: true, nullable: false }],
      },
      {
        name: 'renamed',
        fields: [{ name: 'latency', type: 'number', required: true, nullable: false }],
      },
    ],
  },
  ranges,
});

const producerRange = (lower: number | null, upper: number | null, event = 'request') => ({
  event,
  field: 'latency',
  lower,
  upper,
});
const consumer = (
  id: string,
  lower: number | null,
  upper: number | null,
  event = 'request',
): LogNumericConsumer => ({
  id,
  schemaVersion: 'reader-1',
  ranges: [{ event, field: 'latency', lower, upper }],
});

describe('log numeric consumer ranges', () => {
  it('reports widened producer bounds and treats equal endpoints as compatible', () => {
    const result = compareLogNumericConsumerRanges({
      before: inventory('1.0.0', [producerRange(0, 10)]),
      after: inventory('2.0.0', [producerRange(-1, 10)]),
      consumers: [consumer('reader', 0, 10)],
    });
    expect(result).toEqual({
      validatorVersion: LOG_NUMERIC_CONSUMER_RANGE_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'range-exceeds-reader',
          consumerId: 'reader',
          schemaVersion: 'reader-1',
          event: 'request',
          field: 'latency',
          state: 'newly-incompatible',
          producerRange: { lower: -1, upper: 10 },
          readerRange: { lower: 0, upper: 10 },
        },
      ],
    });
  });

  it('detects removed limits and distinguishes an explicit unbounded range from no observation', () => {
    expect(
      compareLogNumericConsumerRanges({
        before: inventory('1.0.0', [producerRange(0, 10)]),
        after: inventory('2.0.0', [producerRange(null, null)]),
        consumers: [consumer('bounded', 0, 10)],
      }).diagnostics,
    ).toEqual([
      expect.objectContaining({
        code: 'range-exceeds-reader',
        producerRange: { lower: null, upper: null },
        state: 'newly-incompatible',
      }),
    ]);
    expect(
      compareLogNumericConsumerRanges({
        before: inventory('1.0.0', []),
        after: inventory('2.0.0', []),
        consumers: [consumer('bounded', 0, 10)],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(
      compareLogNumericConsumerRanges({
        before: inventory('1.0.0', []),
        after: inventory('2.0.0', []),
        consumers: [consumer('any', null, null)],
      }),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('keeps consumers independent and accepts an unbounded reader', () => {
    const result = compareLogNumericConsumerRanges({
      before: inventory('1.0.0', [producerRange(0, 10)]),
      after: inventory('2.0.0', [producerRange(-5, 20)]),
      consumers: [consumer('tight', 0, 10), consumer('wide', -5, 20), consumer('any', null, null)],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ consumerId: 'tight', state: 'newly-incompatible' }),
    ]);
  });

  it('does not transfer observations across renamed event identities', () => {
    const after: LogNumericInventory = {
      complete: true,
      contract: {
        version: '2.0.0',
        events: [
          {
            name: 'renamed',
            fields: [{ name: 'latency', type: 'number', required: true, nullable: false }],
          },
        ],
      },
      ranges: [producerRange(-2, 12, 'renamed')],
    };
    const result = compareLogNumericConsumerRanges({
      before: inventory('1.0.0', [producerRange(-1, 11)]),
      after,
      consumers: [consumer('reader', 0, 10)],
    });
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('retains mismatches that were already present before the change', () => {
    const result = compareLogNumericConsumerRanges({
      before: inventory('1.0.0', [producerRange(-1, 11)]),
      after: inventory('2.0.0', [producerRange(-2, 12)]),
      consumers: [consumer('reader', 0, 10)],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ state: 'existing-mismatch', event: 'request', field: 'latency' }),
    ]);
  });

  it('rejects malformed and reversed ranges', () => {
    const malformed = inventory('1.0.0', [{ ...producerRange(1, 2), lower: 3 }]);
    expect(() =>
      compareLogNumericConsumerRanges({
        before: malformed,
        after: inventory('2.0.0', [producerRange(0, 2)]),
        consumers: [consumer('reader', 0, 2)],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareLogNumericConsumerRanges({
        before: inventory('1.0.0', [producerRange(0, 2)]),
        after: inventory('2.0.0', [producerRange(0, 2)]),
        consumers: [consumer('reader', 3, 2)],
      }),
    ).toThrow('invalid input');
  });
});
