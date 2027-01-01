import { describe, expect, it, vi } from 'vitest';
import type { LockCycleWitnessResult } from '../src/lock-cycle-witnesses.js';
import * as lockCycleWitnesses from '../src/lock-cycle-witnesses.js';
import { findLockCycleNewParticipants } from '../src/lock-cycle-new-participants.js';

const observation = (
  actor: string,
  heldLock: string,
  nextLock: string,
  path: string,
  line: number,
) => ({ actor, heldLock, nextLock, location: { path, line } });

const threeCycle = (
  locks: readonly [string, string, string],
  actors: readonly [string, string, string],
  basePath: string,
  baseLine = 10,
) => [
  observation(actors[0], locks[0], locks[1], `${basePath}-1.ts`, baseLine),
  observation(actors[1], locks[1], locks[2], `${basePath}-2.ts`, baseLine + 10),
  observation(actors[2], locks[2], locks[0], `${basePath}-3.ts`, baseLine + 20),
];

describe('RaceWatch lock cycle new participants', () => {
  it('reports newly added locks when an existing cyclic component expands and distinguishes witness-path membership', () => {
    const base = {
      complete: true,
      observations: threeCycle(['lock:a', 'lock:b', 'lock:c'], ['w1', 'w2', 'w3'], 'src/base'),
    };
    // Add lock:d to the cycle as a shortcut path that is not necessarily on the
    // shortest displayed witness cycle (a -> b -> c -> a vs a -> b -> d -> a).
    const head = {
      complete: true,
      observations: [
        ...threeCycle(['lock:a', 'lock:b', 'lock:c'], ['w1', 'w2', 'w3'], 'src/head'),
        observation('w4', 'lock:c', 'lock:d', 'src/head-4.ts', 40),
        observation('w5', 'lock:d', 'lock:a', 'src/head-5.ts', 50),
      ],
    };

    const result = findLockCycleNewParticipants({ base, head });
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.baseComplete).toBe(true);
    expect(result.headComplete).toBe(true);
    expect(result.baseTruncated).toBe(false);
    expect(result.headTruncated).toBe(false);
    expect(result.findings).toHaveLength(1);

    const [finding] = result.findings;
    expect(finding!.evidenceLevel).toBe('model_inferred');
    expect(finding!.componentLocks).toEqual(['lock:a', 'lock:b', 'lock:c', 'lock:d']);
    expect(finding!.newComponentLocks).toEqual(['lock:d']);
    expect(finding!.headWitness.cycleLocks).toEqual(['lock:a', 'lock:b', 'lock:c']);
    expect(finding!.headWitness.edges.map((edge) => edge.actor)).toEqual(['w1', 'w2', 'w3']);
    expect(finding!.headWitness.edges.map((edge) => edge.location)).toEqual([
      { path: 'src/head-1.ts', line: 10 },
      { path: 'src/head-2.ts', line: 20 },
      { path: 'src/head-3.ts', line: 30 },
    ]);
    // lock:d joined the cyclic component but is not on the displayed witness path.
    expect(finding!.newCycleLocks).toEqual([]);
    expect(finding!.newNonWitnessComponentLocks).toEqual(['lock:d']);
    expect(result.summary).toContain('cannot establish a runtime deadlock');
    expect(result.summary).not.toMatch(/reproduced/i);
  });

  it('reports all locks of a fresh disconnected multi-actor cycle', () => {
    const base = {
      complete: true,
      observations: threeCycle(['lock:a', 'lock:b', 'lock:c'], ['w1', 'w2', 'w3'], 'src/base'),
    };
    const head = {
      complete: true,
      observations: [
        ...base.observations,
        ...threeCycle(['lock:x', 'lock:y', 'lock:z'], ['u1', 'u2', 'u3'], 'src/new'),
      ],
    };

    const result = findLockCycleNewParticipants({ base, head });
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toHaveLength(1);

    const [finding] = result.findings;
    expect(finding!.componentLocks).toEqual(['lock:x', 'lock:y', 'lock:z']);
    expect(finding!.newComponentLocks).toEqual(['lock:x', 'lock:y', 'lock:z']);
    expect(finding!.newCycleLocks).toEqual(['lock:x', 'lock:y', 'lock:z']);
    expect(finding!.newNonWitnessComponentLocks).toEqual([]);
    expect(finding!.headWitness.edges).toEqual([
      {
        heldLock: 'lock:x',
        nextLock: 'lock:y',
        actor: 'u1',
        location: { path: 'src/new-1.ts', line: 10 },
      },
      {
        heldLock: 'lock:y',
        nextLock: 'lock:z',
        actor: 'u2',
        location: { path: 'src/new-2.ts', line: 20 },
      },
      {
        heldLock: 'lock:z',
        nextLock: 'lock:x',
        actor: 'u3',
        location: { path: 'src/new-3.ts', line: 30 },
      },
    ]);
  });

  it('does not report an acyclic tail attached to an existing cyclic component', () => {
    const base = {
      complete: true,
      observations: threeCycle(['lock:a', 'lock:b', 'lock:c'], ['w1', 'w2', 'w3'], 'src/base'),
    };
    const head = {
      complete: true,
      observations: [
        ...base.observations,
        observation('w4', 'lock:c', 'lock:tail-1', 'src/tail-1.ts', 40),
        observation('w5', 'lock:tail-1', 'lock:tail-2', 'src/tail-2.ts', 50),
      ],
    };

    const result = findLockCycleNewParticipants({ base, head });
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([]);
    expect(result.summary).toContain('No locks newly appeared');
  });

  it('reports no new participants when two existing components merge with unchanged lock membership', () => {
    const base = {
      complete: true,
      observations: [
        ...threeCycle(['lock:a', 'lock:b', 'lock:c'], ['w1', 'w2', 'w3'], 'src/left'),
        ...threeCycle(['lock:d', 'lock:e', 'lock:f'], ['w4', 'w5', 'w6'], 'src/right'),
      ],
    };
    const head = {
      complete: true,
      observations: [
        ...base.observations,
        observation('w7', 'lock:c', 'lock:d', 'src/bridge-1.ts', 70),
        observation('w8', 'lock:f', 'lock:a', 'src/bridge-2.ts', 80),
      ],
    };

    const result = findLockCycleNewParticipants({ base, head });
    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('does not attribute changes when only actor locations, input order, or duplicates change', () => {
    const base = {
      complete: true,
      observations: threeCycle(['lock:a', 'lock:b', 'lock:c'], ['w1', 'w2', 'w3'], 'src/base', 10),
    };
    const headObs = threeCycle(
      ['lock:a', 'lock:b', 'lock:c'],
      ['w1', 'w2', 'w3'],
      'src/moved',
      200,
    );
    const head = {
      complete: true,
      observations: [headObs[2]!, headObs[0]!, headObs[1]!, headObs[0]!, headObs[2]!],
    };

    const result = findLockCycleNewParticipants({ base, head });
    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('does not attribute changes when only the displayed witness path changes within the same component', () => {
    const base = {
      complete: true,
      observations: [
        observation('w1', 'lock:a', 'lock:b', 'src/a.ts', 1),
        observation('w2', 'lock:b', 'lock:c', 'src/b.ts', 2),
        observation('w3', 'lock:c', 'lock:d', 'src/c.ts', 3),
        observation('w4', 'lock:d', 'lock:a', 'src/d.ts', 4),
      ],
    };
    const head = {
      complete: true,
      observations: [
        ...base.observations,
        // Shortcut edge changes chosen cycleLocks without changing componentLocks.
        observation('w5', 'lock:a', 'lock:c', 'src/ac.ts', 5),
      ],
    };

    const result = findLockCycleNewParticipants({ base, head });
    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('treats incomplete base or head inventories as insufficient', () => {
    const cycle = threeCycle(['lock:a', 'lock:b', 'lock:c'], ['w1', 'w2', 'w3'], 'src/c');

    const incompleteBase = findLockCycleNewParticipants({
      base: { complete: false, observations: [] },
      head: { complete: true, observations: cycle },
    });
    expect(incompleteBase.status).toBe('insufficient');
    expect(incompleteBase.baseComplete).toBe(false);
    expect(incompleteBase.headComplete).toBe(true);
    expect(incompleteBase.findings).toEqual([]);
    expect(incompleteBase.evidenceLevel).toBe('model_inferred');

    const incompleteHead = findLockCycleNewParticipants({
      base: { complete: true, observations: [] },
      head: { complete: false, observations: cycle },
    });
    expect(incompleteHead.status).toBe('insufficient');
    expect(incompleteHead.baseComplete).toBe(true);
    expect(incompleteHead.headComplete).toBe(false);
    expect(incompleteHead.findings).toEqual([]);
  });

  it('treats truncated witness searches as insufficient without parsing summary prose', () => {
    const spy = vi.spyOn(lockCycleWitnesses, 'findLockCycleWitnesses');
    const stubResult = (truncated: boolean, summary: string): LockCycleWitnessResult => ({
      complete: true,
      evidenceLevel: 'model_inferred',
      findings: [],
      truncated,
      summary,
    });

    try {
      spy
        .mockReturnValueOnce(stubResult(true, 'clean summary text with no truncation keyword'))
        .mockReturnValueOnce(stubResult(false, 'truncated summary prose that should be ignored'));

      const baseTruncated = findLockCycleNewParticipants({
        base: { complete: true, observations: [] },
        head: { complete: true, observations: [] },
      });
      expect(baseTruncated.status).toBe('insufficient');
      expect(baseTruncated.baseTruncated).toBe(true);
      expect(baseTruncated.headTruncated).toBe(false);
      expect(baseTruncated.findings).toEqual([]);

      spy
        .mockReturnValueOnce(stubResult(false, 'summary mentions truncated and missed'))
        .mockReturnValueOnce(stubResult(false, 'summary mentions incomplete and reproduced'));

      const proseIgnored = findLockCycleNewParticipants({
        base: { complete: true, observations: [] },
        head: { complete: true, observations: [] },
      });
      expect(proseIgnored.status).toBe('complete');
      expect(proseIgnored.baseTruncated).toBe(false);
      expect(proseIgnored.headTruncated).toBe(false);
      expect(proseIgnored.findings).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects malformed snapshot container input', () => {
    expect(() =>
      findLockCycleNewParticipants(
        null as unknown as Parameters<typeof findLockCycleNewParticipants>[0],
      ),
    ).toThrow();
    expect(() =>
      findLockCycleNewParticipants({
        base: { complete: true, observations: [observation('w1', 'a', 'a', 'src/a.ts', 1)] },
        head: { complete: true, observations: [] },
      }),
    ).toThrow();
  });
});
