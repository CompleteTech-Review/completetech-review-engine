import { describe, expect, it } from 'vitest';
import {
  LOG_FIELD_LENGTH_COMPATIBILITY_VERSION,
  compareLogFieldLengthCompatibility,
  type LogFieldLengthInventory,
} from '../src/log-field-length-compatibility.js';

const location = (path: string, line: number) => ({ path, line });
const field = (
  event: string,
  fieldPath: string,
  emitted: number | undefined,
  accepted: number | undefined,
  producerLine = 1,
  consumerLine = 10,
  unit: 'bytes' | 'characters' = 'characters',
) => ({
  event,
  fieldPath,
  producer: {
    ...(emitted === undefined ? {} : { maxEmitted: emitted }),
    unit,
    location: location('src/producer.ts', producerLine),
  },
  consumers: [
    {
      id: 'sink',
      ...(accepted === undefined ? {} : { maxAccepted: accepted }),
      unit,
      location: location('src/consumer.ts', consumerLine),
    },
  ],
});
const inventory = (...fields: ReturnType<typeof field>[]): LogFieldLengthInventory => ({
  complete: true,
  fields,
});

describe('log field length compatibility', () => {
  it('reports producer widening, consumer narrowing, and both with source attribution', () => {
    const before = inventory(field('http.request', 'user.name', 8, 10, 2, 12));
    const after = inventory(field('http.request', 'user.name', 12, 6, 4, 14));
    expect(compareLogFieldLengthCompatibility({ before, after })).toEqual({
      validatorVersion: LOG_FIELD_LENGTH_COMPATIBILITY_VERSION,
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'incompatible-length',
          state: 'newly-incompatible',
          event: 'http.request',
          fieldPath: 'user.name',
          unit: 'characters',
          maxEmittedBefore: 8,
          maxEmittedAfter: 12,
          maxAcceptedBefore: 10,
          maxAcceptedAfter: 6,
          causes: ['producer-widened', 'consumer-narrowed'],
          producerLocations: [location('src/producer.ts', 2), location('src/producer.ts', 4)],
          consumerLocations: [location('src/consumer.ts', 12), location('src/consumer.ts', 14)],
        },
      ],
    });
  });

  it('accepts equal limits and evaluates the most restrictive of several consumers', () => {
    const a = inventory(field('evt', 'payload', 8, 8));
    const consumers = {
      ...field('evt', 'payload', 10, 9),
      consumers: [
        {
          id: 'wide',
          maxAccepted: 20,
          unit: 'characters' as const,
          location: location('src/wide.ts', 3),
        },
        {
          id: 'tight',
          maxAccepted: 7,
          unit: 'characters' as const,
          location: location('src/tight.ts', 5),
        },
      ],
    };
    expect(
      compareLogFieldLengthCompatibility({
        before: a,
        after: { complete: true, fields: [consumers] },
      }).diagnostics,
    ).toMatchObject([
      {
        state: 'newly-incompatible',
        causes: ['producer-widened', 'consumer-narrowed'],
        consumerLocations: [location('src/consumer.ts', 10), location('src/tight.ts', 5)],
      },
    ]);
    const reordered = {
      complete: true,
      fields: [{ ...consumers, consumers: [...consumers.consumers].reverse() }],
    };
    expect(compareLogFieldLengthCompatibility({ before: a, after: reordered })).toEqual(
      compareLogFieldLengthCompatibility({
        before: a,
        after: { complete: true, fields: [consumers] },
      }),
    );
    expect(compareLogFieldLengthCompatibility({ before: a, after: a }).diagnostics).toEqual([]);
  });

  it('matches nested paths exactly and ignores mismatched units and missing bounds', () => {
    const before = inventory(field('evt', 'context.user.name', 9, 8));
    const after = inventory(
      field('evt', 'context.user.name.first', 20, 1),
      field('evt', 'context.user.name', 9, 8, 1, 10, 'bytes'),
      field('evt', 'unbounded', undefined, undefined),
    );
    expect(compareLogFieldLengthCompatibility({ before, after }).diagnostics).toEqual([]);
  });

  it('marks a mismatch that existed before and detects later producer-only and consumer-only regressions', () => {
    const before = inventory(field('evt', 'x', 12, 8));
    expect(
      compareLogFieldLengthCompatibility({
        before,
        after: inventory(field('evt', 'x', 12, 8)),
      }).diagnostics,
    ).toEqual([]);
    const after = inventory(field('evt', 'x', 13, 8));
    expect(compareLogFieldLengthCompatibility({ before, after }).diagnostics).toMatchObject([
      { state: 'existing-mismatch', causes: ['producer-widened'] },
    ]);
    expect(
      compareLogFieldLengthCompatibility({
        before: inventory(field('evt', 'x', 7, 10)),
        after: inventory(field('evt', 'x', 7, 6)),
      }).diagnostics,
    ).toMatchObject([{ state: 'newly-incompatible', causes: ['consumer-narrowed'] }]);
  });

  it('returns inconclusive for incomplete snapshots and rejects malformed bounded input', () => {
    const complete = inventory(field('evt', 'x', 3, 4));
    expect(
      compareLogFieldLengthCompatibility({
        before: { ...complete, complete: false },
        after: complete,
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(() =>
      compareLogFieldLengthCompatibility({
        before: complete,
        after: { complete: true, fields: [field('evt', 'bad/path', 1, 2)] },
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareLogFieldLengthCompatibility({
        before: complete,
        after: {
          complete: true,
          fields: [
            {
              ...field('evt', 'x', 1, 2),
              producer: { ...field('evt', 'x', 1, 2).producer, maxEmitted: -1 },
            },
          ],
        },
      }),
    ).toThrow('invalid input');
  });
});
