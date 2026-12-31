import { describe, expect, it } from 'vitest';
import type { StructuredLogContract } from '../src/structured-log-contract.js';
import {
  LOG_DISCRIMINATOR_COLLISIONS_VERSION,
  compareLogDiscriminatorCollisions,
  type LogDiscriminatorInventory,
  type LogDiscriminatorProducer,
} from '../src/log-discriminator-collisions.js';

const contract = (version: string, names: readonly string[]): StructuredLogContract => ({
  version,
  events: names.map((name) => ({
    name,
    fields: [
      { name: 'kind', type: 'string', required: true, nullable: false },
      { name: 'code', type: 'number', required: true, nullable: false },
    ],
  })),
});
const producer = (
  eventName: string,
  eventIdentity: string,
  value: LogDiscriminatorProducer['value'],
  path = `src/${eventName}.ts`,
  line = 10,
  streamId = 'shared',
  discriminatorField = 'kind',
): LogDiscriminatorProducer => ({
  streamId,
  eventIdentity,
  eventName,
  discriminatorField,
  value,
  location: { path, line },
});
const known = (value: string | number): LogDiscriminatorProducer['value'] => ({
  kind: 'known',
  value,
});
const inventory = (
  version: string,
  names: readonly string[],
  producers: readonly LogDiscriminatorProducer[],
  complete = true,
): LogDiscriminatorInventory => ({ complete, contract: contract(version, names), producers });

describe('log discriminator collisions', () => {
  it('reports a newly reused discriminator with every producer location', () => {
    const result = compareLogDiscriminatorCollisions({
      before: inventory(
        '1.0',
        ['created'],
        [producer('created', 'event-created', known('created'))],
      ),
      after: inventory(
        '2.0',
        ['created', 'opened'],
        [
          producer('created', 'event-created', known('created'), 'src/a.ts', 12),
          producer('created', 'event-created', known('created'), 'src/a-worker.ts', 31),
          producer('opened', 'event-opened', known('created'), 'src/b.ts', 8),
        ],
      ),
    });
    expect(result).toEqual({
      validatorVersion: LOG_DISCRIMINATOR_COLLISIONS_VERSION,
      beforeVersion: '1.0',
      afterVersion: '2.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      collisions: [
        {
          streamId: 'shared',
          discriminatorField: 'kind',
          valueType: 'string',
          value: 'created',
          events: [
            {
              eventIdentity: 'event-created',
              eventName: 'created',
              locations: [
                { path: 'src/a-worker.ts', line: 31 },
                { path: 'src/a.ts', line: 12 },
              ],
            },
            {
              eventIdentity: 'event-opened',
              eventName: 'opened',
              locations: [{ path: 'src/b.ts', line: 8 }],
            },
          ],
        },
      ],
      uncertainties: [],
    });
  });

  it('does not report a collision resolved by renaming, or equal literals in separate streams', () => {
    const before = inventory(
      '1',
      ['created', 'opened'],
      [
        producer('created', 'created-id', known('created')),
        producer('opened', 'opened-id', known('created')),
      ],
    );
    const after = inventory(
      '2',
      ['created', 'opened'],
      [
        producer('created', 'created-id', known('created')),
        producer('opened', 'opened-id', known('opened')),
        producer('opened', 'other-id', known('created'), 'src/other.ts', 4, 'other-stream'),
      ],
    );
    expect(compareLogDiscriminatorCollisions({ before, after })).toMatchObject({
      status: 'complete',
      collisions: [],
    });
  });

  it('distinguishes string and numeric representations and preserves dynamic or incomplete uncertainty', () => {
    const result = compareLogDiscriminatorCollisions({
      before: inventory('1', ['created'], [producer('created', 'created-id', known('created'))]),
      after: inventory(
        '2',
        ['created', 'numeric', 'dynamic'],
        [
          producer('created', 'created-id', known('7')),
          producer('numeric', 'numeric-id', known(7)),
          producer('dynamic', 'dynamic-id', { kind: 'unknown' }),
        ],
        false,
      ),
    });
    expect(result.status).toBe('inconclusive');
    expect(result.collisions).toEqual([]);
    expect(result.uncertainties).toContainEqual({ reason: 'incomplete-schema' });
    expect(result.uncertainties).toContainEqual({
      reason: 'dynamic-value',
      streamId: 'shared',
      eventIdentity: 'dynamic-id',
      eventName: 'dynamic',
      location: { path: 'src/dynamic.ts', line: 10 },
    });
    const typed = compareLogDiscriminatorCollisions({
      before: inventory('1', ['created'], []),
      after: {
        complete: true,
        contract: {
          version: '2',
          events: [
            {
              name: 'created',
              fields: [{ name: 'tag', type: 'string', required: true, nullable: false }],
            },
            {
              name: 'numeric',
              fields: [{ name: 'tag', type: 'number', required: true, nullable: false }],
            },
          ],
        },
        producers: [
          producer('created', 'created-id', known('7'), 'src/created.ts', 1, 'shared', 'tag'),
          producer('numeric', 'numeric-id', known(7), 'src/numeric.ts', 2, 'shared', 'tag'),
        ],
      },
    });
    expect(typed).toMatchObject({ status: 'complete', collisions: [] });
  });

  it('rejects conflicting duplicate records but accepts exact duplicates deterministically', () => {
    const a = producer('created', 'created-id', known('created'));
    const duplicate = { ...a, value: known('other') };
    expect(() =>
      compareLogDiscriminatorCollisions({
        before: inventory('1', ['created'], [a]),
        after: inventory('2', ['created'], [a, duplicate]),
      }),
    ).toThrow('invalid input');
    const base = {
      before: inventory('1', ['created', 'opened'], []),
      after: inventory(
        '2',
        ['created', 'opened'],
        [
          producer('opened', 'opened-id', known('created')),
          producer('created', 'created-id', known('created')),
        ],
      ),
    };
    const repeated = {
      ...base,
      after: { ...base.after, producers: [...base.after.producers, base.after.producers[0]!] },
    };
    const permuted = {
      ...base,
      after: { ...base.after, producers: [...base.after.producers].reverse() },
    };
    expect(compareLogDiscriminatorCollisions(base)).toEqual(
      compareLogDiscriminatorCollisions(permuted),
    );
    expect(compareLogDiscriminatorCollisions(base)).toEqual(
      compareLogDiscriminatorCollisions(repeated),
    );
  });
});
