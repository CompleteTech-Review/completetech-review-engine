import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_ARRAY_CARDINALITY_VERSION,
  compareLogConsumerArrayCardinality,
  type LogConsumerArrayCardinalityInventory,
  type LogProducerArrayField,
} from '../src/log-consumer-array-cardinality.js';

const inventory = (
  version: string,
  events: LogConsumerArrayCardinalityInventory['contract']['events'],
): LogConsumerArrayCardinalityInventory => ({ complete: true, contract: { version, events } });

const field = (
  path: readonly string[],
  minItems: number,
  maxItems: number | 'unbounded',
  presence: 'required' | 'optional' = 'required',
): LogProducerArrayField => ({ path, presence, bounds: { minItems, maxItems } });
const event = (name: string, fields: readonly LogProducerArrayField[], complete = true) => ({
  name,
  complete,
  fields,
});

const consumer = (
  event: string,
  path: readonly string[],
  minItems: number,
  maxItems: number | 'unbounded',
) => ({
  id: `reader-${event}-${path.join('-')}`,
  schemaVersion: 'v1',
  requirements: [{ event, path, minItems, maxItems }],
});

describe('log consumer array cardinality', () => {
  it('reports only newly possible too-short and too-long ranges at inclusive endpoints', () => {
    const result = compareLogConsumerArrayCardinality({
      before: inventory('1.0', [event('batch', [field(['items'], 2, 5)])]),
      after: inventory('2.0', [event('batch', [field(['items'], 1, 6)])]),
      consumers: [consumer('batch', ['items'], 2, 5)],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'too-long', state: 'newly-incompatible', event: 'batch' }),
      expect.objectContaining({ code: 'too-short', state: 'newly-incompatible', event: 'batch' }),
    ]);
    expect(result).toMatchObject({ status: 'complete', evidenceCeiling: 'static_tool' });
  });

  it('matches full nested paths and keeps optional presence distinct from an empty array', () => {
    const result = compareLogConsumerArrayCardinality({
      before: inventory('1', [
        event('batch', [field(['left', 'items'], 1, 4), field(['right', 'items'], 1, 4)]),
      ]),
      after: inventory('2', [
        event('batch', [
          field(['left', 'items'], 1, 4),
          field(['right', 'items'], 0, 4, 'optional'),
        ]),
      ]),
      consumers: [
        consumer('batch', ['left', 'items'], 1, 4),
        consumer('batch', ['right', 'items'], 1, 4),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'too-short', path: ['right', 'items'] }),
    ]);
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ path: ['left', 'items'] }),
    );
  });

  it('distinguishes explicit unbounded maxima from missing observations and preserves existing incompatibilities', () => {
    const result = compareLogConsumerArrayCardinality({
      before: inventory('1', [
        event('batch', [field(['items'], 0, 'unbounded'), field(['old'], 0, 0)]),
      ]),
      after: inventory('2', [
        event('batch', [
          field(['items'], 0, 'unbounded'),
          { path: ['unknown'], presence: 'required', bounds: null },
          field(['old'], 0, 0),
        ]),
      ]),
      consumers: [
        consumer('batch', ['items'], 0, 8),
        consumer('batch', ['old'], 1, 3),
        consumer('batch', ['unknown'], 0, 4),
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'too-long', state: 'existing-mismatch', path: ['items'] }),
      expect.objectContaining({ code: 'too-short', state: 'existing-mismatch', path: ['old'] }),
      expect.objectContaining({ code: 'missing-observation', path: ['unknown'] }),
    ]);
  });

  it('keeps comparable events when other events are incomplete', () => {
    const partial = inventory('2', [event('batch', [field(['items'], 0, 2)])]);
    const result = compareLogConsumerArrayCardinality({
      before: inventory('1', [event('batch', [field(['items'], 1, 2)])]),
      after: {
        ...partial,
        contract: {
          ...partial.contract,
          events: [event('batch', [field(['items'], 0, 2)]), event('partial', [], false)],
        },
      },
      consumers: [consumer('batch', ['items'], 1, 2), consumer('partial', ['items'], 1, 2)],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'too-short', event: 'batch' }),
      expect.objectContaining({ code: 'incomplete-event', event: 'partial' }),
    ]);
  });

  it('rejects malformed bounds', () => {
    expect(() =>
      compareLogConsumerArrayCardinality({
        before: inventory('1', [event('batch', [field(['items'], 2, 1)])]),
        after: inventory('2', []),
        consumers: [],
      }),
    ).toThrow('invalid input');
    expect(LOG_CONSUMER_ARRAY_CARDINALITY_VERSION).toBe('1.0.0');
  });
});
