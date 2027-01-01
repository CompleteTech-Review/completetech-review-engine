import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_NUMERIC_PRECISION_VERSION,
  compareLogConsumerNumericPrecision,
  type LogConsumerNumericInventory,
  type LogConsumerNumericPrecisionConsumer,
  type LogNumericRepresentation,
  type LogNumericSourceLocation,
  type LogProducerIntegerField,
} from '../src/log-consumer-numeric-precision.js';

const loc = (path: string, line: number, column?: number): LogNumericSourceLocation =>
  column === undefined ? { path, line } : { path, line, column };

const inventory = (
  version: string,
  streams: LogConsumerNumericInventory['contract']['streams'],
  complete = true,
): LogConsumerNumericInventory => ({
  complete,
  contract: { version, streams },
});

const field = (
  path: readonly string[],
  bounds: { min: string; max: string } | null,
  location: LogNumericSourceLocation = loc('schema/producer.json', 10),
): LogProducerIntegerField => ({ path, bounds, location });

const stream = (name: string, fields: readonly LogProducerIntegerField[], complete = true) => ({
  name,
  complete,
  fields,
});

const consumer = (
  id: string,
  targetStream: string,
  path: readonly string[],
  representation: LogNumericRepresentation = 'binary64_integer',
  location: LogNumericSourceLocation = loc(`consumers/${id}.json`, 5),
): LogConsumerNumericPrecisionConsumer => ({
  id,
  schemaVersion: 'v1',
  requirements: [{ stream: targetStream, path, representation, location }],
});

describe('log consumer numeric precision', () => {
  it('detects newly incompatible expansion past both positive and negative safe integer boundaries', () => {
    const result = compareLogConsumerNumericPrecision({
      before: inventory('1.0', [
        stream('audit', [
          field(['pos', 'id'], { min: '0', max: '9007199254740992' }, loc('schema/old.json', 10)),
          field(['neg', 'id'], { min: '-9007199254740992', max: '0' }, loc('schema/old.json', 20)),
        ]),
      ]),
      after: inventory('2.0', [
        stream('audit', [
          field(
            ['pos', 'id'],
            { min: '0', max: '9007199254740993' },
            loc('schema/new.json', 11, 4),
          ),
          field(
            ['neg', 'id'],
            { min: '-9007199254740993', max: '0' },
            loc('schema/new.json', 21, 4),
          ),
        ]),
      ]),
      consumers: [
        consumer('pos-reader', 'audit', ['pos', 'id'], 'binary64_integer', loc('c/pos.json', 3)),
        consumer('neg-reader', 'audit', ['neg', 'id'], 'binary64_integer', loc('c/neg.json', 7)),
      ],
    });

    expect(result.validatorVersion).toBe(LOG_CONSUMER_NUMERIC_PRECISION_VERSION);
    expect(result.beforeVersion).toBe('1.0');
    expect(result.afterVersion).toBe('2.0');
    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'binary64-precision-loss',
        state: 'newly-incompatible',
        consumerId: 'neg-reader',
        schemaVersion: 'v1',
        stream: 'audit',
        path: ['neg', 'id'],
        witness: '-9007199254740993',
        beforeBounds: { min: '-9007199254740992', max: '0' },
        afterBounds: { min: '-9007199254740993', max: '0' },
        sourceLocations: {
          producerBefore: loc('schema/old.json', 20),
          producerAfter: loc('schema/new.json', 21, 4),
          consumer: loc('c/neg.json', 7),
        },
      },
      {
        code: 'binary64-precision-loss',
        state: 'newly-incompatible',
        consumerId: 'pos-reader',
        schemaVersion: 'v1',
        stream: 'audit',
        path: ['pos', 'id'],
        witness: '9007199254740993',
        beforeBounds: { min: '0', max: '9007199254740992' },
        afterBounds: { min: '0', max: '9007199254740993' },
        sourceLocations: {
          producerBefore: loc('schema/old.json', 10),
          producerAfter: loc('schema/new.json', 11, 4),
          consumer: loc('c/pos.json', 3),
        },
      },
    ]);
  });

  it('treats exact representable large singletons as compatible for both signs and finds interior gaps', () => {
    const exactMax = ((2n ** 53n - 1n) * 2n ** 971n).toString();
    const negExactMax = `-${exactMax}`;
    const powerOfTwo = (2n ** 60n).toString();
    const negPowerOfTwo = `-${powerOfTwo}`;

    const result = compareLogConsumerNumericPrecision({
      before: inventory('1.0', [
        stream('metrics', [
          field(['pos_even'], { min: '9007199254740994', max: '9007199254740994' }),
          field(['neg_even'], { min: '-9007199254740994', max: '-9007199254740994' }),
          field(['pos_pow2'], { min: powerOfTwo, max: powerOfTwo }),
          field(['neg_pow2'], { min: negPowerOfTwo, max: negPowerOfTwo }),
          field(['pos_max'], { min: exactMax, max: exactMax }),
          field(['neg_max'], { min: negExactMax, max: negExactMax }),
          field(['pos_gap'], { min: '9007199254740994', max: '9007199254740994' }),
          field(['neg_gap'], { min: '-9007199254740994', max: '-9007199254740994' }),
        ]),
      ]),
      after: inventory('2.0', [
        stream('metrics', [
          field(['pos_even'], { min: '9007199254740994', max: '9007199254740994' }),
          field(['neg_even'], { min: '-9007199254740994', max: '-9007199254740994' }),
          field(['pos_pow2'], { min: powerOfTwo, max: powerOfTwo }),
          field(['neg_pow2'], { min: negPowerOfTwo, max: negPowerOfTwo }),
          field(['pos_max'], { min: exactMax, max: exactMax }),
          field(['neg_max'], { min: negExactMax, max: negExactMax }),
          field(['pos_gap'], { min: '9007199254740994', max: '9007199254740996' }),
          field(['neg_gap'], { min: '-9007199254740996', max: '-9007199254740994' }),
        ]),
      ]),
      consumers: [
        consumer('c1', 'metrics', ['pos_even']),
        consumer('c2', 'metrics', ['neg_even']),
        consumer('c3', 'metrics', ['pos_pow2']),
        consumer('c4', 'metrics', ['neg_pow2']),
        consumer('c5', 'metrics', ['pos_max']),
        consumer('c6', 'metrics', ['neg_max']),
        consumer('c7', 'metrics', ['pos_gap']),
        consumer('c8', 'metrics', ['neg_gap']),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'binary64-precision-loss',
        state: 'newly-incompatible',
        path: ['neg_gap'],
        witness: '-9007199254740995',
      }),
      expect.objectContaining({
        code: 'binary64-precision-loss',
        state: 'newly-incompatible',
        path: ['pos_gap'],
        witness: '9007199254740995',
      }),
    ]);
  });

  it('flags binary64 overflow singletons beyond MAX_VALUE', () => {
    const overflow = ((2n ** 53n - 1n) * 2n ** 971n + 1n).toString();
    const result = compareLogConsumerNumericPrecision({
      before: inventory('1.0', [stream('s', [field(['n'], { min: '0', max: '10' })])]),
      after: inventory('2.0', [stream('s', [field(['n'], { min: overflow, max: overflow })])]),
      consumers: [consumer('reader', 's', ['n'])],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'binary64-precision-loss',
        state: 'newly-incompatible',
        witness: overflow,
      }),
    ]);
  });

  it('distinguishes previously incompatible ranges from newly incompatible ones', () => {
    const result = compareLogConsumerNumericPrecision({
      before: inventory('1.0', [
        stream('events', [field(['seq'], { min: '0', max: '9007199254740993' })]),
      ]),
      after: inventory('2.0', [
        stream('events', [field(['seq'], { min: '-9007199254740995', max: '9007199254740995' })]),
      ]),
      consumers: [consumer('reader', 'events', ['seq'])],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'binary64-precision-loss',
        state: 'existing-mismatch',
        consumerId: 'reader',
        stream: 'events',
        path: ['seq'],
        witness: '-9007199254740995',
      }),
    ]);
  });

  it('matches exact stream and field paths and ignores unrelated or non-binary64 consumers', () => {
    const result = compareLogConsumerNumericPrecision({
      before: inventory('1.0', [
        stream('events', [
          field(['a', 'id'], { min: '0', max: '100' }),
          field(['b', 'id'], { min: '0', max: '100' }),
        ]),
      ]),
      after: inventory('2.0', [
        stream('events', [
          field(['a', 'id'], { min: '0', max: '9007199254740999' }),
          field(['b', 'id'], { min: '0', max: '100' }),
        ]),
      ]),
      consumers: [
        consumer('exact-binary64', 'events', ['a', 'id'], 'binary64_integer'),
        consumer('exact-string', 'events', ['a', 'id'], 'string_decimal'),
        consumer('exact-bigint', 'events', ['a', 'id'], 'exact_integer'),
        consumer('other-parent', 'events', ['b', 'id'], 'binary64_integer'),
        consumer('other-stream', 'other', ['a', 'id'], 'binary64_integer'),
        consumer('leaf-only', 'events', ['id'], 'binary64_integer'),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'binary64-precision-loss',
        state: 'newly-incompatible',
        consumerId: 'exact-binary64',
        stream: 'events',
        path: ['a', 'id'],
        witness: '9007199254740999',
      }),
      expect.objectContaining({
        code: 'missing-bounds',
        consumerId: 'leaf-only',
        stream: 'events',
        path: ['id'],
      }),
      expect.objectContaining({
        code: 'missing-bounds',
        consumerId: 'other-stream',
        stream: 'other',
        path: ['a', 'id'],
      }),
    ]);
  });

  it('does not assume a default numeric representation and marks incomplete schemas inconclusive', () => {
    const result = compareLogConsumerNumericPrecision({
      before: inventory('1.0', [
        stream('complete_s', [field(['id'], { min: '0', max: '10' })]),
        stream('partial_s', [], false),
      ]),
      after: inventory(
        '2.0',
        [
          stream('complete_s', [
            field(['id'], { min: '0', max: '9007199254740993' }),
            field(['unknown_bounds'], null),
          ]),
          stream('partial_s', [], false),
        ],
        false,
      ),
      consumers: [
        consumer('untyped', 'complete_s', ['id'], 'unspecified'),
        consumer('missing-b', 'complete_s', ['unknown_bounds'], 'binary64_integer'),
        consumer('incomplete', 'partial_s', ['id'], 'binary64_integer'),
        consumer('absent-in-incomplete', 'missing_s', ['id'], 'binary64_integer'),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unspecified-representation',
        consumerId: 'untyped',
        stream: 'complete_s',
        path: ['id'],
      }),
      expect.objectContaining({
        code: 'missing-bounds',
        consumerId: 'missing-b',
        stream: 'complete_s',
        path: ['unknown_bounds'],
      }),
      expect.objectContaining({
        code: 'incomplete-stream',
        consumerId: 'absent-in-incomplete',
        stream: 'missing_s',
        path: ['id'],
      }),
      expect.objectContaining({
        code: 'incomplete-stream',
        consumerId: 'incomplete',
        stream: 'partial_s',
        path: ['id'],
      }),
    ]);
  });

  it('rejects malformed bounds, reversed intervals, unsafe path locations, and invalid representations', () => {
    const call = (
      bounds: unknown,
      representation: unknown = 'binary64_integer',
      location: unknown = loc('schema/a.json', 1),
    ) =>
      compareLogConsumerNumericPrecision({
        before: inventory('1.0', [
          stream('s', [{ path: ['n'], bounds: bounds as never, location: location as never }]),
        ]),
        after: inventory('2.0', [
          stream('s', [{ path: ['n'], bounds: bounds as never, location: location as never }]),
        ]),
        consumers: [
          {
            id: 'c',
            schemaVersion: 'v1',
            requirements: [
              {
                stream: 's',
                path: ['n'],
                representation: representation as never,
                location: loc('c.json', 1),
              },
            ],
          },
        ],
      });

    expect(() => call({ min: 0, max: '1' })).toThrow('invalid input');
    expect(() => call({ min: '1.5', max: '2' })).toThrow('invalid input');
    expect(() => call({ min: '1e10', max: '2e10' })).toThrow('invalid input');
    expect(() => call({ min: '01', max: '2' })).toThrow('invalid input');
    expect(() => call({ min: '-0', max: '2' })).toThrow('invalid input');
    expect(() => call({ min: '10', max: '5' })).toThrow('invalid input');
    expect(() => call({ min: '0', max: '10' }, null)).toThrow('invalid input');
    expect(() =>
      compareLogConsumerNumericPrecision({
        before: inventory('1.0', [stream('s', [field(['n'], { min: '0', max: '10' })])]),
        after: inventory('2.0', [stream('s', [field(['n'], { min: '0', max: '10' })])]),
        consumers: [
          {
            id: 'c',
            schemaVersion: 'v1',
            requirements: [{ stream: 's', path: ['n'], location: loc('c.json', 1) } as never],
          },
        ],
      }),
    ).toThrow('invalid input');
    expect(() => call({ min: '0', max: '10' }, 'float32')).toThrow('invalid input');
    expect(() =>
      call({ min: '0', max: '10' }, 'binary64_integer', loc('../escape.json', 1)),
    ).toThrow('invalid input');
    expect(() => call({ min: '0', max: '10' }, 'binary64_integer', loc('/abs.json', 1))).toThrow(
      'invalid input',
    );
  });
});
