import { describe, expect, it } from 'vitest';
import { reviewQueueOutageCatchup } from '../src/queue-outage-catchup.js';

const entry = (name: string, overrides: Record<string, unknown> = {}) => ({
  scope: 'billing',
  name,
  revision: 'queues@head01',
  location: { file: 'queues.yaml', line: 8 },
  initialBacklogMessages: 100,
  arrivalRateMessagesPerSecond: 10,
  outageDurationMilliseconds: 10_000,
  capacityMessages: 500,
  objectiveMilliseconds: 60_000,
  recoveryPhases: [{ serviceRateMessagesPerSecond: 30, durationMilliseconds: 60_000 }],
  ...overrides,
});
const review = (queues: unknown[]) => reviewQueueOutageCatchup({ queues });

describe('offline queue outage catchup', () => {
  it('includes downtime arrivals and handles ramping recovery capacity', () => {
    expect(
      review([
        entry('ramp', {
          recoveryPhases: [
            { serviceRateMessagesPerSecond: 10, durationMilliseconds: 5_000 },
            { serviceRateMessagesPerSecond: 40, durationMilliseconds: 50_000 },
          ],
        }),
      ]).observations[0],
    ).toMatchObject({
      code: 'drained-within-objective',
      backlogAtRecoveryStartMessages: '200',
      firstDrainMilliseconds: '21667',
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports overflow during an initial net increase even when a later rate catches up', () => {
    expect(
      review([
        entry('overflow', {
          capacityMessages: 250,
          recoveryPhases: [
            { serviceRateMessagesPerSecond: 0, durationMilliseconds: 10_000 },
            { serviceRateMessagesPerSecond: 100, durationMilliseconds: 50_000 },
          ],
        }),
      ]).observations[0],
    ).toMatchObject({
      code: 'capacity-overflow',
      overflowMessages: '50',
      firstOverflowMilliseconds: '15001',
      firstDrainMilliseconds: '23334',
    });
  });

  it('counts equality at the objective and rounds drain time upward to a millisecond', () => {
    expect(
      review([
        entry('equal', {
          initialBacklogMessages: 0,
          arrivalRateMessagesPerSecond: 0,
          outageDurationMilliseconds: 0,
          objectiveMilliseconds: 10_000,
          recoveryPhases: [{ serviceRateMessagesPerSecond: 1, durationMilliseconds: 10_000 }],
        }),
      ]).observations[0],
    ).toMatchObject({ code: 'drained-within-objective', firstDrainMilliseconds: '0' });
    expect(
      review([
        entry('objective-tie', {
          initialBacklogMessages: 10,
          arrivalRateMessagesPerSecond: 0,
          outageDurationMilliseconds: 0,
          objectiveMilliseconds: 10_000,
          recoveryPhases: [{ serviceRateMessagesPerSecond: 1, durationMilliseconds: 10_000 }],
        }),
      ]).observations[0],
    ).toMatchObject({ code: 'drained-within-objective', firstDrainMilliseconds: '10000' });
    expect(
      review([
        entry('fractional', {
          initialBacklogMessages: 1,
          arrivalRateMessagesPerSecond: 0,
          outageDurationMilliseconds: 0,
          objectiveMilliseconds: 1_000,
          recoveryPhases: [{ serviceRateMessagesPerSecond: 3, durationMilliseconds: 1_000 }],
        }),
      ]).observations[0]!.firstDrainMilliseconds,
    ).toBe('334');
  });

  it('handles idle phases, zero arrivals, huge products and incomplete schedules', () => {
    expect(
      review([
        entry('idle', {
          initialBacklogMessages: 0,
          arrivalRateMessagesPerSecond: 0,
          outageDurationMilliseconds: 0,
          objectiveMilliseconds: 5_000,
          recoveryPhases: [{ serviceRateMessagesPerSecond: 0, durationMilliseconds: 5_000 }],
        }),
      ]).observations[0],
    ).toMatchObject({ code: 'drained-within-objective', firstDrainMilliseconds: '0' });
    expect(
      review([
        entry('huge', {
          initialBacklogMessages: Number.MAX_SAFE_INTEGER,
          arrivalRateMessagesPerSecond: 0,
          outageDurationMilliseconds: 0,
          capacityMessages: Number.MAX_SAFE_INTEGER,
          objectiveMilliseconds: Number.MAX_SAFE_INTEGER,
          recoveryPhases: [
            {
              serviceRateMessagesPerSecond: Number.MAX_SAFE_INTEGER,
              durationMilliseconds: Number.MAX_SAFE_INTEGER,
            },
          ],
        }),
      ]).observations[0]!.firstDrainMilliseconds,
    ).toBe('1000');
    expect(
      review([
        entry('short', {
          objectiveMilliseconds: 60_000,
          recoveryPhases: [{ serviceRateMessagesPerSecond: 20, durationMilliseconds: 1_000 }],
        }),
      ]).observations[0],
    ).toMatchObject({ code: 'incomplete-schedule' });
  });

  it('keeps scope and revision separate and sorts reordered inventories consistently', () => {
    const a = entry('same', { scope: 'a' });
    const b = entry('same', { scope: 'b', revision: 'queues@head02' });
    expect(review([a, b])).toEqual(review([b, a]));
    expect(review([a, b]).observations).toHaveLength(2);
    expect(() => review([a, { ...a, revision: 'queues@head02' }])).not.toThrow();
    expect(() => review([a, a])).toThrow(/Duplicate/);
  });

  it('rejects malformed and oversized data', () => {
    for (const bad of [
      entry('negative', { initialBacklogMessages: -1 }),
      entry('unsafe', { arrivalRateMessagesPerSecond: Number.MAX_SAFE_INTEGER + 1 }),
      entry('bad-phase', {
        recoveryPhases: [{ serviceRateMessagesPerSecond: -1, durationMilliseconds: 2 }],
      }),
      { ...entry('unknown'), unexpected: true },
      { ...entry('bad-location'), location: { file: '' } },
      { ...entry('missing'), scope: undefined },
    ])
      expect(() => review([bad])).toThrow();
    expect(() => reviewQueueOutageCatchup({ queues: [], extra: true })).toThrow(/unexpected/);
    expect(() => review(Array.from({ length: 1_001 }, (_, i) => entry(`q${i}`)))).toThrow(
      /at most/,
    );
  });
});
