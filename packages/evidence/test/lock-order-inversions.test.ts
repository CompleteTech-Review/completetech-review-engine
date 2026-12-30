import { describe, expect, it } from 'vitest';
import { findLockOrderInversions } from '../src/lock-order-inversions.js';

const observation = (
  actor: string,
  heldLock: string,
  nextLock: string,
  path: string,
  line: number,
) => ({ actor, heldLock, nextLock, location: { path, line } });

describe('RaceWatch lock order inversions', () => {
  it('reports opposing orders from distinct actors with both locations', () => {
    const result = findLockOrderInversions({
      complete: true,
      observations: [
        observation('worker-a', 'lock:alpha', 'lock:beta', 'src/a.ts', 8),
        observation('worker-b', 'lock:beta', 'lock:alpha', 'src/b.ts', 19),
      ],
    });
    expect(result).toMatchObject({
      complete: true,
      evidenceLevel: 'model_inferred',
      findings: [
        {
          firstLock: 'lock:alpha',
          secondLock: 'lock:beta',
          forward: { actor: 'worker-a', location: { path: 'src/a.ts', line: 8 } },
          reverse: { actor: 'worker-b', location: { path: 'src/b.ts', line: 19 } },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(result.summary).toMatch(/possible lock-order inversion/);
  });

  it('deduplicates repeated observations deterministically', () => {
    const forward = observation('worker-a', 'a', 'b', 'src/a.ts', 4);
    const reverse = observation('worker-b', 'b', 'a', 'src/b.ts', 7);
    const once = findLockOrderInversions({ complete: true, observations: [forward, reverse] });
    const repeated = findLockOrderInversions({
      complete: true,
      observations: [reverse, forward, forward, reverse],
    });
    expect(repeated).toEqual(once);
  });

  it('does not report same-direction, single-actor, or unrelated orders', () => {
    for (const observations of [
      [observation('a', 'x', 'y', 'a.ts', 1), observation('b', 'x', 'y', 'b.ts', 2)],
      [observation('a', 'x', 'y', 'a.ts', 1), observation('a', 'y', 'x', 'a.ts', 2)],
      [observation('a', 'x', 'y', 'a.ts', 1), observation('b', 'm', 'n', 'b.ts', 2)],
    ]) {
      expect(findLockOrderInversions({ complete: true, observations }).findings).toEqual([]);
    }
  });

  it('distinguishes incomplete observations from a complete inventory without inversions', () => {
    expect(findLockOrderInversions({ complete: false, observations: [] })).toMatchObject({
      complete: false,
      findings: [],
      summary:
        'Lock order inventory is incomplete; no conclusion can be drawn from missing observations.',
    });
    expect(findLockOrderInversions({ complete: true, observations: [] })).toMatchObject({
      complete: true,
      findings: [],
      summary: 'Complete lock order inventory contains no observed inversion.',
    });
  });

  it('rejects malformed repository paths and oversized input', () => {
    for (const path of ['/src/a.ts', '../a.ts', 'src/../a.ts', 'src\\a.ts', './a.ts']) {
      expect(() =>
        findLockOrderInversions({
          complete: true,
          observations: [observation('a', 'x', 'y', path, 1)],
        }),
      ).toThrow();
    }
    expect(() =>
      findLockOrderInversions({
        complete: true,
        observations: Array.from({ length: 2001 }, (_, index) =>
          observation(`actor-${index}`, 'a', 'b', `src/${index}.ts`, 1),
        ),
      }),
    ).toThrow();
  });
});
