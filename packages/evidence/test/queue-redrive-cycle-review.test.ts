import { describe, expect, it } from 'vitest';
import { compareQueueRedriveCycles } from '../src/queue-redrive-cycle-review.js';

const queue = (
  scope: string,
  name: string,
  destination:
    | { kind: 'queue'; scope: string; name: string }
    | { kind: 'external' }
    | { kind: 'unresolved' }
    | null = null,
) => ({ scope, name, destination });
const snapshot = (queues: unknown[], complete = true) => ({ complete, queues });
const compare = (base: unknown, head: unknown) =>
  compareQueueRedriveCycles({ base: base as never, head: head as never });
const target = (scope: string, name: string) => ({ kind: 'queue' as const, scope, name });

describe('queue redrive cycle review', () => {
  it('reports a newly configured self-route with a closed witness', () => {
    const result = compare(
      snapshot([queue('orders', 'dead', null)]),
      snapshot([queue('orders', 'dead', target('orders', 'dead'))]),
    );
    expect(result.newCycles).toEqual([
      {
        key: '[["orders","dead"]]',
        status: 'new',
        queues: [{ scope: 'orders', name: 'dead' }],
        witness: [
          { scope: 'orders', name: 'dead' },
          { scope: 'orders', name: 'dead' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects a two-queue cycle, keeps namespace identities distinct, and excludes acyclic feeders', () => {
    const before = snapshot([queue('a', 'one'), queue('a', 'two'), queue('b', 'one')]);
    const after = snapshot([
      queue('a', 'one', target('a', 'two')),
      queue('a', 'two', target('a', 'one')),
      queue('b', 'one', target('a', 'one')),
    ]);
    const result = compare(before, after);
    expect(result.newCycles[0]).toEqual({
      key: '[["a","one"],["a","two"]]',
      status: 'new',
      queues: [
        { scope: 'a', name: 'one' },
        { scope: 'a', name: 'two' },
      ],
      witness: [
        { scope: 'a', name: 'one' },
        { scope: 'a', name: 'two' },
        { scope: 'a', name: 'one' },
      ],
      evidenceLevel: 'model_inferred',
    });
    expect(result.cycles).toHaveLength(1);
  });

  it('compares complete graphs and marks an unchanged cycle existing', () => {
    const graph = snapshot([queue('n', 'a', target('n', 'b')), queue('n', 'b', target('n', 'a'))]);
    expect(compare(graph, graph).cycles[0]?.status).toBe('existing');
    expect(compare(graph, graph).newCycles).toEqual([]);
  });

  it('keeps known cycles while incomplete or unknown base evidence makes a possible new cycle uncertain', () => {
    const base = snapshot(
      [queue('n', 'a', { kind: 'external' }), queue('n', 'known', target('n', 'known'))],
      false,
    );
    const head = snapshot([
      queue('n', 'a', target('n', 'b')),
      queue('n', 'b', target('n', 'a')),
      queue('n', 'known', target('n', 'known')),
    ]);
    const result = compare(base, head);
    expect(result.cycles.map((cycle) => cycle.status)).toEqual(['uncertain', 'existing']);
    expect(result.newCycles).toEqual([]);
  });

  it('does not treat external or unresolved destinations as graph edges', () => {
    const before = snapshot([
      queue('n', 'a', { kind: 'external' }),
      queue('n', 'b', { kind: 'unresolved' }),
    ]);
    const after = snapshot([
      queue('n', 'a', target('n', 'b')),
      queue('n', 'b', { kind: 'external' }),
    ]);
    expect(compare(before, after).cycles).toEqual([]);
  });

  it('rejects malformed and duplicate scoped identities and snapshots over the bound', () => {
    const empty = snapshot([]);
    expect(() => compare(empty, snapshot([queue('n', ' ')]))).toThrow('invalid normalized input');
    expect(() => compare(empty, snapshot([queue('n', 'a'), queue('n', 'a')]))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(empty, snapshot(Array(1001).fill(queue('n', 'q'))))).toThrow(
      'invalid normalized input',
    );
  });

  it('uses deterministic ordering independent of normalized input order and avoids recursive traversal', () => {
    const make = (reverse: boolean) => {
      const rows = [queue('n', 'a', target('n', 'b')), queue('n', 'b', target('n', 'a'))];
      return snapshot(reverse ? rows.reverse() : rows);
    };
    expect(compare(snapshot([]), make(true))).toEqual(compare(snapshot([]), make(false)));
    const long = Array.from({ length: 1000 }, (_, i) =>
      queue('n', `q${i}`, target('n', `q${(i + 1) % 1000}`)),
    );
    expect(compare(snapshot([]), snapshot(long)).newCycles).toHaveLength(1);
  });
});
