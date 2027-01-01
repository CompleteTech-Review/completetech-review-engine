import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_ENUM_COMBINATIONS_VERSION,
  compareLogConsumerEnumCombinations,
  type LogEnumCombinationConsumer,
  type LogEnumProducerInventory,
} from '../src/log-consumer-enum-combinations.js';

const obs = (
  scope: string,
  pairs: readonly { first: string; second: string }[],
  swapped = false,
) => ({
  scope,
  event: 'request',
  firstField: swapped ? 'region' : 'channel',
  secondField: swapped ? 'channel' : 'region',
  allowedPairs: swapped
    ? pairs.map(({ first, second }) => ({ first: second, second: first }))
    : pairs,
});
const inventory = (
  version: string,
  observations: LogEnumProducerInventory['observations'],
  complete = true,
) => ({
  complete,
  version,
  observations,
});
const consumer = (
  id: string,
  scope: string,
  allowedPairs: LogEnumCombinationConsumer['allowedPairs'],
  swapped = false,
): LogEnumCombinationConsumer => ({
  id,
  schemaVersion: 'consumer-1',
  scope,
  event: 'request',
  firstField: swapped ? 'region' : 'channel',
  secondField: swapped ? 'channel' : 'region',
  allowedPairs: swapped
    ? allowedPairs.map(({ first, second }) => ({ first: second, second: first }))
    : allowedPairs,
});

describe('log consumer enum combinations', () => {
  it('finds a newly rejected explicit pair when both individual enum sets are unchanged and field order is swapped', () => {
    const oldPairs = [
      { first: 'web', second: 'us' },
      { first: 'mobile', second: 'eu' },
    ];
    const nextPairs = [...oldPairs, { first: 'web', second: 'eu' }];
    const result = compareLogConsumerEnumCombinations({
      before: inventory('1.0.0', [obs('billing', oldPairs)]),
      after: inventory('2.0.0', [obs('billing', nextPairs, true)]),
      consumers: [consumer('retained', 'billing', oldPairs, true)],
    });
    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_ENUM_COMBINATIONS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'rejected-pair',
          consumerId: 'retained',
          schemaVersion: 'consumer-1',
          scope: 'billing',
          event: 'request',
          firstField: 'channel',
          secondField: 'region',
          firstValue: 'web',
          secondValue: 'eu',
          state: 'newly-incompatible',
        },
      ],
    });
  });

  it('retains prior incompatibility and accepts a consumer that widened to the producer pairs', () => {
    const oldPairs = [
      { first: 'web', second: 'us' },
      { first: 'mobile', second: 'eu' },
    ];
    const nextPairs = [...oldPairs, { first: 'web', second: 'eu' }];
    const result = compareLogConsumerEnumCombinations({
      before: inventory('1.0.0', [obs('billing', oldPairs)]),
      after: inventory('2.0.0', [obs('billing', nextPairs)]),
      consumers: [
        consumer('old-mismatch', 'billing', [{ first: 'mobile', second: 'eu' }]),
        consumer('widened', 'billing', nextPairs),
      ],
    });
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          consumerId: 'old-mismatch',
          firstValue: 'web',
          secondValue: 'us',
          state: 'existing-mismatch',
        }),
        expect.objectContaining({
          consumerId: 'old-mismatch',
          firstValue: 'web',
          secondValue: 'eu',
          state: 'newly-incompatible',
        }),
      ]),
    );
  });

  it('keeps equal event names in different scopes separate', () => {
    const result = compareLogConsumerEnumCombinations({
      before: inventory('1.0.0', [
        obs('billing', [{ first: 'web', second: 'us' }]),
        obs('identity', [{ first: 'web', second: 'us' }]),
      ]),
      after: inventory('2.0.0', [
        obs('billing', [
          { first: 'web', second: 'us' },
          { first: 'web', second: 'eu' },
        ]),
        obs('identity', [{ first: 'web', second: 'us' }]),
      ]),
      consumers: [
        consumer('billing-reader', 'billing', [{ first: 'web', second: 'us' }]),
        consumer('identity-reader', 'identity', [{ first: 'web', second: 'us' }]),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ consumerId: 'billing-reader', scope: 'billing' }),
    ]);
  });

  it('does not infer pairs from individual values and treats absent pair data as inconclusive', () => {
    const result = compareLogConsumerEnumCombinations({
      before: inventory('1.0.0', [
        obs('billing', [
          { first: 'web', second: 'us' },
          { first: 'mobile', second: 'eu' },
        ]),
      ]),
      after: inventory('2.0.0', [
        obs('billing', [
          { first: 'web', second: 'us' },
          { first: 'mobile', second: 'eu' },
        ]),
      ]),
      consumers: [
        consumer('retained', 'billing', [
          { first: 'web', second: 'us' },
          { first: 'mobile', second: 'eu' },
        ]),
      ],
    });
    expect(result.diagnostics).toEqual([]);
    expect(
      compareLogConsumerEnumCombinations({
        before: inventory('1.0.0', []),
        after: inventory('2.0.0', [obs('billing', [])]),
        consumers: [consumer('retained', 'billing', [])],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('rejects duplicate or overlong pair input with a generic error', () => {
    const duplicate = [
      { first: 'web', second: 'us' },
      { first: 'web', second: 'us' },
    ];
    expect(() =>
      compareLogConsumerEnumCombinations({
        before: inventory('1.0.0', [obs('billing', duplicate)]),
        after: inventory('2.0.0', [obs('billing', [])]),
        consumers: [],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareLogConsumerEnumCombinations({
        before: inventory('1.0.0', [obs('billing', [{ first: 'x'.repeat(257), second: 'us' }])]),
        after: inventory('2.0.0', [obs('billing', [])]),
        consumers: [],
      }),
    ).toThrow('invalid input');
  });
});
