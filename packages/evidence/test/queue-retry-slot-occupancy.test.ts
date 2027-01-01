import { describe, expect, it } from 'vitest';
import { assessQueueRetrySlotOccupancy } from '../src/queue-retry-slot-occupancy.js';

const count = (value: number) => ({ kind: 'known' as const, value });
const unknown = { kind: 'unknown' as const };
const snapshot = (overrides: Record<string, unknown> = {}) => ({
  identity: 'queue-a',
  revision: 'rev-1',
  activeWorkerSlots: count(2),
  delayedRetryCohorts: [],
  ...overrides,
});

describe('assessQueueRetrySlotOccupancy', () => {
  it('reports newly exceeded demand and the sorted slot holding retry cohorts', () => {
    const result = assessQueueRetrySlotOccupancy({
      capacity: 10,
      before: [snapshot({ activeWorkerSlots: count(5) })],
      after: [
        snapshot({
          activeWorkerSlots: count(5),
          delayedRetryCohorts: [
            { id: 'later', count: count(3), holdsInFlightSlot: true },
            { id: 'released', count: count(99), holdsInFlightSlot: false },
            { id: 'earlier', count: count(4), holdsInFlightSlot: true },
          ],
        }),
      ],
    });
    expect(result.assessments).toEqual([
      expect.objectContaining({
        identity: 'queue-a',
        status: 'newly-exceeded',
        capacity: 10,
        demand: '12',
        contributingCohorts: ['earlier', 'later'],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('does not count retries that release their slot during delay', () => {
    const result = assessQueueRetrySlotOccupancy({
      capacity: 3,
      before: [snapshot()],
      after: [
        snapshot({
          activeWorkerSlots: count(3),
          delayedRetryCohorts: [{ id: 'delayed', count: count(100), holdsInFlightSlot: false }],
        }),
      ],
    });
    expect(result.assessments[0]).toMatchObject({ status: 'fits', demand: '3' });
  });

  it('accepts equality and combines several individually fitting cohorts', () => {
    const result = assessQueueRetrySlotOccupancy({
      capacity: 10,
      before: [snapshot({ activeWorkerSlots: count(9) })],
      after: [
        snapshot({
          activeWorkerSlots: count(4),
          delayedRetryCohorts: [
            { id: 'a', count: count(2), holdsInFlightSlot: true },
            { id: 'b', count: count(2), holdsInFlightSlot: true },
            { id: 'c', count: count(2), holdsInFlightSlot: true },
          ],
        }),
      ],
    });
    expect(result.assessments[0]).toMatchObject({ status: 'fits', demand: '10' });
  });

  it('reports unknown occupancy instead of inferring a count', () => {
    const result = assessQueueRetrySlotOccupancy({
      capacity: 10,
      before: [snapshot()],
      after: [
        snapshot({
          delayedRetryCohorts: [{ id: 'unknown', count: unknown, holdsInFlightSlot: true }],
        }),
      ],
    });
    expect(result.assessments[0]).toMatchObject({ status: 'unknown' });
    expect(result.assessments[0]).not.toHaveProperty('demand');
  });

  it('preserves exact sum overflow and reports known excess', () => {
    const result = assessQueueRetrySlotOccupancy({
      capacity: Number.MAX_SAFE_INTEGER,
      before: [snapshot({ activeWorkerSlots: count(1) })],
      after: [
        snapshot({
          activeWorkerSlots: count(Number.MAX_SAFE_INTEGER),
          delayedRetryCohorts: [
            { id: 'overflowing', count: count(Number.MAX_SAFE_INTEGER), holdsInFlightSlot: true },
          ],
        }),
      ],
    });
    expect(result.assessments[0]).toMatchObject({
      status: 'newly-exceeded',
      demand: '18014398509481982',
      contributingCohorts: ['overflowing'],
    });
  });

  it('rejects duplicate snapshot and cohort identities', () => {
    expect(() =>
      assessQueueRetrySlotOccupancy({ capacity: 1, before: [], after: [snapshot(), snapshot()] }),
    ).toThrow(/duplicate identity/);
    expect(() =>
      assessQueueRetrySlotOccupancy({
        capacity: 1,
        before: [],
        after: [
          snapshot({
            delayedRetryCohorts: [
              { id: 'same', count: count(1), holdsInFlightSlot: true },
              { id: 'same', count: count(1), holdsInFlightSlot: true },
            ],
          }),
        ],
      }),
    ).toThrow(/duplicate cohort identity/);
  });

  it('sorts assessments deterministically by identity', () => {
    const result = assessQueueRetrySlotOccupancy({
      capacity: 1,
      before: [snapshot({ identity: 'b' }), snapshot({ identity: 'a' })],
      after: [snapshot({ identity: 'b' }), snapshot({ identity: 'a' })],
    });
    expect(result.assessments.map((assessment) => assessment.identity)).toEqual(['a', 'b']);
  });
});
