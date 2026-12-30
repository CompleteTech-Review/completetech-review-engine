import { describe, expect, it } from 'vitest';
import {
  findRepeatedLockAcquisitions,
  type LockReentrancyOperation,
} from '../src/lock-reentrancy-review.js';

const location = (line: number) => ({ path: 'src/worker.ts', line });
const acquire = (lockId: string, line: number, extra: Record<string, unknown> = {}) => ({
  kind: 'acquire' as const,
  lockId,
  reentrant: false as const,
  mode: 'blocking' as const,
  ownership: 'known' as const,
  location: location(line),
  ...extra,
});
const release = (lockId: string, line: number) => ({
  kind: 'release' as const,
  lockId,
  ownership: 'known' as const,
  location: location(line),
});
const path = (pathId: string, operations: LockReentrancyOperation[], context = 'worker') => ({
  context,
  pathId,
  complete: true,
  segments: [{ segmentId: 0, operations }],
});

describe('RaceWatch repeated lock acquisitions', () => {
  it('retains both locations for a second blocking acquisition while held', () => {
    expect(
      findRepeatedLockAcquisitions({
        paths: [path('linear', [acquire('lock-1', 4), acquire('lock-1', 9)])],
      }),
    ).toMatchObject({
      complete: true,
      evidenceLevel: 'model_inferred',
      findings: [
        {
          lockId: 'lock-1',
          firstAcquisition: location(4),
          secondAcquisition: location(9),
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('allows balanced release and reacquisition', () => {
    expect(
      findRepeatedLockAcquisitions({
        paths: [
          path('balanced', [acquire('lock-1', 1), release('lock-1', 2), acquire('lock-1', 3)]),
        ],
      }).findings,
    ).toEqual([]);
  });

  it('keeps branching paths independent and reports nested repeated ownership', () => {
    expect(
      findRepeatedLockAcquisitions({
        paths: [
          path('branch-a', [acquire('shared', 2)]),
          path('branch-b', [acquire('shared', 5), release('shared', 6), acquire('shared', 7)]),
          path('nested', [acquire('shared', 10), acquire('shared', 11), acquire('shared', 12)]),
        ],
      }).findings,
    ).toMatchObject([
      {
        pathId: 'nested',
        firstAcquisition: location(10),
        secondAcquisition: location(11),
      },
    ]);
  });

  it('isolates interleaved contexts and distinct instances with matching display names', () => {
    const result = findRepeatedLockAcquisitions({
      paths: [
        path('a', [{ ...acquire('instance:1', 1), displayName: 'mutex' }], 'ctx-a'),
        path(
          'b',
          [
            { ...acquire('instance:2', 2), displayName: 'mutex' },
            { ...acquire('instance:2', 3), displayName: 'mutex' },
          ],
          'ctx-b',
        ),
      ],
    });
    expect(result.findings).toMatchObject([{ context: 'ctx-b', lockId: 'instance:2' }]);
    expect(result.findings[0]?.lockId).not.toBe('mutex');
  });

  it('ignores unsuccessful try-lock attempts and explicitly reentrant acquisitions', () => {
    const tryLock = {
      kind: 'acquire' as const,
      lockId: 'l',
      reentrant: false as const,
      mode: 'try' as const,
      acquired: false,
      ownership: 'known' as const,
      location: location(2),
    };
    expect(
      findRepeatedLockAcquisitions({
        paths: [
          path('tries', [acquire('l', 1), tryLock]),
          path('reentrant', [
            { ...acquire('r', 3), reentrant: true },
            { ...acquire('r', 4), reentrant: true },
          ]),
        ],
      }).findings,
    ).toEqual([]);
  });

  it('tracks balanced reentrant ownership so releases do not hide later findings', () => {
    const result = findRepeatedLockAcquisitions({
      paths: [
        path('reentrant-before', [
          { ...acquire('r', 1), reentrant: true },
          release('r', 2),
          acquire('m', 3),
          acquire('m', 4),
        ]),
        path('nested-reentrant', [
          { ...acquire('r', 5), reentrant: true },
          { ...acquire('r', 6), reentrant: true },
          release('r', 7),
          release('r', 8),
        ]),
      ],
    });

    expect(result.complete).toBe(true);
    expect(result.findings).toMatchObject([
      {
        pathId: 'reentrant-before',
        lockId: 'm',
        firstAcquisition: location(3),
        secondAcquisition: location(4),
      },
    ]);
  });

  it('marks a successful try-lock with unknown reentrancy inconclusive', () => {
    const result = findRepeatedLockAcquisitions({
      paths: [
        path('unknown-try', [
          {
            kind: 'acquire',
            lockId: 'l',
            reentrant: 'unknown',
            mode: 'try',
            acquired: true,
            ownership: 'known',
            location: location(1),
          },
        ]),
      ],
    });

    expect(result).toMatchObject({
      complete: false,
      inconclusivePaths: ['worker/unknown-try'],
      findings: [],
    });
  });

  it('does not treat a successful try-lock as a blocking second acquisition', () => {
    const successfulTry = {
      kind: 'acquire' as const,
      lockId: 'l',
      reentrant: false as const,
      mode: 'try' as const,
      acquired: true,
      ownership: 'known' as const,
      location: location(2),
    };
    expect(
      findRepeatedLockAcquisitions({
        paths: [path('try-success', [acquire('l', 1), successfulTry])],
      }).findings,
    ).toEqual([]);
  });

  it('marks unknown ownership, missing segments and unsupported operations inconclusive', () => {
    const unknown: LockReentrancyOperation = { ...acquire('l', 2), ownership: 'unknown' };
    const result = findRepeatedLockAcquisitions({
      paths: [
        path('unknown', [acquire('l', 1), unknown]),
        {
          context: 'worker',
          pathId: 'gap',
          complete: true,
          segments: [
            { segmentId: 0, operations: [acquire('l', 3)] },
            { segmentId: 2, operations: [acquire('l', 4)] },
          ],
        },
        path('unsupported', [{ kind: 'unsupported' }]),
      ],
    });
    expect(result.complete).toBe(false);
    expect(result.inconclusivePaths).toEqual([
      'worker/gap',
      'worker/unknown',
      'worker/unsupported',
    ]);
    expect(result.findings).toEqual([]);
  });

  it('bounds paths and operations', () => {
    expect(() =>
      findRepeatedLockAcquisitions({
        paths: Array.from({ length: 201 }, (_, index) => path(String(index), [])),
      }),
    ).toThrow();
    expect(() =>
      findRepeatedLockAcquisitions({
        paths: [
          path(
            'large',
            Array.from({ length: 2001 }, (_, index) => acquire(`l-${index}`, index + 1)),
          ),
        ],
      }),
    ).toThrow();
  });
});
