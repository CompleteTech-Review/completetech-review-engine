import { describe, expect, it } from 'vitest';
import {
  LOG_FIELD_NULL_CONSUMER_VERSION,
  compareLogFieldNullConsumers,
  type LogFieldNullConsumerInventory,
} from '../src/log-field-null-consumer.js';

const inventory = (
  version: string,
  fields: LogFieldNullConsumerInventory['contract']['events'][number]['fields'],
  complete = true,
): LogFieldNullConsumerInventory => ({
  complete,
  contract: { version, events: [{ name: 'request', fields }] },
});

const leaf = { name: 'id', type: 'string', required: true, nullable: false } as const;
const reader = (id: string, path: readonly string[], requiresNonNull = true) => ({
  id,
  schemaVersion: 'reader-1',
  requirements: [{ event: 'request', path, requiresNonNull }],
});

describe('log field null consumer', () => {
  it('reports the reader, required segment path and first newly nullable ancestor', () => {
    const before = inventory('1', [
      {
        name: 'context',
        type: 'object',
        required: true,
        nullable: false,
        properties: [
          {
            name: 'request',
            type: 'object',
            required: true,
            nullable: false,
            properties: [leaf],
          },
        ],
      },
    ]);
    const after = inventory('2', [
      {
        name: 'context',
        type: 'object',
        required: true,
        nullable: true,
        properties: [
          {
            name: 'request',
            type: 'object',
            required: true,
            nullable: true,
            properties: [leaf],
          },
        ],
      },
    ]);
    expect(
      compareLogFieldNullConsumers({
        before,
        after,
        consumers: [reader('reader-a', ['context', 'request', 'id'])],
      }),
    ).toEqual({
      validatorVersion: LOG_FIELD_NULL_CONSUMER_VERSION,
      beforeVersion: '1',
      afterVersion: '2',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'not-guaranteed',
          consumerId: 'reader-a',
          schemaVersion: 'reader-1',
          event: 'request',
          path: ['context', 'request', 'id'],
          state: 'newly-incompatible',
          nullableAncestorPath: ['context'],
        },
      ],
    });
  });

  it('keeps tolerant readers and an unchanged leaf under an optional non-null parent quiet', () => {
    const before = inventory('1', [
      {
        name: 'context',
        type: 'object',
        required: false,
        nullable: false,
        properties: [leaf],
      },
    ]);
    const after = inventory('2', [
      {
        name: 'context',
        type: 'object',
        required: false,
        nullable: false,
        properties: [leaf],
      },
    ]);
    expect(
      compareLogFieldNullConsumers({
        before,
        after,
        consumers: [
          reader('strict', ['context', 'id']),
          reader('tolerant', ['context', 'id'], false),
        ],
      }).diagnostics,
    ).toEqual([]);
  });

  it('distinguishes literal dotted keys, nested keys and sibling names by segments', () => {
    const before = inventory('1', [
      { name: 'a.b', type: 'object', required: true, nullable: false, properties: [leaf] },
      {
        name: 'a',
        type: 'object',
        required: true,
        nullable: false,
        properties: [
          { name: 'b', type: 'object', required: true, nullable: false, properties: [leaf] },
          { name: 'id', type: 'string', required: true, nullable: false },
        ],
      },
    ]);
    const after = inventory('2', [
      { name: 'a.b', type: 'object', required: true, nullable: true, properties: [leaf] },
      {
        name: 'a',
        type: 'object',
        required: true,
        nullable: false,
        properties: [
          { name: 'b', type: 'object', required: true, nullable: false, properties: [leaf] },
          { name: 'id', type: 'string', required: true, nullable: false },
        ],
      },
    ]);
    const result = compareLogFieldNullConsumers({
      before,
      after,
      consumers: [
        reader('dotted', ['a.b', 'id']),
        reader('nested', ['a', 'b', 'id']),
        reader('sibling', ['a', 'id']),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        consumerId: 'dotted',
        path: ['a.b', 'id'],
        nullableAncestorPath: ['a.b'],
      }),
    ]);
  });

  it('rejects conflicting declarations and treats incomplete nested inventories as inconclusive', () => {
    const duplicate = inventory('1', [leaf, leaf]);
    expect(() =>
      compareLogFieldNullConsumers({
        before: duplicate,
        after: duplicate,
        consumers: [reader('reader', ['id'])],
      }),
    ).toThrow('invalid input');

    const complete = inventory('1', [leaf]);
    expect(
      compareLogFieldNullConsumers({
        before: inventory('1', [leaf], false),
        after: complete,
        consumers: [reader('reader', ['id'])],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });
});
