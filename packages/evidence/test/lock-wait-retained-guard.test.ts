import { describe, expect, it } from 'vitest';
import { findLockWaitRetainedGuards } from '../src/lock-wait-retained-guard.js';

const loc = (path: string, line: number) => ({ path, line });
const wait = (overrides: Record<string, unknown> = {}) => ({
  actor: 'worker',
  condition: 'condition:ready',
  associatedMutex: 'mutex:queue',
  associatedMutexReleasedBeforeWait: true,
  retainedLock: 'mutex:registry',
  retainedAcquisition: loc('src/worker.ts', 10),
  retainedAcquisitionOrder: 1,
  waitOrder: 3,
  location: loc('src/worker.ts', 12),
  ...overrides,
});
const notifier = (overrides: Record<string, unknown> = {}) => ({
  actor: 'notifier',
  condition: 'condition:ready',
  pathId: 'notify:ready',
  acquiredLock: 'mutex:registry',
  acquisition: loc('src/notifier.ts', 20),
  acquisitionOrder: 4,
  signalOrder: 5,
  signal: loc('src/notifier.ts', 22),
  ...overrides,
});
const analyze = (waits = [wait()], notifiers = [notifier()], options = {}) =>
  findLockWaitRetainedGuards({
    complete: true,
    notifierCoverageComplete: true,
    waits,
    notifiers,
    ...options,
  });

describe('RaceWatch retained-lock condition waits', () => {
  it('reports a two-lock wait with retained acquisition and notifier locations', () => {
    expect(analyze()).toMatchObject({
      complete: true,
      notifierCoverageComplete: true,
      inconclusive: false,
      evidenceLevel: 'model_inferred',
      findings: [
        {
          condition: 'condition:ready',
          associatedMutex: 'mutex:queue',
          retainedLock: 'mutex:registry',
          wait: { path: 'src/worker.ts', line: 12 },
          retainedAcquisition: { path: 'src/worker.ts', line: 10 },
          notifier: {
            actor: 'notifier',
            pathId: 'notify:ready',
            acquisition: { path: 'src/notifier.ts', line: 20 },
            signal: { path: 'src/notifier.ts', line: 22 },
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report a wait that does not release its associated mutex first', () => {
    expect(analyze([wait({ associatedMutexReleasedBeforeWait: false })]).findings).toEqual([]);
  });

  it('does not match an unrelated condition', () => {
    expect(analyze([wait()], [notifier({ condition: 'condition:other' })]).findings).toEqual([]);
  });

  it('requires notifier acquisition before signal in the same observed path', () => {
    expect(analyze([wait()], [notifier({ acquisitionOrder: 6, signalOrder: 5 })]).findings).toEqual(
      [],
    );
    const alternatives = [
      notifier({ pathId: 'notify:early', acquisitionOrder: 2, signalOrder: 3 }),
      notifier({
        pathId: 'notify:late',
        acquiredLock: undefined,
        acquisition: undefined,
        acquisitionOrder: undefined,
      }),
    ];
    expect(analyze([wait()], alternatives).findings).toMatchObject([
      { notifier: { pathId: 'notify:early' } },
    ]);
  });

  it('does not combine acquisition and signal evidence from alternative paths', () => {
    const alternatives = [
      notifier({ pathId: 'notify:acquire', acquisitionOrder: 6, signalOrder: 5 }),
      notifier({
        pathId: 'notify:signal',
        acquiredLock: undefined,
        acquisition: undefined,
        acquisitionOrder: undefined,
        signalOrder: 9,
      }),
    ];
    expect(analyze([wait()], alternatives).findings).toEqual([]);
  });

  it('marks unknown ownership and incomplete notifier coverage inconclusive', () => {
    expect(
      analyze([
        wait({
          retainedLock: undefined,
          retainedAcquisition: undefined,
          retainedAcquisitionOrder: undefined,
        }),
      ]),
    ).toMatchObject({
      inconclusive: true,
      findings: [],
      summary: expect.stringMatching(/inconclusive/),
    });
    expect(analyze([wait()], [notifier()], { notifierCoverageComplete: false })).toMatchObject({
      inconclusive: true,
      findings: [],
      summary: expect.stringMatching(/inconclusive/),
    });
  });

  it('deduplicates equivalent observations and chooses notifier paths deterministically', () => {
    const once = analyze(
      [wait()],
      [notifier({ pathId: 'z-path' }), notifier({ pathId: 'a-path' })],
    );
    const repeated = analyze(
      [wait(), wait()],
      [notifier({ pathId: 'a-path' }), notifier({ pathId: 'z-path' })],
    );
    expect(repeated).toEqual(once);
    expect(once.findings[0]?.notifier.pathId).toBe('a-path');
  });

  it('rejects unsafe paths and oversized observations, and ignores late retained acquisition', () => {
    expect(analyze([wait({ retainedAcquisitionOrder: 3 })]).findings).toEqual([]);
    expect(() => analyze([wait({ retainedAcquisition: loc('../worker.ts', 10) })])).toThrow();
    expect(() =>
      analyze(
        Array.from({ length: 2001 }, (_, index) => wait({ actor: `worker-${index}` })),
        [],
      ),
    ).toThrow();
  });
});
