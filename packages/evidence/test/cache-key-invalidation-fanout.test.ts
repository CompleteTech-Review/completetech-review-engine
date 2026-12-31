import { describe, expect, it } from 'vitest';
import { compareCacheKeyInvalidationFanout } from '../src/cache-key-invalidation-fanout.js';

const membership = (tag: string, logicalKeys: string[], namespace = 'catalog') => ({
  namespace,
  tag,
  logicalKeys,
});
const operation = (operationId: string, tags: string[], namespace = 'catalog') => ({
  namespace,
  operationId,
  tags,
});
const limit = (operationId: string, maxEvictions: number, namespace = 'catalog') => ({
  namespace,
  operationId,
  maxEvictions,
});
const snapshot = (
  memberships: ReturnType<typeof membership>[],
  operations: ReturnType<typeof operation>[],
) => ({ complete: true, memberships, operations });

const single = snapshot([membership('sale', ['item-1'])], [operation('refresh', ['sale'])]);
const input = { base: single, head: single, limits: [limit('refresh', 1)] };

describe('compareCacheKeyInvalidationFanout', () => {
  it('counts unique tag-key matches and compares the union against the same limit on both sides', () => {
    const memberships = [
      membership('sale', ['item-1', 'item-2', 'item-1']),
      membership('sale', ['item-2']),
      membership('recent', ['item-2']),
      membership('recent', ['item-2', 'item-3']),
    ];
    const result = compareCacheKeyInvalidationFanout({
      base: snapshot(memberships, [operation('refresh', ['sale'])]),
      head: snapshot(memberships, [operation('refresh', ['recent', 'sale', 'recent'])]),
      limits: [limit('refresh', 2)],
    });
    expect(result).toStrictEqual({
      evidenceLevel: 'model_inferred',
      operations: [
        {
          namespace: 'catalog',
          operationId: 'refresh',
          maxEvictions: 2,
          base: { tagMatches: 2, distinctEvictions: 2, unknownTagCount: 0 },
          head: { tagMatches: 4, distinctEvictions: 3, unknownTagCount: 0 },
          newlyExceeded: true,
        },
      ],
    });
  });

  it('ignores match-only increases, existing excess, recoveries and unretained operations', () => {
    const memberships = [membership('a', ['k1', 'k2']), membership('b', ['k2'])];
    const base = snapshot(memberships, [
      operation('equal', ['a']),
      operation('over', ['a']),
      operation('removed', []),
      operation('recovered', ['a']),
    ]);
    const head = snapshot(
      [...memberships, membership('c', ['k3'])],
      [
        operation('recovered', []),
        operation('over', ['a', 'c']),
        operation('added', ['a']),
        operation('equal', ['a', 'b']),
      ],
    );
    const limits = [limit('over', 1), limit('equal', 2), limit('recovered', 0)];
    const result = compareCacheKeyInvalidationFanout({ base, head, limits });
    expect(
      result.operations.map(({ operationId, head, newlyExceeded }) => [
        operationId,
        head.tagMatches,
        head.distinctEvictions,
        newlyExceeded,
      ]),
    ).toEqual([
      ['equal', 3, 2, false],
      ['over', 3, 3, false],
      ['recovered', 0, 0, false],
    ]);
    const reorder = (value: typeof base) =>
      snapshot(value.memberships.toReversed(), value.operations.toReversed());
    expect(
      compareCacheKeyInvalidationFanout({
        base: reorder(base),
        head: reorder(head),
        limits: limits.toReversed(),
      }),
    ).toEqual(result);
  });

  it('isolates reused keys, tags and operation IDs by namespace, including delimiter collisions', () => {
    const operations = [
      operation('refresh', ['sale'], 'shop:us'),
      operation('refresh', ['sale'], 'shop'),
      operation('us:refresh', ['us:sale'], 'shop'),
    ];
    const memberships = [
      membership('sale', ['item-1'], 'shop:us'),
      membership('sale', ['item-1'], 'shop'),
      membership('us:sale', [], 'shop'),
    ];
    const result = compareCacheKeyInvalidationFanout({
      base: snapshot(memberships, operations),
      head: snapshot([...memberships, membership('sale', ['item-2'], 'shop:us')], operations),
      limits: [
        limit('refresh', 1, 'shop'),
        limit('refresh', 1, 'shop:us'),
        limit('us:refresh', 0, 'shop'),
      ],
    });
    expect(
      result.operations.map(({ namespace, operationId, head, newlyExceeded }) => [
        namespace,
        operationId,
        head.distinctEvictions,
        newlyExceeded,
      ]),
    ).toEqual([
      ['shop', 'refresh', 1, false],
      ['shop', 'us:refresh', 0, false],
      ['shop:us', 'refresh', 2, true],
    ]);
  });

  it('distinguishes an empty operation and a known empty tag from unresolved references on either side', () => {
    const partial = operation('refresh', ['sale', 'missing', 'missing']);
    const empty = operation('empty', []);
    const base = snapshot(single.memberships, [partial, empty, operation('clear', [])]);
    const head = snapshot(
      [...single.memberships, membership('none', [])],
      [operation('refresh', ['sale']), operation('empty', ['none']), operation('clear', ['sale'])],
    );
    const limits = [limit('refresh', 0), limit('empty', 0), limit('clear', 0)];
    const forward = compareCacheKeyInvalidationFanout({ base, head, limits });
    const reverse = compareCacheKeyInvalidationFanout({ base: head, head: base, limits });
    const zero = { tagMatches: 0, distinctEvictions: 0, unknownTagCount: 0 };
    const knownSubset = { tagMatches: 1, distinctEvictions: 1, unknownTagCount: 1 };
    expect(forward.operations).toMatchObject([
      { operationId: 'clear', base: zero, newlyExceeded: true },
      { operationId: 'empty', base: zero, head: zero, newlyExceeded: false },
      { operationId: 'refresh', base: knownSubset, newlyExceeded: null },
    ]);
    expect(reverse.operations[2]).toMatchObject({ head: knownSubset, newlyExceeded: null });
  });

  it('does not claim a crossing from a partial base or a partial head', () => {
    const missing = snapshot([], single.operations);
    const partial = snapshot(
      [membership('sale', ['item-1', 'item-2'])],
      [operation('refresh', ['sale', 'other'])],
    );
    for (const [base, head] of [
      [missing, single],
      [single, partial],
    ]) {
      const result = compareCacheKeyInvalidationFanout({
        base,
        head,
        limits: [limit('refresh', base === missing ? 0 : 1)],
      });
      expect(result.operations[0]?.newlyExceeded).toBeNull();
    }
  });

  it('accepts complete empty inventories', () => {
    const empty = snapshot([], []);
    expect(
      compareCacheKeyInvalidationFanout({ base: empty, head: empty, limits: [] }).operations,
    ).toEqual([]);
  });

  it.each([
    { base: { ...single, complete: false } },
    { head: { ...single, complete: undefined } },
    { head: snapshot([], [...single.operations, ...single.operations]) },
    { base: snapshot([membership('sale', [''])], []) },
    { base: snapshot([membership('sale', [], '')], []) },
    { head: snapshot([], [operation('x', ['a'.repeat(129)])]) },
    { head: snapshot([], [operation('bad id', [])]) },
    { head: { ...single, memberships: [{ ...single.memberships[0], rawKey: 'private-item' }] } },
    { limits: [] },
    { head: snapshot([], [operation('x', Object.assign(['sale'], { rawKey: 'private-item' }))]) },
    {
      head: {
        ...single,
        get operations() {
          throw new Error('private-item');
        },
      },
    },
    { limits: [...input.limits, ...input.limits] },
    ...[-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1].map((n) => ({
      limits: [limit('refresh', n)],
    })),
    { limits: Array(1001).fill(limit('refresh', 1)) },
    { head: snapshot(Array(1001).fill(membership('a', [])), []) },
    { base: snapshot([membership('a', Array(1000).fill('k')), membership('b', ['k'])], []) },
    { head: snapshot([], [operation('x', Array(1000).fill('t')), operation('y', ['t'])]) },
    { head: snapshot([], [operation('x', Array(2))]) },
  ])(
    'rejects incomplete, ambiguous, malformed or oversized input without echoing it (%#)',
    (change) => {
      expect(() => compareCacheKeyInvalidationFanout({ ...input, ...change })).toThrow(
        /^invalid normalized cache key invalidation fanout input$/,
      );
    },
  );
});
