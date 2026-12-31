import { describe, expect, it } from 'vitest';
import {
  bindRetryAfterDelay,
  planReviewRetryWithDelay,
  type DelayedReviewWriteObservation,
  type PlanReviewRetryWithDelayInput,
  type RetryDelayBinding,
} from '../src/review-retry-delay-binding.js';
import type { ReviewWriteReceipt } from '../src/review-retry-plan.js';

const reviewKey = 'run:run-1';
const writeKey = `ctr:1:${'a'.repeat(64)}`;
const otherWriteKey = `ctr:1:${'b'.repeat(64)}`;
const headSha = 'a'.repeat(40);
const nextHeadSha = 'b'.repeat(40);
const bodyDigest = 'sha256:body-1';
const observedAtMs = 10_000;
const receipt: ReviewWriteReceipt = {
  reviewKey,
  writeKey,
  state: 'completed',
  reviewId: 73,
  headSha,
  bodyDigest,
};

function makeClock(times: number[]): () => number {
  let index = 0;
  return () => {
    const value = times[Math.min(index, times.length - 1)]!;
    index += 1;
    return value;
  };
}

function makeBinding(
  retryAfterSeconds: number | string = 5,
  overrides: Partial<{ reviewKey: string; writeKey: string; observedAtMs: number }> = {},
): RetryDelayBinding {
  return bindRetryAfterDelay({
    reviewKey: overrides.reviewKey ?? reviewKey,
    writeKey: overrides.writeKey ?? writeKey,
    observedAtMs: overrides.observedAtMs ?? observedAtMs,
    retryAfterSeconds,
  });
}

function makeInput(
  overrides: Partial<PlanReviewRetryWithDelayInput> = {},
): PlanReviewRetryWithDelayInput {
  return {
    reviewKey,
    writeKey,
    headSha,
    currentHeadSha: headSha,
    authorized: true,
    clock: () => observedAtMs,
    observation: {
      kind: 'absent',
      reviewKey,
      writeKey,
      independentlyConfirmed: true,
      delayBinding: makeBinding(5),
    },
    ...overrides,
  };
}

describe('review retry delay binding', () => {
  it('binds a delay in seconds to the original observation time and write identity', () => {
    const binding = makeBinding(12);
    expect(binding).toEqual({
      reviewKey,
      writeKey,
      observedAtMs,
      retryAfterSeconds: 12,
      retryAfterMs: observedAtMs + 12_000,
    });

    const fromString = makeBinding('12');
    expect(fromString).toEqual(binding);
  });

  it('handles zero delay and retries immediately at the observation time', () => {
    const binding = makeBinding(0);
    expect(binding.retryAfterMs).toBe(observedAtMs);
    expect(
      planReviewRetryWithDelay(
        makeInput({
          clock: () => observedAtMs,
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: true,
            delayBinding: binding,
          },
        }),
      ),
    ).toEqual({
      action: 'retry',
      dispatch: true,
      reviewKey,
      writeKey,
    });

    const stringZero = makeBinding('0');
    expect(stringZero.retryAfterMs).toBe(observedAtMs);

    const negativeZero = makeBinding(-0);
    expect(Object.is(negativeZero.retryAfterSeconds, 0)).toBe(true);
    expect(negativeZero.retryAfterMs).toBe(observedAtMs);
  });

  it('defers just before expiry and allows dispatch at expiry using an injected clock', () => {
    const binding = makeBinding(5);
    const deadline = observedAtMs + 5_000;
    const observation: DelayedReviewWriteObservation = {
      kind: 'absent',
      reviewKey,
      writeKey,
      independentlyConfirmed: true,
      delayBinding: binding,
    };

    expect(planReviewRetryWithDelay(makeInput({ clock: () => deadline - 1, observation }))).toEqual(
      {
        action: 'defer',
        dispatch: false,
        reason: 'retry-after',
      },
    );

    expect(planReviewRetryWithDelay(makeInput({ clock: () => deadline, observation }))).toEqual({
      action: 'retry',
      dispatch: true,
      reviewKey,
      writeKey,
    });
  });

  it('uses the same original deadline across repeated polls as the clock advances', () => {
    const binding = makeBinding(10);
    const deadline = observedAtMs + 10_000;
    const observation: DelayedReviewWriteObservation = {
      kind: 'absent',
      reviewKey,
      writeKey,
      independentlyConfirmed: true,
      delayBinding: binding,
    };
    const clock = makeClock([observedAtMs, observedAtMs + 4_000, deadline - 1, deadline]);

    expect(planReviewRetryWithDelay(makeInput({ clock, observation }))).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    expect(planReviewRetryWithDelay(makeInput({ clock, observation }))).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    expect(planReviewRetryWithDelay(makeInput({ clock, observation }))).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    expect(planReviewRetryWithDelay(makeInput({ clock, observation }))).toEqual({
      action: 'retry',
      dispatch: true,
      reviewKey,
      writeKey,
    });
    expect(binding.observedAtMs).toBe(observedAtMs);
    expect(binding.retryAfterMs).toBe(deadline);
  });

  it('preserves a later valid hold on the same write without shortening it', () => {
    const initial = bindRetryAfterDelay({
      reviewKey,
      writeKey,
      observedAtMs: 10_000,
      retryAfterSeconds: 30,
    });
    // Later observation with a shorter deadline (12s + 5s = 17s < 40s) must not shorten initial.
    const shorter = bindRetryAfterDelay({
      reviewKey,
      writeKey,
      observedAtMs: 12_000,
      retryAfterSeconds: 5,
      existingHold: initial,
    });
    expect(shorter).toEqual(initial);
    expect(shorter).not.toBe(initial);

    // Equal deadline keeps the original observation time.
    const equal = bindRetryAfterDelay({
      reviewKey,
      writeKey,
      observedAtMs: 20_000,
      retryAfterSeconds: 20,
      existingHold: initial,
    });
    expect(equal).toEqual(initial);

    // Later deadline (20s + 30s = 50s > 40s) extends the hold.
    const extended = bindRetryAfterDelay({
      reviewKey,
      writeKey,
      observedAtMs: 20_000,
      retryAfterSeconds: 30,
      existingHold: initial,
    });
    expect(extended).toEqual({
      reviewKey,
      writeKey,
      observedAtMs: 20_000,
      retryAfterSeconds: 30,
      retryAfterMs: 50_000,
    });
  });

  it('rejects unsafe arithmetic when converting delay seconds or adding to observedAtMs', () => {
    const maxSafeDelaySeconds = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
    expect(
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: 0,
        retryAfterSeconds: maxSafeDelaySeconds,
      }).retryAfterMs,
    ).toBe(maxSafeDelaySeconds * 1000);

    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: 0,
        retryAfterSeconds: maxSafeDelaySeconds + 1,
      }),
    ).toThrow(/unsafe/i);

    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: Number.MAX_SAFE_INTEGER,
        retryAfterSeconds: 1,
      }),
    ).toThrow(/unsafe/i);

    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: Number.MAX_SAFE_INTEGER - 999,
        retryAfterSeconds: 1,
      }),
    ).toThrow(/unsafe/i);

    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: Number.MAX_SAFE_INTEGER + 1,
        retryAfterSeconds: 0,
      }),
    ).toThrow(/observation time/i);

    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: -1,
        retryAfterSeconds: 0,
      }),
    ).toThrow(/observation time/i);

    // Tampered binding with mismatched retryAfterMs is rejected.
    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: true,
            delayBinding: {
              reviewKey,
              writeKey,
              observedAtMs,
              retryAfterSeconds: 5,
              retryAfterMs: observedAtMs + 1,
            },
          },
        }),
      ),
    ).toThrow(/delay binding/i);
  });

  it.each([
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    '',
    ' ',
    ' 5 ',
    '5s',
    '5.0',
    '+5',
    '-5',
    '1e2',
    '0x10',
    'Wed, 21 Oct 2015 07:28:00 GMT',
    null,
    undefined,
    true,
    {},
    [],
  ])('rejects malformed Retry-After delay (%j)', (badDelay) => {
    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs,
        retryAfterSeconds: badDelay as number | string,
      }),
    ).toThrow(/delay/i);
  });

  it('rejects bindings and existing holds for a different write key or review key', () => {
    const otherBinding = makeBinding(5, { writeKey: otherWriteKey });
    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: observedAtMs + 1_000,
        retryAfterSeconds: 10,
        existingHold: otherBinding,
      }),
    ).toThrow(/binding/i);

    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs: observedAtMs + 1_000,
        retryAfterSeconds: 10,
        existingHold: makeBinding(5, { reviewKey: 'run:run-2' }),
      }),
    ).toThrow(/binding/i);

    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: true,
            delayBinding: otherBinding,
          },
        }),
      ),
    ).toThrow(/binding/i);

    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: true,
            delayBinding: makeBinding(5, { reviewKey: 'run:run-2' }),
          },
        }),
      ),
    ).toThrow(/binding/i);
  });

  it('refuses absent observations that are not independently confirmed', () => {
    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: false as unknown as true,
            delayBinding: makeBinding(5),
          },
        }),
      ),
    ).toThrow(/independently confirmed/i);

    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            delayBinding: makeBinding(5),
          } as unknown as DelayedReviewWriteObservation,
        }),
      ),
    ).toThrow(/independently confirmed/i);
  });

  it('fails closed on a head change or revoked authority while waiting', () => {
    const binding = makeBinding(5);
    const deadline = observedAtMs + 5_000;
    const observation: DelayedReviewWriteObservation = {
      kind: 'absent',
      reviewKey,
      writeKey,
      independentlyConfirmed: true,
      delayBinding: binding,
    };

    // Still before expiry, head changed while waiting.
    expect(() =>
      planReviewRetryWithDelay(
        makeInput({ currentHeadSha: nextHeadSha, clock: () => deadline - 1, observation }),
      ),
    ).toThrow(/Stale head/);

    // At expiry, authority revoked while waiting.
    expect(() =>
      planReviewRetryWithDelay(
        makeInput({ authorized: false, clock: () => deadline, observation }),
      ),
    ).toThrow(/denied/);
  });

  it('retains planner treatment of completed, accepted, pending and uncertain writes', () => {
    expect(
      planReviewRetryWithDelay(
        makeInput({ observation: { kind: 'completed', reviewKey, writeKey, receipt } }),
      ),
    ).toEqual({
      action: 'return-receipt',
      receipt,
      dispatch: false,
    });

    expect(
      planReviewRetryWithDelay(
        makeInput({
          observation: {
            kind: 'accepted',
            reviewKey,
            writeKey,
            reviewId: receipt.reviewId,
            headSha: receipt.headSha,
            bodyDigest: receipt.bodyDigest,
          },
        }),
      ),
    ).toEqual({
      action: 'return-receipt',
      receipt,
      dispatch: false,
    });

    expect(
      planReviewRetryWithDelay(
        makeInput({ observation: { kind: 'pending', reviewKey, writeKey } }),
      ),
    ).toEqual({
      action: 'reconcile',
      dispatch: false,
    });

    expect(
      planReviewRetryWithDelay(
        makeInput({ observation: { kind: 'unknown', reviewKey, writeKey } }),
      ),
    ).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'uncertain',
    });
  });

  it('captures a changing observation kind before choosing the planner path', () => {
    let reads = 0;
    const observation = {
      get kind() {
        reads += 1;
        return reads === 1 ? 'pending' : 'absent';
      },
      reviewKey,
      writeKey,
      retryAfter: 0,
    } as unknown as DelayedReviewWriteObservation;

    expect(planReviewRetryWithDelay(makeInput({ observation }))).toEqual({
      action: 'reconcile',
      dispatch: false,
    });
    expect(reads).toBe(1);
  });

  it('rejects an invalid kind even if it changes to absent on a later read', () => {
    let reads = 0;
    const observation = {
      get kind() {
        reads += 1;
        return reads === 1 ? 'invalid' : 'absent';
      },
      reviewKey,
      writeKey,
      retryAfter: 0,
    } as unknown as DelayedReviewWriteObservation;

    expect(() => planReviewRetryWithDelay(makeInput({ observation }))).toThrow(
      /Invalid review reconciliation observation/,
    );
    expect(reads).toBe(1);
  });

  it('supports deliberate updates when an independently confirmed absent delay expires', () => {
    const updateBinding = makeBinding(5, { writeKey: otherWriteKey });
    const observation: DelayedReviewWriteObservation = {
      kind: 'absent',
      reviewKey,
      writeKey: otherWriteKey,
      independentlyConfirmed: true,
      delayBinding: updateBinding,
    };
    const update = { targetReviewId: 73, previousWriteKey: writeKey };

    expect(
      planReviewRetryWithDelay(
        makeInput({
          writeKey: otherWriteKey,
          clock: () => observedAtMs + 4_999,
          observation,
          update,
        }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });

    expect(
      planReviewRetryWithDelay(
        makeInput({
          writeKey: otherWriteKey,
          clock: () => observedAtMs + 5_000,
          observation,
          update,
        }),
      ),
    ).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: otherWriteKey,
      targetReviewId: 73,
    });
  });

  it('rejects non-callable or unsafe injected clocks', () => {
    expect(() =>
      planReviewRetryWithDelay(makeInput({ clock: undefined as unknown as () => number })),
    ).toThrow(/clock/i);

    expect(() => planReviewRetryWithDelay(makeInput({ clock: () => Number.NaN }))).toThrow(
      /clock/i,
    );

    expect(() =>
      planReviewRetryWithDelay(makeInput({ clock: () => Number.MAX_SAFE_INTEGER + 1 })),
    ).toThrow(/clock/i);
  });
});
