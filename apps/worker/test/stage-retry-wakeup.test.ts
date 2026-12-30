import { describe, expect, it } from 'vitest';
import { decideStageRetryWakeup, type StageRetryWakeupInput } from '../src/stage-retry-wakeup.js';

const basePin = { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' };
const baseScope = { tenantId: 'tenant-a', providerRevision: 'provider-revision-7' };

function makeInput(overrides: Partial<StageRetryWakeupInput> = {}): StageRetryWakeupInput {
  return {
    recorded: {
      retry: {
        pin: { ...basePin },
        checkpoint: {
          pin: { ...basePin },
          attempts: 1,
          failure: { kind: 'transient', retryDelayMs: 50 },
        },
        maxAttempts: 4,
        deadlineMs: 1000,
        nowMs: 100,
      },
      breaker: {
        ...baseScope,
        threshold: 3,
        failures: [
          {
            attemptId: 'attempt-1',
            ...baseScope,
            sequence: 1,
          },
          {
            attemptId: 'attempt-2',
            ...baseScope,
            sequence: 2,
          },
        ],
      },
    },
    pin: { ...basePin },
    expectedAttempt: 2,
    providerScope: { ...baseScope },
    currentCheckpoint: {
      pin: { ...basePin },
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: 50 },
    },
    currentBreaker: {
      ...baseScope,
      threshold: 3,
      failures: [
        {
          attemptId: 'attempt-1',
          ...baseScope,
          sequence: 1,
        },
        {
          attemptId: 'attempt-2',
          ...baseScope,
          sequence: 2,
        },
      ],
    },
    cancelled: false,
    nowMs: 150,
    ...overrides,
  };
}

describe('stage retry wakeup decision', () => {
  it('returns not_due before the original eligible time and never shifts delay when polling', () => {
    const firstPoll = decideStageRetryWakeup(makeInput({ nowMs: 120 }));
    const secondPoll = decideStageRetryWakeup(makeInput({ nowMs: 149 }));
    expect(firstPoll).toEqual({
      kind: 'not_due',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
    expect(secondPoll).toEqual({
      kind: 'not_due',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
  });

  it('dispatches at the exact eligible time and after due before deadline without shifting eligibleAtMs', () => {
    const atDue = decideStageRetryWakeup(makeInput({ nowMs: 150 }));
    const afterDue = decideStageRetryWakeup(makeInput({ nowMs: 225 }));
    const expected = {
      kind: 'dispatch',
      pin: { ...basePin },
      providerScope: { ...baseScope },
      nextAttempt: 2,
      nextEligibleAtMs: 150,
    };
    expect(atDue).toEqual(expected);
    expect(afterDue).toEqual(expected);
  });

  it('recomputes rate-limited delay from the recorded failure time', () => {
    const input = makeInput({
      nowMs: 299,
      recorded: {
        retry: {
          pin: { ...basePin },
          checkpoint: {
            pin: { ...basePin },
            attempts: 1,
            failure: { kind: 'rate_limited', retryDelayMs: 200 },
          },
          maxAttempts: 4,
          deadlineMs: 1000,
          nowMs: 100,
        },
        breaker: {
          ...baseScope,
          threshold: 3,
          failures: [],
        },
      },
      currentCheckpoint: {
        pin: { ...basePin },
        attempts: 1,
        failure: { kind: 'rate_limited', retryDelayMs: 200 },
      },
    });
    expect(decideStageRetryWakeup(input)).toEqual({
      kind: 'not_due',
      nextEligibleAtMs: 300,
      nextAttempt: 2,
    });
    expect(decideStageRetryWakeup({ ...input, nowMs: 300 })).toEqual({
      kind: 'dispatch',
      pin: { ...basePin },
      providerScope: { ...baseScope },
      nextAttempt: 2,
      nextEligibleAtMs: 300,
    });
  });

  it('exhausts at and past the deadline even if the retry was previously eligible', () => {
    expect(decideStageRetryWakeup(makeInput({ nowMs: 1000 }))).toEqual({
      kind: 'exhausted',
      reason: 'deadline',
    });
    expect(decideStageRetryWakeup(makeInput({ nowMs: 1500 }))).toEqual({
      kind: 'exhausted',
      reason: 'deadline',
    });
  });

  it('does not dispatch when cancelled before, at, or past deadline', () => {
    for (const nowMs of [120, 150, 1000]) {
      expect(decideStageRetryWakeup(makeInput({ cancelled: true, nowMs }))).toEqual({
        kind: 'cancelled',
      });
    }
    const checkpointCancelled = makeInput({
      nowMs: 150,
      currentCheckpoint: {
        pin: { ...basePin },
        attempts: 1,
        failure: { kind: 'cancelled' },
      },
    });
    expect(decideStageRetryWakeup(checkpointCancelled)).toEqual({ kind: 'cancelled' });
  });

  it('returns breaker_open when the breaker opened while waiting', () => {
    const base = makeInput();
    const opened = makeInput({
      nowMs: 120,
      currentBreaker: {
        ...base.currentBreaker,
        failures: [
          ...base.currentBreaker.failures,
          {
            attemptId: 'attempt-3',
            ...baseScope,
            sequence: 3,
          },
        ],
      },
    });
    expect(decideStageRetryWakeup(opened)).toEqual({ kind: 'breaker_open' });
    expect(decideStageRetryWakeup({ ...opened, nowMs: 150 })).toEqual({ kind: 'breaker_open' });
  });

  it('returns breaker_open when the recorded breaker was already open', () => {
    const base = makeInput();
    const alreadyOpen = makeInput({
      recorded: {
        ...base.recorded,
        breaker: {
          ...base.recorded.breaker,
          failures: [
            ...base.recorded.breaker.failures,
            {
              attemptId: 'attempt-3',
              ...baseScope,
              sequence: 3,
            },
          ],
        },
      },
    });
    expect(decideStageRetryWakeup(alreadyOpen)).toEqual({ kind: 'breaker_open' });
  });

  it('returns already_advanced when current checkpoint attempts moved ahead of recorded attempts', () => {
    const advanced = makeInput({
      currentCheckpoint: {
        pin: { ...basePin },
        attempts: 2,
        failure: { kind: 'transient', retryDelayMs: 50 },
      },
    });
    expect(decideStageRetryWakeup(advanced)).toEqual({
      kind: 'already_advanced',
      expectedAttempt: 2,
      currentAttempts: 2,
    });
  });

  it('preserves unknown_side_effect over cancellation, breaker open, deadline, and advanced attempt', () => {
    const base = makeInput();
    const currentUnknown = makeInput({
      cancelled: true,
      nowMs: 1500,
      currentCheckpoint: {
        pin: { ...basePin },
        attempts: 2,
        failure: { kind: 'unknown_side_effect' },
      },
      currentBreaker: {
        ...base.currentBreaker,
        failures: [
          ...base.currentBreaker.failures,
          {
            attemptId: 'attempt-3',
            ...baseScope,
            sequence: 3,
          },
        ],
      },
    });
    expect(decideStageRetryWakeup(currentUnknown)).toEqual({ kind: 'unknown_side_effect' });

    const recordedUnknown = makeInput({
      recorded: {
        ...base.recorded,
        retry: {
          ...base.recorded.retry,
          checkpoint: {
            pin: { ...basePin },
            attempts: 1,
            failure: { kind: 'unknown_side_effect' },
          },
        },
      },
    });
    expect(decideStageRetryWakeup(recordedUnknown)).toEqual({ kind: 'unknown_side_effect' });
  });

  it('preserves permanent failure from current or recorded checkpoint', () => {
    const currentPermanent = makeInput({
      currentCheckpoint: {
        pin: { ...basePin },
        attempts: 1,
        failure: { kind: 'permanent' },
      },
    });
    expect(decideStageRetryWakeup(currentPermanent)).toEqual({ kind: 'permanent' });
  });

  it('rejects mismatched workflow pin, stage, expected attempt, or provider scope', () => {
    const base = makeInput();
    const mismatches: StageRetryWakeupInput[] = [
      makeInput({ pin: { ...basePin, workflowKey: 'other' } }),
      makeInput({ pin: { ...basePin, workflowVersion: 2 } }),
      makeInput({ pin: { ...basePin, stageId: 'publish' } }),
      makeInput({
        currentCheckpoint: {
          ...base.currentCheckpoint,
          pin: { ...basePin, stageId: 'publish' },
        },
      }),
      makeInput({ expectedAttempt: 3 }),
      makeInput({ expectedAttempt: 1 }),
      makeInput({ providerScope: { ...baseScope, tenantId: 'tenant-b' } }),
      makeInput({ providerScope: { ...baseScope, providerRevision: 'provider-revision-8' } }),
      makeInput({
        currentBreaker: {
          ...base.currentBreaker,
          tenantId: 'tenant-b',
          failures: base.currentBreaker.failures.map((f) => ({ ...f, tenantId: 'tenant-b' })),
        },
      }),
      makeInput({
        currentBreaker: {
          ...base.currentBreaker,
          providerRevision: 'provider-revision-8',
          failures: base.currentBreaker.failures.map((f) => ({
            ...f,
            providerRevision: 'provider-revision-8',
          })),
        },
      }),
    ];
    for (const candidate of mismatches) {
      expect(() => decideStageRetryWakeup(candidate)).toThrow();
    }
  });

  it('rejects checkpoint attempt regression and malformed wakeup inputs', () => {
    const base = makeInput();
    const regressedRecorded = makeInput({
      recorded: {
        ...base.recorded,
        retry: {
          ...base.recorded.retry,
          checkpoint: {
            ...base.recorded.retry.checkpoint,
            attempts: 2,
          },
        },
      },
      expectedAttempt: 3,
      currentCheckpoint: {
        ...base.currentCheckpoint,
        attempts: 1,
      },
    });
    expect(() => decideStageRetryWakeup(regressedRecorded)).toThrow();
    expect(() => decideStageRetryWakeup(makeInput({ nowMs: -1 }))).toThrow();
    expect(() => decideStageRetryWakeup(makeInput({ nowMs: NaN }))).toThrow();
    expect(() => decideStageRetryWakeup(makeInput({ expectedAttempt: 0 }))).toThrow();
    expect(() =>
      decideStageRetryWakeup(makeInput({ cancelled: 'yes' as unknown as boolean })),
    ).toThrow();
    expect(() =>
      decideStageRetryWakeup(
        makeInput({
          currentCheckpoint: {
            ...base.currentCheckpoint,
            attempts: 0,
          },
        }),
      ),
    ).toThrow();
  });

  it('does not mutate inputs and returns fresh pin and scope objects', () => {
    const input = makeInput();
    const before = structuredClone(input);
    const result = decideStageRetryWakeup(input);
    expect(input).toEqual(before);
    expect(result.kind).toBe('dispatch');
    if (result.kind === 'dispatch') {
      expect(result.pin).not.toBe(input.pin);
      expect(result.providerScope).not.toBe(input.providerScope);
    }
  });
});
