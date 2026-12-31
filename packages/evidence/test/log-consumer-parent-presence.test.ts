import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_PARENT_PRESENCE_VERSION,
  compareLogConsumerParentPresence,
  type LogConsumerParentPresenceField,
  type LogConsumerParentPresenceInventory,
} from '../src/log-consumer-parent-presence.js';

const inventory = (
  version: string,
  fields: readonly LogConsumerParentPresenceField[],
  complete = true,
): LogConsumerParentPresenceInventory => ({
  complete,
  contract: { version, events: [{ name: 'request', complete: true, fields }] },
});
const field = (path: readonly string[], required = true): LogConsumerParentPresenceField => ({
  path,
  required,
});
const consumer = (id: string, path: readonly string[], requiresPresence = true) => ({
  id,
  schemaVersion: 'consumer-1',
  requirements: [{ event: 'request', path, requiresPresence }],
});

describe('log consumer parent presence', () => {
  it('reports a newly optional ancestor for a retained required leaf and each affected consumer', () => {
    const result = compareLogConsumerParentPresence({
      before: inventory('1.0', [
        field(['payload']),
        field(['payload', 'user']),
        field(['payload', 'user', 'id']),
      ]),
      after: inventory('2.0', [
        field(['payload'], false),
        field(['payload', 'user']),
        field(['payload', 'user', 'id']),
      ]),
      consumers: [
        consumer('reader-b', ['payload', 'user', 'id']),
        consumer('reader-a', ['payload', 'user', 'id']),
      ],
    });
    expect(result).toMatchObject({ beforeVersion: '1.0', afterVersion: '2.0', status: 'complete' });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'newly-optional-ancestor',
        consumerId: 'reader-a',
        ancestorPath: ['payload'],
      }),
      expect.objectContaining({
        code: 'newly-optional-ancestor',
        consumerId: 'reader-b',
        ancestorPath: ['payload'],
      }),
    ]);
  });

  it('isolates siblings, ignores an already optional parent, and ignores consumers that do not require presence', () => {
    const result = compareLogConsumerParentPresence({
      before: inventory('1', [
        field(['box'], true),
        field(['box', 'left'], true),
        field(['box', 'left', 'id']),
        field(['box', 'right'], false),
        field(['box', 'right', 'id']),
      ]),
      after: inventory('2', [
        field(['box'], false),
        field(['box', 'left'], true),
        field(['box', 'left', 'id']),
        field(['box', 'right'], false),
        field(['box', 'right', 'id']),
      ]),
      consumers: [
        consumer('left-reader', ['box', 'left', 'id']),
        consumer('right-reader', ['box', 'right', 'id']),
        consumer('tolerant-reader', ['box', 'left', 'id'], false),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ consumerId: 'left-reader', ancestorPath: ['box'] }),
    ]);
  });

  it('matches literal dotted keys and nested keys as different full paths', () => {
    const result = compareLogConsumerParentPresence({
      before: inventory('1', [
        field(['payload']),
        field(['payload.user']),
        field(['payload', 'user']),
        field(['payload', 'user', 'id']),
      ]),
      after: inventory('2', [
        field(['payload']),
        field(['payload.user'], false),
        field(['payload', 'user'], false),
        field(['payload', 'user', 'id']),
      ]),
      consumers: [
        consumer('nested-reader', ['payload', 'user', 'id']),
        consumer('literal-reader', ['payload.user']),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ consumerId: 'nested-reader', ancestorPath: ['payload', 'user'] }),
    ]);
  });

  it('keeps missing paths inconclusive and preserves both schema versions', () => {
    const result = compareLogConsumerParentPresence({
      before: inventory('1', [field(['payload']), field(['payload', 'id'])]),
      after: inventory('2', [field(['payload'], false)]),
      consumers: [consumer('reader', ['payload', 'id'])],
    });
    expect(result).toMatchObject({
      beforeVersion: '1',
      afterVersion: '2',
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', event: 'request', path: ['payload', 'id'] }],
    });
  });

  it('rejects paths beyond the supported depth and marks incomplete inventories inconclusive', () => {
    const deepPath = Array.from({ length: 9 }, (_, index) => `level${index}`);
    expect(() =>
      compareLogConsumerParentPresence({
        before: inventory('1', [field(deepPath)]),
        after: inventory('2', [field(deepPath)]),
        consumers: [consumer('reader', deepPath)],
      }),
    ).toThrow('invalid input');
    expect(
      compareLogConsumerParentPresence({
        before: inventory('1', [], false),
        after: inventory('2', []),
        consumers: [],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(LOG_CONSUMER_PARENT_PRESENCE_VERSION).toBe('1.0.0');
  });
});
