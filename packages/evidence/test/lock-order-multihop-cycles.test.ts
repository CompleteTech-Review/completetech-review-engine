import { describe, expect, it } from 'vitest';
import { findLockOrderMultihopCycles } from '../src/lock-order-multihop-cycles.js';

const observation = (
  actor: string,
  heldLock: string,
  nextLock: string,
  path: string,
  line: number,
) => ({ actor, heldLock, nextLock, location: { path, line } });

describe('RaceWatch lock order multi-hop cycles', () => {
  it('finds a triangle without a reversed edge and preserves edge evidence', () => {
    const result = findLockOrderMultihopCycles({
      complete: true,
      observations: [
        observation('worker-a', 'a', 'b', 'src/a.ts', 2),
        observation('worker-b', 'b', 'c', 'src/b.ts', 4),
        observation('worker-a', 'c', 'a', 'src/c.ts', 6),
      ],
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      locks: ['a', 'b', 'c', 'a'],
      edges: [
        {
          actor: 'worker-a',
          heldLock: 'a',
          nextLock: 'b',
          location: { path: 'src/a.ts', line: 2 },
        },
        {
          actor: 'worker-b',
          heldLock: 'b',
          nextLock: 'c',
          location: { path: 'src/b.ts', line: 4 },
        },
        {
          actor: 'worker-a',
          heldLock: 'c',
          nextLock: 'a',
          location: { path: 'src/c.ts', line: 6 },
        },
      ],
      evidenceLevel: 'model_inferred',
    });
  });

  it('returns one closed witness in a longer ring with an unrelated branch', () => {
    const result = findLockOrderMultihopCycles({
      complete: true,
      observations: [
        observation('a1', 'a', 'b', 'src/a.ts', 1),
        observation('b1', 'b', 'c', 'src/b.ts', 2),
        observation('c1', 'c', 'd', 'src/c.ts', 3),
        observation('a2', 'd', 'a', 'src/d.ts', 4),
        observation('branch', 'b', 'x', 'src/x.ts', 5),
      ],
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.locks).toEqual(['a', 'b', 'c', 'd', 'a']);
  });

  it('is deterministic under reordering and repeated observations', () => {
    const edges = [
      observation('z', 'a', 'b', 'src/z.ts', 8),
      observation('y', 'b', 'c', 'src/y.ts', 7),
      observation('z', 'c', 'a', 'src/z.ts', 9),
    ];
    expect(
      findLockOrderMultihopCycles({ complete: true, observations: [...edges].reverse() }),
    ).toEqual(findLockOrderMultihopCycles({ complete: true, observations: [...edges, ...edges] }));
  });

  it('omits direct pairs, single actor cycles, and acyclic diamonds', () => {
    const cases = [
      [observation('a', 'x', 'y', 'src/a.ts', 1), observation('b', 'y', 'x', 'src/b.ts', 2)],
      [
        observation('a', 'x', 'y', 'src/a.ts', 1),
        observation('a', 'y', 'z', 'src/a.ts', 2),
        observation('a', 'z', 'x', 'src/a.ts', 3),
      ],
      [
        observation('a', 's', 'l', 'src/a.ts', 1),
        observation('b', 's', 'r', 'src/b.ts', 2),
        observation('c', 'l', 't', 'src/c.ts', 3),
        observation('d', 'r', 't', 'src/d.ts', 4),
      ],
    ];
    for (const observations of cases) {
      expect(findLockOrderMultihopCycles({ complete: true, observations }).findings).toEqual([]);
    }
  });

  it('rejects malformed observations, paths, and oversized input', () => {
    for (const observations of [
      [observation('a', 'x', 'x', 'src/a.ts', 1)],
      [observation('a', 'x', 'y', '../a.ts', 1)],
      [{ actor: 'a', heldLock: 'x', nextLock: 'y', location: { path: 'src/a.ts', line: 0 } }],
    ]) {
      expect(() => findLockOrderMultihopCycles({ complete: true, observations })).toThrow();
    }
    expect(() =>
      findLockOrderMultihopCycles({
        complete: true,
        observations: Array.from({ length: 2001 }, (_, index) =>
          observation(`a${index}`, 'x', 'y', `src/${index}.ts`, 1),
        ),
      }),
    ).toThrow();
  });
});
