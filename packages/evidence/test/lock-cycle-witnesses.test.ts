import { describe, expect, it } from 'vitest';
import { findLockCycleWitnesses } from '../src/lock-cycle-witnesses.js';

const observation = (
  actor: string,
  heldLock: string,
  nextLock: string,
  path: string,
  line: number,
) => ({ actor, heldLock, nextLock, location: { path, line } });

describe('RaceWatch lock cycle witnesses', () => {
  it('reports a three-actor cycle witness with actors and source locations', () => {
    const result = findLockCycleWitnesses({
      complete: true,
      observations: [
        observation('worker-a', 'lock:alpha', 'lock:beta', 'src/a.ts', 10),
        observation('worker-b', 'lock:beta', 'lock:gamma', 'src/b.ts', 20),
        observation('worker-c', 'lock:gamma', 'lock:alpha', 'src/c.ts', 30),
      ],
    });

    expect(result).toEqual({
      complete: true,
      evidenceLevel: 'model_inferred',
      truncated: false,
      findings: [
        {
          componentLocks: ['lock:alpha', 'lock:beta', 'lock:gamma'],
          cycleLocks: ['lock:alpha', 'lock:beta', 'lock:gamma'],
          edges: [
            {
              heldLock: 'lock:alpha',
              nextLock: 'lock:beta',
              actor: 'worker-a',
              location: { path: 'src/a.ts', line: 10 },
            },
            {
              heldLock: 'lock:beta',
              nextLock: 'lock:gamma',
              actor: 'worker-b',
              location: { path: 'src/b.ts', line: 20 },
            },
            {
              heldLock: 'lock:gamma',
              nextLock: 'lock:alpha',
              actor: 'worker-c',
              location: { path: 'src/c.ts', line: 30 },
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
      summary: 'Observed 1 possible multi-lock cycle witness across distinct actors.',
    });
    expect(result.summary).not.toMatch(/reproduced/i);
  });

  it('returns one deterministic directed witness for a longer cycle with a shortcut', () => {
    const observations = [
      observation('actor-1', 'lock:a', 'lock:b', 'src/ab.ts', 12),
      observation('actor-2', 'lock:b', 'lock:c', 'src/bc.ts', 18),
      observation('actor-3', 'lock:c', 'lock:d', 'src/cd.ts', 24),
      observation('actor-4', 'lock:d', 'lock:a', 'src/da.ts', 31),
      // Shortcut edge within the same strongly connected component.
      observation('actor-5', 'lock:a', 'lock:c', 'src/ac.ts', 7),
    ];

    const result = findLockCycleWitnesses({ complete: true, observations });
    expect(result.findings).toHaveLength(1);
    const [witness] = result.findings;
    expect(witness!.componentLocks).toEqual(['lock:a', 'lock:b', 'lock:c', 'lock:d']);
    expect(witness!.cycleLocks.length).toBeGreaterThanOrEqual(3);
    expect(new Set(witness!.cycleLocks).size).toBe(witness!.cycleLocks.length);
    expect(witness!.edges.length).toBe(witness!.cycleLocks.length);
    expect(witness!.evidenceLevel).toBe('model_inferred');

    // Every edge must be an actual closing edge from the supplied observations.
    const observedKeys = new Set(
      observations.map(
        (o) => `${o.actor}\0${o.heldLock}\0${o.nextLock}\0${o.location.path}\0${o.location.line}`,
      ),
    );
    for (let i = 0; i < witness!.edges.length; i++) {
      const edge = witness!.edges[i]!;
      expect(edge.heldLock).toBe(witness!.cycleLocks[i]);
      expect(edge.nextLock).toBe(witness!.cycleLocks[(i + 1) % witness!.cycleLocks.length]);
      expect(
        observedKeys.has(
          `${edge.actor}\0${edge.heldLock}\0${edge.nextLock}\0${edge.location.path}\0${edge.location.line}`,
        ),
      ).toBe(true);
    }
  });

  it('returns no witnesses for acyclic branching graphs', () => {
    const result = findLockCycleWitnesses({
      complete: true,
      observations: [
        observation('actor-1', 'lock:root', 'lock:left', 'src/root.ts', 1),
        observation('actor-2', 'lock:root', 'lock:right', 'src/root.ts', 2),
        observation('actor-3', 'lock:left', 'lock:leaf', 'src/left.ts', 5),
        observation('actor-4', 'lock:right', 'lock:leaf', 'src/right.ts', 9),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.summary).toBe(
      'Complete lock cycle inventory contains no observed multi-actor cycle of at least three locks.',
    );
  });

  it('deduplicates repeated observations deterministically', () => {
    const a = observation('worker-a', 'lock:a', 'lock:b', 'src/a.ts', 1);
    const b = observation('worker-b', 'lock:b', 'lock:c', 'src/b.ts', 2);
    const c = observation('worker-c', 'lock:c', 'lock:a', 'src/c.ts', 3);

    const once = findLockCycleWitnesses({ complete: true, observations: [a, b, c] });
    const repeated = findLockCycleWitnesses({
      complete: true,
      observations: [c, a, b, a, c, b, c],
    });
    expect(repeated).toEqual(once);
  });

  it('produces identical output across input permutations', () => {
    const base = [
      observation('worker-1', 'lock:a', 'lock:b', 'src/a.ts', 10),
      observation('worker-2', 'lock:b', 'lock:c', 'src/b.ts', 20),
      observation('worker-3', 'lock:c', 'lock:a', 'src/c.ts', 30),
      observation('worker-4', 'lock:x', 'lock:y', 'src/x.ts', 10),
      observation('worker-5', 'lock:y', 'lock:z', 'src/y.ts', 20),
      observation('worker-6', 'lock:z', 'lock:x', 'src/z.ts', 30),
    ];

    const forward = findLockCycleWitnesses({ complete: true, observations: base });
    const reversed = findLockCycleWitnesses({
      complete: true,
      observations: [...base].reverse(),
    });
    const rotated = findLockCycleWitnesses({
      complete: true,
      observations: [...base.slice(2), ...base.slice(0, 2)],
    });

    expect(reversed).toEqual(forward);
    expect(rotated).toEqual(forward);
    expect(forward.findings.map((f) => f.componentLocks)).toEqual([
      ['lock:a', 'lock:b', 'lock:c'],
      ['lock:x', 'lock:y', 'lock:z'],
    ]);
  });

  it('ignores two-lock-only cycles', () => {
    const result = findLockCycleWitnesses({
      complete: true,
      observations: [
        observation('worker-a', 'lock:alpha', 'lock:beta', 'src/a.ts', 8),
        observation('worker-b', 'lock:beta', 'lock:alpha', 'src/b.ts', 19),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('suppresses cycles supported solely by a single actor', () => {
    const result = findLockCycleWitnesses({
      complete: true,
      observations: [
        observation('solo', 'lock:a', 'lock:b', 'src/solo.ts', 1),
        observation('solo', 'lock:b', 'lock:c', 'src/solo.ts', 2),
        observation('solo', 'lock:c', 'lock:a', 'src/solo.ts', 3),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe(
      'Complete lock cycle inventory contains no observed multi-actor cycle of at least three locks.',
    );
  });

  it('continues after a single-actor cycle to find another cycle in the component', () => {
    const observations = [
      observation('X', 'A', 'B', 'src/x.ts', 1),
      observation('X', 'B', 'C', 'src/x.ts', 2),
      observation('X', 'C', 'A', 'src/x.ts', 3),
      observation('Y', 'A', 'C', 'src/y.ts', 1),
      observation('Y', 'C', 'B', 'src/y.ts', 2),
      observation('Z', 'B', 'A', 'src/z.ts', 1),
    ];
    const result = findLockCycleWitnesses({ complete: true, observations });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.cycleLocks).toEqual(['A', 'C', 'B']);
    expect(result.findings[0]!.edges.map((edge) => edge.actor)).toEqual(['Y', 'Y', 'Z']);
    expect(
      findLockCycleWitnesses({ complete: true, observations: [...observations].reverse() }),
    ).toEqual(result);
  });

  it('does not claim absence when rejected paths leave other cycles unexplored', () => {
    const result = findLockCycleWitnesses({
      complete: true,
      observations: [
        observation('X', 'A', 'B', 'src/x.ts', 1),
        observation('X', 'B', 'C', 'src/x.ts', 2),
        observation('X', 'C', 'A', 'src/x.ts', 3),
        observation('Y', 'A', 'D', 'src/y.ts', 1),
        observation('Y', 'D', 'A', 'src/y.ts', 2),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.summary).toContain('may have been missed');
  });

  it('diversifies edge actor selection when multiple actors observe the same edge', () => {
    const result = findLockCycleWitnesses({
      complete: true,
      observations: [
        observation('actor-a', 'lock:a', 'lock:b', 'src/a.ts', 1),
        observation('actor-b', 'lock:a', 'lock:b', 'src/z.ts', 9),
        observation('actor-a', 'lock:b', 'lock:c', 'src/b.ts', 2),
        observation('actor-a', 'lock:c', 'lock:a', 'src/c.ts', 3),
      ],
    });
    expect(result.findings).toHaveLength(1);
    const actors = new Set(result.findings[0]!.edges.map((edge) => edge.actor));
    expect(actors).toEqual(new Set(['actor-a', 'actor-b']));
  });

  it('distinguishes incomplete collection from a complete inventory without cycles', () => {
    const incompleteEmpty = findLockCycleWitnesses({ complete: false, observations: [] });
    expect(incompleteEmpty).toMatchObject({
      complete: false,
      evidenceLevel: 'model_inferred',
      truncated: false,
      findings: [],
      summary:
        'Lock cycle inventory is incomplete; no conclusion can be drawn from missing observations.',
    });

    const incompleteWithCycle = findLockCycleWitnesses({
      complete: false,
      observations: [
        observation('worker-a', 'lock:a', 'lock:b', 'src/a.ts', 1),
        observation('worker-b', 'lock:b', 'lock:c', 'src/b.ts', 2),
        observation('worker-c', 'lock:c', 'lock:a', 'src/c.ts', 3),
      ],
    });
    expect(incompleteWithCycle.complete).toBe(false);
    expect(incompleteWithCycle.findings).toHaveLength(1);
    expect(incompleteWithCycle.summary).toBe(
      'Lock cycle inventory is incomplete; no conclusion can be drawn from missing observations.',
    );
  });

  it('rejects malformed inputs, paths, self-loops, and oversized observation lists', () => {
    for (const path of ['/src/a.ts', '../a.ts', 'src/../a.ts', 'src\\a.ts', './a.ts']) {
      expect(() =>
        findLockCycleWitnesses({
          complete: true,
          observations: [observation('a', 'x', 'y', path, 1)],
        }),
      ).toThrow();
    }
    expect(() =>
      findLockCycleWitnesses({
        complete: true,
        observations: [observation('a', 'x', 'x', 'src/a.ts', 1)],
      }),
    ).toThrow();
    expect(() =>
      findLockCycleWitnesses({
        complete: true,
        observations: Array.from({ length: 2001 }, (_, index) =>
          observation(`actor-${index}`, 'a', 'b', `src/${index}.ts`, 1),
        ),
      }),
    ).toThrow();
  });

  it('ignores star-like strongly connected components with no simple cycle of length three or more', () => {
    const result = findLockCycleWitnesses({
      complete: true,
      observations: [
        observation('actor-1', 'lock:hub', 'lock:a', 'src/1.ts', 1),
        observation('actor-2', 'lock:a', 'lock:hub', 'src/2.ts', 2),
        observation('actor-3', 'lock:hub', 'lock:b', 'src/3.ts', 3),
        observation('actor-4', 'lock:b', 'lock:hub', 'src/4.ts', 4),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.truncated).toBe(false);
  });
});
