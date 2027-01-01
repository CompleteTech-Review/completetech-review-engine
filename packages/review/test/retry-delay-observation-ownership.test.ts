import { describe, expect, it } from 'vitest';
import {
  bindRetryAfterDelay,
  planReviewRetryWithDelay,
  type DelayedReviewWriteObservation,
  type PlanReviewRetryWithDelayInput,
  type RetryDelayBinding,
} from '../src/review-retry-delay-binding.js';
import type { ReviewWriteReceipt } from '../src/review-retry-plan.js';

const reviewKey = 'run:run-delay-own-1';
const otherReviewKey = 'run:run-delay-own-2';
const writeKey = `ctr:1:${'a'.repeat(64)}`;
const updateWriteKey = `ctr:1:${'b'.repeat(64)}`;
const otherWriteKey = `ctr:1:${'c'.repeat(64)}`;
const headSha = 'a'.repeat(40);
const nextHeadSha = 'b'.repeat(40);
const bodyDigest = 'sha256:delay-own-body-1';
const observedAtMs = 10_000;
const delaySeconds = 5;
const deadlineMs = observedAtMs + delaySeconds * 1000;

function makeReceipt(overrides: Partial<ReviewWriteReceipt> = {}): ReviewWriteReceipt {
  return {
    reviewKey,
    writeKey,
    state: 'completed',
    reviewId: 73,
    headSha,
    bodyDigest,
    ...overrides,
  };
}

function makeBinding(
  retryAfterSeconds: number | string = delaySeconds,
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
      delayBinding: makeBinding(),
    },
    ...overrides,
  };
}

describe('retry delay observation ownership', () => {
  it('captures pending observation before clock switches it to absent', () => {
    const observation = {
      kind: 'pending',
      reviewKey,
      writeKey,
    } as Record<string, unknown>;
    const control = planReviewRetryWithDelay(
      makeInput({
        clock: () => deadlineMs,
        observation: { kind: 'pending', reviewKey, writeKey },
      }),
    );

    let clockCalls = 0;
    const result = planReviewRetryWithDelay(
      makeInput({
        clock: () => {
          clockCalls += 1;
          observation.kind = 'absent';
          observation.independentlyConfirmed = true;
          observation.delayBinding = makeBinding(0);
          return deadlineMs;
        },
        observation: observation as unknown as DelayedReviewWriteObservation,
      }),
    );

    expect(clockCalls).toBe(1);
    expect(result).toEqual(control);
    expect(result).toEqual({ action: 'reconcile', dispatch: false });
  });

  it('captures unknown observation before clock switches it to absent', () => {
    const observation = {
      kind: 'unknown',
      reviewKey,
      writeKey,
    } as Record<string, unknown>;
    const control = planReviewRetryWithDelay(
      makeInput({
        clock: () => deadlineMs,
        observation: { kind: 'unknown', reviewKey, writeKey },
      }),
    );

    let clockCalls = 0;
    const result = planReviewRetryWithDelay(
      makeInput({
        clock: () => {
          clockCalls += 1;
          observation.kind = 'absent';
          observation.independentlyConfirmed = true;
          observation.delayBinding = makeBinding(0);
          return deadlineMs;
        },
        observation: observation as unknown as DelayedReviewWriteObservation,
      }),
    );

    expect(clockCalls).toBe(1);
    expect(result).toEqual(control);
    expect(result).toEqual({ action: 'defer', dispatch: false, reason: 'uncertain' });
  });

  it.each([
    { label: 'just before expiry', now: deadlineMs - 1 },
    { label: 'at expiry', now: deadlineMs },
  ])('preserves the original delay binding when clock shortens it ($label)', ({ now }) => {
    const control = planReviewRetryWithDelay(
      makeInput({
        clock: () => now,
        observation: {
          kind: 'absent',
          reviewKey,
          writeKey,
          independentlyConfirmed: true,
          delayBinding: makeBinding(delaySeconds),
        },
      }),
    );

    // Mutate the delay binding object in place inside the clock callback.
    const mutableBinding: {
      -readonly [K in keyof RetryDelayBinding]: RetryDelayBinding[K];
    } = makeBinding(delaySeconds);
    const observation = {
      kind: 'absent' as const,
      reviewKey,
      writeKey,
      independentlyConfirmed: true as const,
      delayBinding: mutableBinding,
    };

    let clockCalls = 0;
    const inPlaceResult = planReviewRetryWithDelay(
      makeInput({
        clock: () => {
          clockCalls += 1;
          mutableBinding.retryAfterSeconds = 0;
          mutableBinding.retryAfterMs = observedAtMs;
          return now;
        },
        observation,
      }),
    );

    expect(clockCalls).toBe(1);
    expect(inPlaceResult).toEqual(control);

    // Replace observation.delayBinding with a shorter valid binding inside the clock callback.
    const replaceableObservation = {
      kind: 'absent' as const,
      reviewKey,
      writeKey,
      independentlyConfirmed: true as const,
      delayBinding: makeBinding(delaySeconds),
    };

    let replaceClockCalls = 0;
    const replacedResult = planReviewRetryWithDelay(
      makeInput({
        clock: () => {
          replaceClockCalls += 1;
          replaceableObservation.delayBinding = makeBinding(0);
          return now;
        },
        observation: replaceableObservation,
      }),
    );

    expect(replaceClockCalls).toBe(1);
    expect(replacedResult).toEqual(control);
  });

  it('captures completed receipt before clock replaces or mutates it and returns a detached copy', () => {
    const controlReceipt = makeReceipt();
    const control = planReviewRetryWithDelay(
      makeInput({
        clock: () => deadlineMs,
        observation: { kind: 'completed', reviewKey, writeKey, receipt: controlReceipt },
      }),
    );

    const originalReceipt = makeReceipt();
    const observation = {
      kind: 'completed' as const,
      reviewKey,
      writeKey,
      receipt: originalReceipt,
    };
    const replacementReceipt = makeReceipt({ reviewId: 999, bodyDigest: 'sha256:replaced' });

    let clockCalls = 0;
    const result = planReviewRetryWithDelay(
      makeInput({
        clock: () => {
          clockCalls += 1;
          (originalReceipt as { reviewId: number; bodyDigest: string }).reviewId = 888;
          (originalReceipt as { reviewId: number; bodyDigest: string }).bodyDigest =
            'sha256:mutated';
          observation.receipt = replacementReceipt;
          return deadlineMs;
        },
        observation,
      }),
    );

    expect(clockCalls).toBe(1);
    expect(result).toEqual(control);
    expect(result.action).toBe('return-receipt');
    if (result.action !== 'return-receipt') throw new Error('expected return-receipt');
    expect(result.receipt).not.toBe(originalReceipt);
    expect(result.receipt).not.toBe(replacementReceipt);
    expect(result.receipt).not.toBe(controlReceipt);

    // Mutating the returned receipt must not affect control or replacement receipts.
    (result.receipt as { reviewId: number }).reviewId = 12345;
    expect(controlReceipt.reviewId).toBe(73);
    expect(replacementReceipt.reviewId).toBe(999);
  });

  it('captures accepted observation fields before clock mutates them and returns a detached receipt', () => {
    const control = planReviewRetryWithDelay(
      makeInput({
        clock: () => deadlineMs,
        observation: {
          kind: 'accepted',
          reviewKey,
          writeKey,
          reviewId: 73,
          headSha,
          bodyDigest,
        },
      }),
    );

    const observation = {
      kind: 'accepted' as const,
      reviewKey,
      writeKey,
      reviewId: 73,
      headSha,
      bodyDigest,
    };

    let clockCalls = 0;
    const result = planReviewRetryWithDelay(
      makeInput({
        clock: () => {
          clockCalls += 1;
          observation.reviewId = 999;
          observation.headSha = nextHeadSha;
          observation.bodyDigest = 'sha256:mutated';
          return deadlineMs;
        },
        observation,
      }),
    );

    expect(clockCalls).toBe(1);
    expect(result).toEqual(control);
    if (result.action !== 'return-receipt' || control.action !== 'return-receipt') {
      throw new Error('expected return-receipt');
    }
    expect(result.receipt).not.toBe(control.receipt);
  });

  it.each([
    { label: 'just before expiry', now: deadlineMs - 1 },
    { label: 'at expiry', now: deadlineMs },
  ])('captures update target before clock retargets it ($label)', ({ now }) => {
    const control = planReviewRetryWithDelay(
      makeInput({
        writeKey: updateWriteKey,
        clock: () => now,
        update: { targetReviewId: 73, previousWriteKey: writeKey },
        observation: {
          kind: 'absent',
          reviewKey,
          writeKey: updateWriteKey,
          independentlyConfirmed: true,
          delayBinding: makeBinding(delaySeconds, { writeKey: updateWriteKey }),
        },
      }),
    );

    const mutableUpdate = { targetReviewId: 73, previousWriteKey: writeKey };
    const input: {
      -readonly [K in keyof PlanReviewRetryWithDelayInput]: PlanReviewRetryWithDelayInput[K];
    } = makeInput({
      writeKey: updateWriteKey,
      update: mutableUpdate,
      observation: {
        kind: 'absent',
        reviewKey,
        writeKey: updateWriteKey,
        independentlyConfirmed: true,
        delayBinding: makeBinding(delaySeconds, { writeKey: updateWriteKey }),
      },
    });

    let clockCalls = 0;
    input.clock = () => {
      clockCalls += 1;
      mutableUpdate.targetReviewId = 999;
      mutableUpdate.previousWriteKey = updateWriteKey;
      input.update = { targetReviewId: 555, previousWriteKey: otherWriteKey };
      input.authorized = false;
      input.currentHeadSha = nextHeadSha;
      return now;
    };

    const result = planReviewRetryWithDelay(input);
    expect(clockCalls).toBe(1);
    expect(result).toEqual(control);
  });

  it('preserves key checks, target binding, absolute hold and non-dispatch branches', () => {
    // Key mismatch on absent observation fails closed without calling the clock.
    let clockCalls = 0;
    const countingClock = () => {
      clockCalls += 1;
      return deadlineMs;
    };

    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          clock: countingClock,
          observation: {
            kind: 'absent',
            reviewKey: otherReviewKey,
            writeKey,
            independentlyConfirmed: true,
            delayBinding: makeBinding(),
          },
        }),
      ),
    ).toThrow(/binding/i);
    expect(clockCalls).toBe(0);

    // Unconfirmed absent observation fails closed without calling the clock.
    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          clock: countingClock,
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: false as unknown as true,
            delayBinding: makeBinding(),
          },
        }),
      ),
    ).toThrow(/independently confirmed/i);
    expect(clockCalls).toBe(0);

    // Mismatched update target on completed receipt still throws from planner.
    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          writeKey: updateWriteKey,
          update: { targetReviewId: 73, previousWriteKey: writeKey },
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey: updateWriteKey,
            receipt: makeReceipt({ writeKey: updateWriteKey, reviewId: 74 }),
          },
        }),
      ),
    ).toThrow(/receipt/);

    // Invalid update object shape still throws from planner.
    expect(() =>
      planReviewRetryWithDelay(
        makeInput({
          writeKey: updateWriteKey,
          update: null as unknown as { targetReviewId: number; previousWriteKey: string },
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey: updateWriteKey,
            independentlyConfirmed: true,
            delayBinding: makeBinding(delaySeconds, { writeKey: updateWriteKey }),
          },
        }),
      ),
    ).toThrow(/deliberate review update/);

    // Existing non-dispatch branches stay intact.
    expect(
      planReviewRetryWithDelay(
        makeInput({ observation: { kind: 'pending', reviewKey, writeKey } }),
      ),
    ).toEqual({ action: 'reconcile', dispatch: false });

    expect(
      planReviewRetryWithDelay(
        makeInput({ observation: { kind: 'unknown', reviewKey, writeKey } }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'uncertain' });

    expect(
      planReviewRetryWithDelay(
        makeInput({
          clock: () => deadlineMs - 1,
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: true,
            delayBinding: makeBinding(),
          },
        }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });
  });
});
