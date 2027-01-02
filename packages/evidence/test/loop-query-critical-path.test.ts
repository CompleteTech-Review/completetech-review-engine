import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryCriticalPath,
  type LoopQueryBatch,
} from '../src/loop-query-critical-path.js';

function batch(
  siteIdentity: string,
  rounds: number | null,
  dependsOn: readonly string[] | null = [],
  functionIdentity = 'load',
): LoopQueryBatch {
  return { functionIdentity, siteIdentity, rounds, dependsOn };
}

const snapshot = (batches: readonly LoopQueryBatch[], complete = true) => ({ complete, batches });
const compare = (before: readonly LoopQueryBatch[], after: readonly LoopQueryBatch[]) =>
  compareLoopQueryCriticalPath({ before: snapshot(before), after: snapshot(after) });

const inconclusive = {
  validatorVersion: '1.0.0',
  evidenceLevel: 'model_inferred',
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('loop query critical path', () => {
  it('finds serialization with the same two one-query batches', () => {
    const parallel = [batch('items', 1), batch('prices', 1)];
    const serial = [batch('prices', 1, ['items']), batch('items', 1)];
    expect(compare(parallel, serial)).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'model_inferred',
      status: 'complete',
      diagnostics: [
        {
          code: 'critical-path-rounds-increased',
          functionIdentity: 'load',
          before: { minimumRounds: 1, path: ['items'] },
          after: { minimumRounds: 2, path: ['items', 'prices'] },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(serial, parallel)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('only reports a shorter branch gaining work once it overtakes the longest path', () => {
    const graph = (rounds: number) => [
      batch('root', 2),
      batch('left', 2, ['root']),
      batch('right', rounds, ['root']),
      batch('extra', 3, ['left']),
      batch('join', 1, ['extra', 'right']),
      batch('independent', 7),
    ];
    expect(compare(graph(1), graph(4))).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(compare(graph(1), graph(5)).diagnostics).toEqual([]);
    expect(compare(graph(1), graph(6)).diagnostics).toMatchObject([
      {
        before: { minimumRounds: 8, path: ['root', 'left', 'extra', 'join'] },
        after: { minimumRounds: 9, path: ['root', 'right', 'join'] },
      },
    ]);
  });

  it('preserves zero-round dependencies including both ends of a path', () => {
    const graph = (rounds: number) => [
      batch('start', 0),
      batch('a', rounds, ['start']),
      batch('bridge', 0, ['a']),
      batch('b', rounds, ['bridge']),
      batch('end', 0, ['b']),
    ];
    const path = ['start', 'a', 'bridge', 'b', 'end'];
    expect(compare(graph(0), graph(2)).diagnostics).toMatchObject([
      {
        before: { minimumRounds: 0, path },
        after: { minimumRounds: 4, path },
      },
    ]);
  });

  it('breaks ties from root to leaf, regardless of batch and edge order', () => {
    const graph = (rounds: number) => [
      batch('z', 1),
      batch('a', 1),
      batch('right', rounds, ['z', 'a']),
      batch('left', rounds, ['z', 'a']),
      batch('join', 1, ['right', 'left']),
    ];
    const shuffled = (rounds: number) =>
      graph(rounds)
        .reverse()
        .map((b) => ({
          ...b,
          dependsOn: b.dependsOn!.toReversed(),
        }));
    const result = compare(graph(1), graph(2));
    expect(compare(shuffled(1), shuffled(2))).toEqual(result);
    expect(result.diagnostics).toMatchObject([
      {
        before: { minimumRounds: 3, path: ['a', 'left', 'join'] },
        after: { minimumRounds: 4, path: ['a', 'left', 'join'] },
      },
    ]);
  });

  it('scopes site identities to functions and orders only matched increases', () => {
    const before = [batch('x', 1, [], 'z'), batch('x', 4, [], 'a'), batch('x', 1, [], 'old')];
    const after = [
      batch('x', 2, [], 'z'),
      batch('x', 9, [], 'new'),
      batch('y', 3, ['x'], 'a'),
      batch('x', 4, [], 'a'),
    ];
    const result = compare(before, after);
    expect(result.diagnostics).toMatchObject([
      {
        functionIdentity: 'a',
        before: { minimumRounds: 4 },
        after: { minimumRounds: 7, path: ['x', 'y'] },
      },
      { functionIdentity: 'z', before: { minimumRounds: 1 }, after: { minimumRounds: 2 } },
    ]);
    expect(compare(before.toReversed(), after.toReversed())).toEqual(result);
    expect(compare([], [])).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('discards all increases if either inventory is incomplete', () => {
    const partial = snapshot([batch('a', 1)], false);
    const full = snapshot([batch('a', 2)]);
    expect(compareLoopQueryCriticalPath({ before: partial, after: full })).toEqual(inconclusive);
    expect(compareLoopQueryCriticalPath({ before: full, after: partial })).toEqual(inconclusive);
  });

  it.each([
    ['unknown rounds', batch('x', null)],
    ['unknown prerequisites', batch('x', 1, null)],
    ['missing prerequisite', batch('x', 1, ['missing'])],
    ['prerequisite in another function', batch('x', 1, ['a'])],
    ['self dependency', batch('x', 0, ['x'])],
  ] as const)('returns only inconclusive for %s', (_, unresolved) => {
    const valid = [batch('a', 1, [], 'first'), batch('x', 1)];
    const invalid = [batch('a', 2, [], 'first'), unresolved];
    expect(compare(valid, invalid)).toEqual(inconclusive);
    expect(compare(invalid, valid)).toEqual(inconclusive);
  });

  it('detects a disconnected cycle even with a valid component and a downstream leaf', () => {
    const before = [batch('a', 1), batch('b', 0), batch('c', 0), batch('d', 1)];
    const after = [batch('a', 2), batch('b', 0, ['c']), batch('c', 0, ['b']), batch('d', 1, ['c'])];
    expect(compare(before, after)).toEqual(inconclusive);
  });

  it('checks arithmetic along a path without adding independent branches', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const before = [batch('a', max - 1), batch('b', 1)];
    const parallel = [batch('a', max), batch('b', 1)];
    expect(compare(before, parallel).diagnostics).toMatchObject([
      { after: { minimumRounds: max } },
    ]);
    const serial = [batch('a', max - 1), batch('b', 1, ['a'])];
    expect(compare(before, serial).diagnostics).toMatchObject([{ after: { minimumRounds: max } }]);
    expect(compare(serial, [batch('a', max), batch('b', 1, ['a'])])).toEqual(inconclusive);
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid rounds %s',
    (rounds) => {
      expect(() => compare([], [batch('a', rounds)])).toThrow(/invalid/);
    },
  );

  it('rejects malformed inventories, ambiguous identities and duplicate dependencies', () => {
    expect(() => compareLoopQueryCriticalPath(null as never)).toThrow(/invalid/);
    expect(() =>
      compareLoopQueryCriticalPath({ before: snapshot([]), after: {} as never }),
    ).toThrow(/invalid/);
    expect(() => compare([batch('a', 2), batch('a', 1)], [])).toThrow(/duplicate/);
    expect(() => compare([], [batch('a', 2), batch('b', 1, ['a', 'a'])])).toThrow(/duplicate/);
    for (const id of ['', ' a', 'a\nline', 'x'.repeat(513)]) {
      expect(() => compare([], [batch(id, 1)])).toThrow(/invalid/);
      expect(() => compare([], [batch('a', 1, [], id)])).toThrow(/invalid/);
      expect(() => compare([], [batch('a', 1, [id])])).toThrow(/invalid/);
    }
  });

  it('bounds total batches and dependencies and walks a full chain without recursion', () => {
    const chain = Array.from({ length: 10_000 }, (_, i) =>
      batch(String(i), 1, i === 0 ? [] : [String(i - 1)]),
    );
    const result = compare([batch('0', 1)], chain);
    expect(result.diagnostics).toMatchObject([
      {
        after: { minimumRounds: 10_000, path: chain.map((site) => site.siteIdentity) },
      },
    ]);
    expect(() => compare([], [...chain, batch('extra', 1)])).toThrow(/oversized/);
    const manyEdges = Array.from({ length: 142 }, (_, i) =>
      batch(
        String(i),
        0,
        Array.from({ length: i }, (_, j) => String(j)),
      ),
    );
    expect(() => compare(manyEdges, [])).toThrow(/oversized/);
  });
});
