import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_TUPLE_ORDER_VERSION,
  compareLogConsumerTupleOrder,
  type LogTupleOrderInventory,
} from '../src/log-consumer-tuple-order.js';

const component = (id: string, field: string, line = 1, required = true) => ({
  id,
  field,
  required,
  location: { path: `src/${field}.ts`, line, column: 3 },
});
const inventory = (
  version: string,
  left: ReturnType<typeof component>[],
  right: ReturnType<typeof component>[],
  complete = true,
): LogTupleOrderInventory => ({
  complete,
  contract: {
    version,
    producers: [
      { id: 'producer_a', events: [{ name: 'record', version: 'event-2', components: left }] },
      { id: 'producer_b', events: [{ name: 'record', version: 'event-2', components: right }] },
    ],
  },
});
const join = {
  id: 'warehouse',
  schemaVersion: 'consumer-4',
  event: 'record',
  eventVersion: 'event-2',
  leftProducer: 'producer_a',
  rightProducer: 'producer_b',
  componentIds: ['tenant', 'request'],
};

describe('log consumer tuple order', () => {
  it('reports only one-sided newly changed order with positions and coordinates, never values', () => {
    const result = compareLogConsumerTupleOrder({
      before: inventory(
        '1',
        [component('tenant', 'tenant_key'), component('request', 'request_id')],
        [component('tenant', 'org'), component('request', 'req')],
      ),
      after: inventory(
        '2',
        [component('request', 'request_id', 8), component('tenant', 'tenant_key', 7)],
        [component('tenant', 'org', 13), component('request', 'req', 14)],
      ),
      consumers: [join],
    });
    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_TUPLE_ORDER_VERSION,
      beforeVersion: '1',
      afterVersion: '2',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'field-order-changed',
          consumerId: 'warehouse',
          schemaVersion: 'consumer-4',
          event: 'record',
          eventVersion: 'event-2',
          leftProducer: 'producer_a',
          rightProducer: 'producer_b',
          positions: [
            {
              position: 1,
              leftComponentId: 'request',
              rightComponentId: 'tenant',
              left: {
                field: 'request_id',
                location: { path: 'src/request_id.ts', line: 8, column: 3 },
              },
              right: { field: 'org', location: { path: 'src/org.ts', line: 13, column: 3 } },
            },
            {
              position: 2,
              leftComponentId: 'tenant',
              rightComponentId: 'request',
              left: {
                field: 'tenant_key',
                location: { path: 'src/tenant_key.ts', line: 7, column: 3 },
              },
              right: { field: 'req', location: { path: 'src/req.ts', line: 14, column: 3 } },
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('value');
  });

  it('ignores a matching reorder on both producers and optional components outside the declared join', () => {
    const old = [
      component('request', 'request_id'),
      component('tenant', 'tenant_key'),
      component('debug', 'debug', 2, false),
    ];
    const result = compareLogConsumerTupleOrder({
      before: inventory('1', old, old),
      after: inventory('2', [old[1]!, old[0]!, old[2]!], [old[1]!, old[0]!, old[2]!]),
      consumers: [join],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report existing mismatch, changed component sets, or event version mismatch', () => {
    const mismatched = compareLogConsumerTupleOrder({
      before: inventory(
        '1',
        [component('request', 'r'), component('tenant', 't')],
        [component('tenant', 'o'), component('request', 'q')],
      ),
      after: inventory(
        '2',
        [component('request', 'r'), component('tenant', 't')],
        [component('tenant', 'o'), component('request', 'q')],
      ),
      consumers: [join],
    });
    expect(mismatched.diagnostics).toEqual([]);
    const versionedJoin = { ...join, eventVersion: 'event-3' };
    expect(
      compareLogConsumerTupleOrder({
        before: inventory(
          '1',
          [component('tenant', 't'), component('request', 'r')],
          [component('tenant', 'o'), component('request', 'q')],
        ),
        after: inventory(
          '2',
          [component('request', 'r'), component('tenant', 't')],
          [component('tenant', 'o'), component('request', 'q')],
        ),
        consumers: [versionedJoin],
      }).diagnostics,
    ).toEqual([]);
  });

  it('rejects duplicate semantic component identities and malformed source locations', () => {
    const duplicate = inventory(
      '1',
      [component('tenant', 't'), component('tenant', 't2')],
      [component('tenant', 'o')],
    );
    expect(() =>
      compareLogConsumerTupleOrder({ before: duplicate, after: duplicate, consumers: [] }),
    ).toThrow('invalid input');
    const badLocation = inventory(
      '1',
      [{ ...component('tenant', 't'), location: { path: '../secret', line: 0, column: 1 } }],
      [component('tenant', 'o')],
    );
    expect(() =>
      compareLogConsumerTupleOrder({ before: badLocation, after: badLocation, consumers: [] }),
    ).toThrow('invalid input');
    expect(() =>
      compareLogConsumerTupleOrder({
        before: inventory('1', [component('tenant', 't')], [component('tenant', 'o')]),
        after: inventory('2', [component('tenant', 't')], [component('tenant', 'o')]),
        consumers: [{ ...join, componentIds: ['tenant', 'tenant'] }],
      }),
    ).toThrow('invalid input');
  });

  it('checks every three component permutation against the other producer order', () => {
    const base = [component('a', 'field_a'), component('b', 'field_b'), component('c', 'field_c')];
    const permutations = [
      ['a', 'b', 'c'],
      ['a', 'c', 'b'],
      ['b', 'a', 'c'],
      ['b', 'c', 'a'],
      ['c', 'a', 'b'],
      ['c', 'b', 'a'],
    ];
    for (const order of permutations) {
      const reordered = order.map((id) => base.find((item) => item.id === id)!);
      const result = compareLogConsumerTupleOrder({
        before: {
          complete: true,
          contract: {
            version: '1',
            producers: [
              {
                id: 'producer_a',
                events: [{ name: 'record', version: 'event-2', components: base }],
              },
              {
                id: 'producer_b',
                events: [{ name: 'record', version: 'event-2', components: base }],
              },
            ],
          },
        },
        after: {
          complete: true,
          contract: {
            version: '2',
            producers: [
              {
                id: 'producer_a',
                events: [{ name: 'record', version: 'event-2', components: reordered }],
              },
              {
                id: 'producer_b',
                events: [{ name: 'record', version: 'event-2', components: base }],
              },
            ],
          },
        },
        consumers: [{ ...join, componentIds: ['a', 'b', 'c'] }],
      });
      expect(result.diagnostics.length).toBe(
        order.every((id, index) => id === base[index]!.id) ? 0 : 1,
      );
    }
  });

  it('returns inconclusive for incomplete inventories and accepts exact count boundaries', () => {
    const partial = inventory(
      '1',
      [component('tenant', 't'), component('request', 'r')],
      [component('tenant', 'o'), component('request', 'q')],
      false,
    );
    expect(
      compareLogConsumerTupleOrder({ before: partial, after: partial, consumers: [join] }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    const producers = Array.from({ length: 1_000 }, (_, index) => ({
      id: `p${index}`,
      events: [{ name: `event${index}`, version: 'v1', components: [component('key', 'key')] }],
    }));
    const boundary: LogTupleOrderInventory = {
      complete: true,
      contract: { version: 'v1', producers },
    };
    expect(
      compareLogConsumerTupleOrder({ before: boundary, after: boundary, consumers: [] }).status,
    ).toBe('complete');
  });
});
