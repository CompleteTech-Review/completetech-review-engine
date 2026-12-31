import { describe, expect, it } from 'vitest';
import {
  findLockJoinDependencies,
  LOCK_JOIN_DEPENDENCY_VERSION,
  type JoinObservation,
  type WorkerLockAcquisition,
} from '../src/lock-join-dependency.js';

const held = (
  lockId: string,
  mode: 'exclusive' | 'shared' = 'exclusive',
  releasedBeforeJoin = false,
) => ({ lockId, mode, releasedBeforeJoin });

const joinObs = (overrides: Partial<JoinObservation> = {}): JoinObservation => ({
  pathId: 'path-1',
  feasible: true,
  pathComplete: true,
  joiningActor: 'main',
  joinedActor: 'worker-a',
  joinMode: 'blocking',
  workerState: 'active',
  heldLocks: [held('lock:alpha')],
  location: { path: 'src/coordinator.ts', line: 42 },
  ...overrides,
});

const acqObs = (overrides: Partial<WorkerLockAcquisition> = {}): WorkerLockAcquisition => ({
  pathId: 'path-1',
  feasible: true,
  pathComplete: true,
  workerActor: 'worker-a',
  lockId: 'lock:alpha',
  required: true,
  orderBeforeCompletion: 'before',
  location: { path: 'src/worker.ts', line: 17 },
  ...overrides,
});

describe('RaceWatch lock-join dependency check', () => {
  it('reports matching lock identities and both source sites as model_inferred', () => {
    const result = findLockJoinDependencies({
      complete: true,
      joins: [joinObs()],
      acquisitions: [acqObs()],
    });

    expect(result).toMatchObject({
      checkerVersion: LOCK_JOIN_DEPENDENCY_VERSION,
      status: 'complete',
      complete: true,
      evidenceLevel: 'model_inferred',
      inconclusive: [],
      findings: [
        {
          code: 'possible-blocking-join-lock-dependency',
          pathId: 'path-1',
          joiningActor: 'main',
          joinedActor: 'worker-a',
          matchingLocks: ['lock:alpha'],
          joinLocation: { path: 'src/coordinator.ts', line: 42 },
          acquisitionLocations: [
            { lockId: 'lock:alpha', location: { path: 'src/worker.ts', line: 17 } },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(result.summary).toMatch(/possible blocking join/i);
    expect(result.summary).not.toMatch(/deadlock confirmed|deadlock occurred|proven deadlock/i);
  });

  it('reports two concurrent joins on distinct workers or paths independently', () => {
    const result = findLockJoinDependencies({
      complete: true,
      joins: [
        joinObs({
          pathId: 'path-b',
          joiningActor: 'coord-2',
          joinedActor: 'worker-b',
          heldLocks: [held('lock:beta')],
          location: { path: 'src/b.ts', line: 20 },
        }),
        joinObs({
          pathId: 'path-a',
          joiningActor: 'coord-1',
          joinedActor: 'worker-a',
          heldLocks: [held('lock:alpha')],
          location: { path: 'src/a.ts', line: 10 },
        }),
      ],
      acquisitions: [
        acqObs({
          pathId: 'path-a',
          workerActor: 'worker-a',
          lockId: 'lock:alpha',
          location: { path: 'src/worker-a.ts', line: 12 },
        }),
        acqObs({
          pathId: 'path-b',
          workerActor: 'worker-b',
          lockId: 'lock:beta',
          location: { path: 'src/worker-b.ts', line: 22 },
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((finding) => finding.pathId)).toEqual(['path-a', 'path-b']);
    expect(result.findings[0]?.matchingLocks).toEqual(['lock:alpha']);
    expect(result.findings[1]?.matchingLocks).toEqual(['lock:beta']);
  });

  it('reports nested exclusive holdings matching worker acquisitions', () => {
    const result = findLockJoinDependencies({
      complete: true,
      joins: [
        joinObs({
          heldLocks: [
            held('lock:outer'),
            held('lock:shared', 'shared'),
            held('lock:inner'),
            held('lock:released', 'exclusive', true),
          ],
        }),
      ],
      acquisitions: [
        acqObs({ lockId: 'lock:inner', location: { path: 'src/worker.ts', line: 30 } }),
        acqObs({ lockId: 'lock:outer', location: { path: 'src/worker.ts', line: 12 } }),
        acqObs({ lockId: 'lock:shared', location: { path: 'src/worker.ts', line: 18 } }),
        acqObs({ lockId: 'lock:released', location: { path: 'src/worker.ts', line: 24 } }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        code: 'possible-blocking-join-lock-dependency',
        pathId: 'path-1',
        joiningActor: 'main',
        joinedActor: 'worker-a',
        matchingLocks: ['lock:inner', 'lock:outer'],
        joinLocation: { path: 'src/coordinator.ts', line: 42 },
        acquisitionLocations: [
          { lockId: 'lock:inner', location: { path: 'src/worker.ts', line: 30 } },
          { lockId: 'lock:outer', location: { path: 'src/worker.ts', line: 12 } },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('excludes a worker requiring a different lock', () => {
    const result = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ heldLocks: [held('lock:alpha')] })],
      acquisitions: [acqObs({ lockId: 'lock:other' })],
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('excludes completed workers, nonblocking polls, released locks, and unrelated workers', () => {
    const completed = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ workerState: 'completed' })],
      acquisitions: [acqObs()],
    });
    const nonblocking = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ joinMode: 'nonblocking_poll' })],
      acquisitions: [acqObs()],
    });
    const released = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ heldLocks: [held('lock:alpha', 'exclusive', true)] })],
      acquisitions: [acqObs()],
    });
    const unrelatedWorker = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ joinedActor: 'worker-a' })],
      acquisitions: [acqObs({ workerActor: 'worker-unrelated' })],
    });
    const differentPath = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ pathId: 'path-1' })],
      acquisitions: [acqObs({ pathId: 'path-2' })],
    });
    const infeasible = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ feasible: false })],
      acquisitions: [acqObs()],
    });
    const optionalAcq = findLockJoinDependencies({
      complete: true,
      joins: [joinObs()],
      acquisitions: [acqObs({ required: false })],
    });
    const afterCompletion = findLockJoinDependencies({
      complete: true,
      joins: [joinObs()],
      acquisitions: [acqObs({ orderBeforeCompletion: 'after' })],
    });

    for (const res of [
      completed,
      nonblocking,
      released,
      unrelatedWorker,
      differentPath,
      infeasible,
      optionalAcq,
      afterCompletion,
    ]) {
      expect(res.status).toBe('complete');
      expect(res.findings).toEqual([]);
      expect(res.inconclusive).toEqual([]);
    }
  });

  it('excludes cancellation before join', () => {
    const result = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ workerState: 'cancelled_before_join' })],
      acquisitions: [acqObs()],
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('deduplicates duplicate observations cleanly', () => {
    const join = joinObs({
      heldLocks: [held('lock:beta'), held('lock:alpha'), held('lock:beta')],
    });
    const acqA = acqObs({ lockId: 'lock:alpha', location: { path: 'src/worker.ts', line: 10 } });
    const acqB = acqObs({ lockId: 'lock:beta', location: { path: 'src/worker.ts', line: 20 } });

    const once = findLockJoinDependencies({
      complete: true,
      joins: [join],
      acquisitions: [acqA, acqB],
    });
    const duplicated = findLockJoinDependencies({
      complete: true,
      joins: [join, join],
      acquisitions: [acqB, acqA, acqA, acqB],
    });

    expect(duplicated).toEqual(once);
    expect(duplicated.findings).toHaveLength(1);
    expect(duplicated.findings[0]?.acquisitionLocations).toHaveLength(2);
  });

  it('keeps unknown acquisition order, unknown worker state, and incomplete paths inconclusive', () => {
    const incompleteSnapshot = findLockJoinDependencies({
      complete: false,
      joins: [],
      acquisitions: [],
    });
    expect(incompleteSnapshot).toMatchObject({
      status: 'inconclusive',
      complete: false,
      findings: [],
      inconclusive: [{ reason: 'incomplete-snapshot' }],
    });

    const incompleteJoinPath = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ pathComplete: false })],
      acquisitions: [acqObs()],
    });
    expect(incompleteJoinPath.status).toBe('inconclusive');
    expect(incompleteJoinPath.findings).toEqual([]);
    expect(incompleteJoinPath.inconclusive).toEqual([
      {
        reason: 'incomplete-path',
        pathId: 'path-1',
        joiningActor: 'main',
        joinedActor: 'worker-a',
      },
    ]);

    const incompleteAcqPath = findLockJoinDependencies({
      complete: true,
      joins: [joinObs()],
      acquisitions: [acqObs({ pathComplete: false })],
    });
    expect(incompleteAcqPath.status).toBe('inconclusive');
    expect(incompleteAcqPath.findings).toEqual([]);
    expect(incompleteAcqPath.inconclusive).toEqual([
      {
        reason: 'incomplete-path',
        pathId: 'path-1',
        joiningActor: 'main',
        joinedActor: 'worker-a',
        lockId: 'lock:alpha',
      },
    ]);

    const unknownOrder = findLockJoinDependencies({
      complete: true,
      joins: [joinObs()],
      acquisitions: [acqObs({ orderBeforeCompletion: 'unknown' })],
    });
    expect(unknownOrder.status).toBe('inconclusive');
    expect(unknownOrder.findings).toEqual([]);
    expect(unknownOrder.inconclusive).toEqual([
      {
        reason: 'unknown-acquisition-order',
        pathId: 'path-1',
        joiningActor: 'main',
        joinedActor: 'worker-a',
        lockId: 'lock:alpha',
      },
    ]);

    const unknownWorkerState = findLockJoinDependencies({
      complete: true,
      joins: [joinObs({ workerState: 'unknown' })],
      acquisitions: [acqObs()],
    });
    expect(unknownWorkerState.status).toBe('inconclusive');
    expect(unknownWorkerState.findings).toEqual([]);
    expect(unknownWorkerState.inconclusive).toEqual([
      {
        reason: 'unknown-worker-state',
        pathId: 'path-1',
        joiningActor: 'main',
        joinedActor: 'worker-a',
      },
    ]);
  });

  it('produces deterministic ordering independent of input order', () => {
    const joinsA = [
      joinObs({
        pathId: 'path-2',
        joiningActor: 'coord-z',
        joinedActor: 'worker-z',
        heldLocks: [held('lock:z'), held('lock:a')],
        location: { path: 'src/z.ts', line: 90 },
      }),
      joinObs({
        pathId: 'path-1',
        joiningActor: 'coord-a',
        joinedActor: 'worker-a',
        heldLocks: [held('lock:m'), held('lock:b')],
        location: { path: 'src/a.ts', line: 10 },
      }),
    ];
    const acqsA = [
      acqObs({
        pathId: 'path-2',
        workerActor: 'worker-z',
        lockId: 'lock:z',
        location: { path: 'src/wz.ts', line: 40 },
      }),
      acqObs({
        pathId: 'path-2',
        workerActor: 'worker-z',
        lockId: 'lock:a',
        location: { path: 'src/wz.ts', line: 15 },
      }),
      acqObs({
        pathId: 'path-1',
        workerActor: 'worker-a',
        lockId: 'lock:m',
        location: { path: 'src/wa.ts', line: 25 },
      }),
      acqObs({
        pathId: 'path-1',
        workerActor: 'worker-a',
        lockId: 'lock:b',
        location: { path: 'src/wa.ts', line: 11 },
      }),
    ];

    const first = findLockJoinDependencies({
      complete: true,
      joins: joinsA,
      acquisitions: acqsA,
    });
    const reversed = findLockJoinDependencies({
      complete: true,
      joins: [...joinsA].reverse().map((item) => ({
        ...item,
        heldLocks: [...item.heldLocks].reverse(),
      })),
      acquisitions: [...acqsA].reverse(),
    });

    expect(reversed).toEqual(first);
    expect(first.findings.map((finding) => finding.pathId)).toEqual(['path-1', 'path-2']);
    expect(first.findings[0]?.matchingLocks).toEqual(['lock:b', 'lock:m']);
    expect(first.findings[1]?.matchingLocks).toEqual(['lock:a', 'lock:z']);
  });

  it('rejects malformed paths, self-joins, control characters, and oversized inputs', () => {
    for (const path of ['/src/a.ts', '../a.ts', 'src/../a.ts', 'src\\a.ts', './a.ts']) {
      expect(() =>
        findLockJoinDependencies({
          complete: true,
          joins: [joinObs({ location: { path, line: 1 } })],
          acquisitions: [],
        }),
      ).toThrow();
    }

    expect(() =>
      findLockJoinDependencies({
        complete: true,
        joins: [joinObs({ joiningActor: 'worker-a', joinedActor: 'worker-a' })],
        acquisitions: [],
      }),
    ).toThrow();

    expect(() =>
      findLockJoinDependencies({
        complete: true,
        joins: [joinObs({ pathId: 'bad\u0000id' })],
        acquisitions: [],
      }),
    ).toThrow();

    expect(() =>
      findLockJoinDependencies({
        complete: true,
        joins: Array.from({ length: 2001 }, (_, index) =>
          joinObs({ pathId: `path-${index}`, location: { path: `src/${index}.ts`, line: 1 } }),
        ),
        acquisitions: [],
      }),
    ).toThrow();
  });
});
