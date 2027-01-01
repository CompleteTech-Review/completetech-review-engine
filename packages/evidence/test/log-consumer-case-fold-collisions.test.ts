import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION,
  compareLogConsumerCaseFoldCollisions,
  type LogConsumerCaseFoldConsumer,
} from '../src/log-consumer-case-fold-collisions.js';
import type {
  StructuredLogNestedField,
  StructuredLogNestedInventory,
} from '../src/structured-log-nested-fields.js';

const inventory = (
  version: string,
  events: readonly { name: string; fields: readonly StructuredLogNestedField[] }[],
  complete = true,
): StructuredLogNestedInventory => ({
  complete,
  contract: { version, events },
});

const field = (
  name: string,
  type: StructuredLogNestedField['type'] = 'string',
  required = true,
  properties?: readonly StructuredLogNestedField[],
): StructuredLogNestedField =>
  type === 'object'
    ? { name, type, required, properties: properties ?? [] }
    : { name, type, required };

const consumer = (
  id: string,
  keyMatching: LogConsumerCaseFoldConsumer['keyMatching'],
  subscriptions: LogConsumerCaseFoldConsumer['subscriptions'],
  schemaVersion = 'consumer-1',
): LogConsumerCaseFoldConsumer => ({
  id,
  schemaVersion,
  keyMatching,
  subscriptions,
});

describe('log consumer case-fold collisions', () => {
  it('detects a new case variant for ASCII case-insensitive consumers only', () => {
    const result = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', [{ name: 'request', fields: [field('userId')] }]),
      after: inventory('2.0', [{ name: 'request', fields: [field('userId'), field('userid')] }]),
      consumers: [
        consumer('fold-b', 'ascii-case-insensitive', [{ event: 'request', path: ['userId'] }]),
        consumer('fold-a', 'ascii-case-insensitive', [{ event: 'request', path: ['USERID'] }]),
        consumer('exact-a', 'exact', [{ event: 'request', path: ['userId'] }]),
      ],
    });

    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION,
      beforeVersion: '1.0',
      afterVersion: '2.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'newly-ambiguous-field',
          consumerId: 'fold-a',
          schemaVersion: 'consumer-1',
          event: 'request',
          path: ['USERID'],
          collisionPath: ['USERID'],
          spellings: ['userId', 'userid'],
        },
        {
          code: 'newly-ambiguous-field',
          consumerId: 'fold-b',
          schemaVersion: 'consumer-1',
          event: 'request',
          path: ['userId'],
          collisionPath: ['userId'],
          spellings: ['userId', 'userid'],
        },
      ],
    });
  });

  it('does not flag a single consistent rename or an already ambiguous field', () => {
    const result = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', [
        {
          name: 'request',
          fields: [field('userId'), field('traceId'), field('TRACEID')],
        },
      ]),
      after: inventory('2.0', [
        {
          name: 'request',
          fields: [field('userid'), field('traceId'), field('TRACEID')],
        },
      ]),
      consumers: [
        consumer('fold', 'ascii-case-insensitive', [
          { event: 'request', path: ['userId'] },
          { event: 'request', path: ['traceId'] },
        ]),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports duplicate collisions across separate events independently', () => {
    const result = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', [
        { name: 'request', fields: [field('userId')] },
        { name: 'response', fields: [field('userId')] },
      ]),
      after: inventory('2.0', [
        { name: 'request', fields: [field('userId'), field('USERID')] },
        { name: 'response', fields: [field('userId'), field('userid')] },
      ]),
      consumers: [
        consumer('fold', 'ascii-case-insensitive', [
          { event: 'response', path: ['userId'] },
          { event: 'request', path: ['userId'] },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'newly-ambiguous-field',
        consumerId: 'fold',
        schemaVersion: 'consumer-1',
        event: 'request',
        path: ['userId'],
        collisionPath: ['userId'],
        spellings: ['USERID', 'userId'],
      },
      {
        code: 'newly-ambiguous-field',
        consumerId: 'fold',
        schemaVersion: 'consumer-1',
        event: 'response',
        path: ['userId'],
        collisionPath: ['userId'],
        spellings: ['userId', 'userid'],
      },
    ]);
  });

  it('reports collisions on a parent object and isolates nested siblings', () => {
    const result = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', [
        {
          name: 'request',
          fields: [
            field('payload', 'object', true, [
              field('left', 'object', true, [field('id')]),
              field('right', 'object', true, [field('id')]),
            ]),
            field('meta', 'object', true, [field('id')]),
          ],
        },
      ]),
      after: inventory('2.0', [
        {
          name: 'request',
          fields: [
            field('payload', 'object', true, [
              field('left', 'object', true, [field('id'), field('ID')]),
              field('right', 'object', true, [field('id')]),
            ]),
            field('meta', 'object', true, [field('id')]),
            field('META', 'object', true, [field('other')]),
          ],
        },
      ]),
      consumers: [
        consumer('fold', 'ascii-case-insensitive', [
          { event: 'request', path: ['payload', 'left', 'id'] },
          { event: 'request', path: ['payload', 'right', 'id'] },
          { event: 'request', path: ['meta', 'id'] },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'newly-ambiguous-field',
        consumerId: 'fold',
        schemaVersion: 'consumer-1',
        event: 'request',
        path: ['meta', 'id'],
        collisionPath: ['meta'],
        spellings: ['META', 'meta'],
      },
      {
        code: 'newly-ambiguous-field',
        consumerId: 'fold',
        schemaVersion: 'consumer-1',
        event: 'request',
        path: ['payload', 'left', 'id'],
        collisionPath: ['payload', 'left', 'id'],
        spellings: ['ID', 'id'],
      },
    ]);
  });

  it('keeps paths segmented so dots inside keys stay literal', () => {
    const result = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', [
        {
          name: 'request',
          fields: [field('payload.user'), field('payload', 'object', true, [field('user')])],
        },
      ]),
      after: inventory('2.0', [
        {
          name: 'request',
          fields: [
            field('payload.user'),
            field('PAYLOAD.USER'),
            field('payload', 'object', true, [field('user')]),
          ],
        },
      ]),
      consumers: [
        consumer('fold', 'ascii-case-insensitive', [
          { event: 'request', path: ['payload.user'] },
          { event: 'request', path: ['payload', 'user'] },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'newly-ambiguous-field',
        consumerId: 'fold',
        schemaVersion: 'consumer-1',
        event: 'request',
        path: ['payload.user'],
        collisionPath: ['payload.user'],
        spellings: ['PAYLOAD.USER', 'payload.user'],
      },
    ]);
  });

  it('ignores already ambiguous parent objects without descending', () => {
    const result = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', [
        {
          name: 'request',
          fields: [
            field('meta', 'object', true, [field('id')]),
            field('META', 'object', true, [field('id')]),
          ],
        },
      ]),
      after: inventory('2.0', [
        {
          name: 'request',
          fields: [
            field('meta', 'object', true, [field('id'), field('ID')]),
            field('META', 'object', true, [field('id')]),
          ],
        },
      ]),
      consumers: [
        consumer('fold', 'ascii-case-insensitive', [{ event: 'request', path: ['meta', 'id'] }]),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive when either inventory is incomplete', () => {
    const beforeIncomplete = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', [], false),
      after: inventory('2.0', [{ name: 'request', fields: [field('a'), field('A')] }]),
      consumers: [consumer('fold', 'ascii-case-insensitive', [{ event: 'request', path: ['a'] }])],
    });
    expect(beforeIncomplete).toEqual({
      validatorVersion: LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION,
      beforeVersion: '1.0',
      afterVersion: '2.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const afterIncomplete = compareLogConsumerCaseFoldCollisions({
      before: inventory('1.0', []),
      after: inventory('2.0', [], false),
      consumers: [],
    });
    expect(afterIncomplete).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('rejects malformed input, duplicate subscriptions, and paths beyond depth limit', () => {
    const deepPath = Array.from({ length: 9 }, (_, index) => `level${index}`);
    expect(() =>
      compareLogConsumerCaseFoldCollisions({
        before: inventory('1.0', []),
        after: inventory('2.0', []),
        consumers: [consumer('fold', 'ascii-case-insensitive', [{ event: 'req', path: deepPath }])],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareLogConsumerCaseFoldCollisions({
        before: inventory('1.0', []),
        after: inventory('2.0', []),
        consumers: [
          consumer('fold', 'ascii-case-insensitive', [
            { event: 'req', path: ['a'] },
            { event: 'req', path: ['a'] },
          ]),
        ],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareLogConsumerCaseFoldCollisions({
        before: inventory('1.0', []),
        after: inventory('2.0', []),
        consumers: [
          consumer('fold', 'unknown' as LogConsumerCaseFoldConsumer['keyMatching'], [
            { event: 'req', path: ['a'] },
          ]),
        ],
      }),
    ).toThrow('invalid input');

    expect(LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION).toBe('1.0.0');
  });
});
