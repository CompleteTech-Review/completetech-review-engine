import { describe, expect, it } from 'vitest';
import { decideStageRetry, type StageRetryInput } from '../src/stage-retry-policy.js';

const input: StageRetryInput = {
  pin: { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' },
  checkpoint: {
    pin: { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' },
    attempts: 1,
    failure: { kind: 'transient', retryDelayMs: 50 },
  },
  maxAttempts: 3,
  deadlineMs: 1000,
  nowMs: 100,
};

describe('stage retry decision', () => {
  it('schedules a transient or rate-limited failure at its supplied delay', () => {
    expect(decideStageRetry(input)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
    expect(
      decideStageRetry({
        ...input,
        checkpoint: { ...input.checkpoint, failure: { kind: 'rate_limited', retryDelayMs: 200 } },
      }),
    ).toEqual({ kind: 'retry', nextEligibleAtMs: 300, nextAttempt: 2 });
  });

  it('replays the same checkpoint exactly and leaves it unchanged', () => {
    const before = structuredClone(input);
    expect(decideStageRetry(input)).toEqual(decideStageRetry(structuredClone(input)));
    expect(input).toEqual(before);
  });

  it('exhausts attempts and refuses a delay at or beyond the deadline', () => {
    expect(
      decideStageRetry({ ...input, checkpoint: { ...input.checkpoint, attempts: 3 } }),
    ).toEqual({ kind: 'exhausted', reason: 'attempts' });
    for (const retryDelayMs of [900, 901]) {
      expect(
        decideStageRetry({
          ...input,
          checkpoint: { ...input.checkpoint, failure: { kind: 'rate_limited', retryDelayMs } },
        }),
      ).toEqual({ kind: 'exhausted', reason: 'deadline' });
    }
    expect(decideStageRetry({ ...input, nowMs: 1000 })).toEqual({
      kind: 'exhausted',
      reason: 'deadline',
    });
  });

  it('preserves permanent, cancelled, and unknown side-effect outcomes', () => {
    for (const kind of ['permanent', 'cancelled', 'unknown_side_effect'] as const) {
      expect(
        decideStageRetry({
          ...input,
          checkpoint: { ...input.checkpoint, failure: { kind } },
          nowMs: 1000,
        }),
      ).toEqual({ kind });
    }
  });

  it('rejects invalid pins, counts, timestamps and delays', () => {
    const bad: StageRetryInput[] = [
      { ...input, pin: { ...input.pin, workflowVersion: 2 } },
      { ...input, maxAttempts: 0 },
      { ...input, checkpoint: { ...input.checkpoint, attempts: 0 } },
      { ...input, checkpoint: { ...input.checkpoint, attempts: 4 } },
      { ...input, nowMs: NaN },
      { ...input, deadlineMs: Infinity },
      ...[-1, 0.5, Infinity, NaN].map((retryDelayMs) => ({
        ...input,
        checkpoint: { ...input.checkpoint, failure: { kind: 'transient' as const, retryDelayMs } },
      })),
    ];
    for (const value of bad) expect(() => decideStageRetry(value)).toThrow();
  });
});
