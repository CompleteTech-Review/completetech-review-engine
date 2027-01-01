import {
  deriveIdempotencyKey,
  IDEMPOTENCY_KEY_VERSION,
  IdempotencyKeySchema,
  parseIdempotencyKey,
  PersistedIdempotencyKeySchema,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  bindRetryAfterDelay,
  planReviewRetryWithDelay,
  type DelayedReviewWriteObservation,
  type PlanReviewRetryWithDelayInput,
} from '../src/review-retry-delay-binding.js';
import {
  planReviewRetry,
  type ReviewRetryPlanInput,
  type ReviewWriteObservation,
  type ReviewWriteReceipt,
} from '../src/review-retry-plan.js';

const reviewKey = 'run:run-persisted-versions';
const headSha = 'a'.repeat(40);
const bodyDigest = 'sha256:body-persisted-versions';
const reviewId = 73;
const observedAtMs = 20_000;
const retryAfterSeconds = 5;
const deadlineMs = observedAtMs + retryAfterSeconds * 1000;

const currentKey = deriveIdempotencyKey({
  tenantId: 'tenant-1',
  runId: 'run-persisted-versions',
  deliveryId: 'review-write-1',
  sourceSha: headSha,
});
const { version: currentVersion, digest } = parseIdempotencyKey(currentKey);
// Synthetic stored references sharing the exact same digest across valid persisted version prefixes.
const alternateVersionKey = `ctr:2:${digest}`;
const maxVersionKey = `ctr:999999999:${digest}`;

const recordedKeyCases = [
  { label: 'current derived version (v1)', writeKey: currentKey, version: IDEMPOTENCY_KEY_VERSION },
  {
    label: 'synthetic stored version (v2, same digest)',
    writeKey: alternateVersionKey,
    version: 2,
  },
  {
    label: 'maximum persisted version (v999999999, same digest)',
    writeKey: maxVersionKey,
    version: 999_999_999,
  },
] as const;

function makeReceipt(writeKey: string, targetReviewId = reviewId): ReviewWriteReceipt {
  return {
    reviewKey,
    writeKey,
    state: 'completed',
    reviewId: targetReviewId,
    headSha,
    bodyDigest,
  };
}

function makePlanInput(
  writeKey: string,
  observation: ReviewWriteObservation,
  overrides: Partial<ReviewRetryPlanInput> = {},
): ReviewRetryPlanInput {
  return {
    reviewKey,
    writeKey,
    headSha,
    currentHeadSha: headSha,
    authorized: true,
    now: deadlineMs,
    observation,
    ...overrides,
  };
}

function makeDelayInput(
  writeKey: string,
  observation: DelayedReviewWriteObservation,
  overrides: Partial<PlanReviewRetryWithDelayInput> = {},
): PlanReviewRetryWithDelayInput {
  return {
    reviewKey,
    writeKey,
    headSha,
    currentHeadSha: headSha,
    authorized: true,
    clock: () => deadlineMs,
    observation,
    ...overrides,
  };
}

function makeAbsentDelayObservation(writeKey: string): DelayedReviewWriteObservation {
  return {
    kind: 'absent',
    reviewKey,
    writeKey,
    independentlyConfirmed: true,
    delayBinding: bindRetryAfterDelay({
      reviewKey,
      writeKey,
      observedAtMs,
      retryAfterSeconds,
    }),
  };
}

describe('retry planner persisted idempotency key versions', () => {
  it('distinguishes current-version derivation from persisted-version validation on the same digest', () => {
    expect(currentVersion).toBe(IDEMPOTENCY_KEY_VERSION);
    expect(IdempotencyKeySchema.safeParse(currentKey).success).toBe(true);
    expect(IdempotencyKeySchema.safeParse(alternateVersionKey).success).toBe(false);
    expect(IdempotencyKeySchema.safeParse(maxVersionKey).success).toBe(false);

    for (const { writeKey, version } of recordedKeyCases) {
      expect(PersistedIdempotencyKeySchema.safeParse(writeKey).success).toBe(true);
      expect(parseIdempotencyKey(writeKey)).toEqual({ version, digest });
    }
  });

  describe.each(recordedKeyCases)('lifecycle for $label', ({ writeKey }) => {
    it('drives planReviewRetry through pending, absence, deadline, acceptance and completed replay', () => {
      const pending = planReviewRetry(
        makePlanInput(writeKey, { kind: 'pending', reviewKey, writeKey }),
      );
      expect(pending).toEqual({ action: 'reconcile', dispatch: false });

      const absent: ReviewWriteObservation = {
        kind: 'absent',
        reviewKey,
        writeKey,
        retryAfter: deadlineMs,
      };
      expect(planReviewRetry(makePlanInput(writeKey, absent, { now: deadlineMs - 1 }))).toEqual({
        action: 'defer',
        dispatch: false,
        reason: 'retry-after',
      });

      const dispatch = planReviewRetry(makePlanInput(writeKey, absent, { now: deadlineMs }));
      expect(dispatch).toEqual({
        action: 'retry',
        dispatch: true,
        reviewKey,
        writeKey,
      });
      if (dispatch.action !== 'retry') throw new Error('expected retry dispatch');
      expect(dispatch.writeKey).toBe(writeKey);

      const accepted = planReviewRetry(
        makePlanInput(writeKey, {
          kind: 'accepted',
          reviewKey,
          writeKey,
          reviewId,
          headSha,
          bodyDigest,
        }),
      );
      const expectedReceipt = makeReceipt(writeKey);
      expect(accepted).toEqual({
        action: 'return-receipt',
        dispatch: false,
        receipt: expectedReceipt,
      });
      if (accepted.action !== 'return-receipt') throw new Error('expected accepted receipt');
      expect(accepted.receipt.writeKey).toBe(writeKey);

      const replay = planReviewRetry(
        makePlanInput(writeKey, {
          kind: 'completed',
          reviewKey,
          writeKey,
          receipt: accepted.receipt,
        }),
      );
      expect(replay).toEqual({
        action: 'return-receipt',
        dispatch: false,
        receipt: expectedReceipt,
      });
      if (replay.action !== 'return-receipt') throw new Error('expected replay receipt');
      expect(replay.receipt.writeKey).toBe(writeKey);
    });

    it('drives planReviewRetryWithDelay through pending, confirmed absence, deadline, acceptance and completed replay', () => {
      const pending = planReviewRetryWithDelay(
        makeDelayInput(writeKey, { kind: 'pending', reviewKey, writeKey }),
      );
      expect(pending).toEqual({ action: 'reconcile', dispatch: false });

      const binding = bindRetryAfterDelay({
        reviewKey,
        writeKey,
        observedAtMs,
        retryAfterSeconds,
      });
      expect(binding.writeKey).toBe(writeKey);
      expect(binding.retryAfterMs).toBe(deadlineMs);

      const absent: DelayedReviewWriteObservation = {
        kind: 'absent',
        reviewKey,
        writeKey,
        independentlyConfirmed: true,
        delayBinding: binding,
      };
      expect(
        planReviewRetryWithDelay(makeDelayInput(writeKey, absent, { clock: () => deadlineMs - 1 })),
      ).toEqual({
        action: 'defer',
        dispatch: false,
        reason: 'retry-after',
      });

      const dispatch = planReviewRetryWithDelay(
        makeDelayInput(writeKey, absent, { clock: () => deadlineMs }),
      );
      expect(dispatch).toEqual({
        action: 'retry',
        dispatch: true,
        reviewKey,
        writeKey,
      });
      if (dispatch.action !== 'retry') throw new Error('expected retry dispatch');
      expect(dispatch.writeKey).toBe(writeKey);

      const accepted = planReviewRetryWithDelay(
        makeDelayInput(writeKey, {
          kind: 'accepted',
          reviewKey,
          writeKey,
          reviewId,
          headSha,
          bodyDigest,
        }),
      );
      const expectedReceipt = makeReceipt(writeKey);
      expect(accepted).toEqual({
        action: 'return-receipt',
        dispatch: false,
        receipt: expectedReceipt,
      });
      if (accepted.action !== 'return-receipt') throw new Error('expected accepted receipt');
      expect(accepted.receipt.writeKey).toBe(writeKey);

      const replay = planReviewRetryWithDelay(
        makeDelayInput(writeKey, {
          kind: 'completed',
          reviewKey,
          writeKey,
          receipt: accepted.receipt,
        }),
      );
      expect(replay).toEqual({
        action: 'return-receipt',
        dispatch: false,
        receipt: expectedReceipt,
      });
      if (replay.action !== 'return-receipt') throw new Error('expected replay receipt');
      expect(replay.receipt.writeKey).toBe(writeKey);
    });
  });

  describe.each([
    {
      label: 'v1 input with v2 same-digest artifact',
      expectedKey: currentKey,
      otherKey: alternateVersionKey,
    },
    {
      label: 'v2 input with v1 same-digest artifact',
      expectedKey: alternateVersionKey,
      otherKey: currentKey,
    },
    {
      label: 'v2 input with v999999999 same-digest artifact',
      expectedKey: alternateVersionKey,
      otherKey: maxVersionKey,
    },
  ])('cross-version refusal ($label)', ({ expectedKey, otherKey }) => {
    it('refuses a delay binding from the other version', () => {
      const otherBinding = bindRetryAfterDelay({
        reviewKey,
        writeKey: otherKey,
        observedAtMs,
        retryAfterSeconds,
      });

      expect(() =>
        bindRetryAfterDelay({
          reviewKey,
          writeKey: expectedKey,
          observedAtMs: observedAtMs + 1000,
          retryAfterSeconds: 10,
          existingHold: otherBinding,
        }),
      ).toThrow(/binding/);

      expect(() =>
        planReviewRetryWithDelay(
          makeDelayInput(expectedKey, {
            kind: 'absent',
            reviewKey,
            writeKey: expectedKey,
            independentlyConfirmed: true,
            delayBinding: otherBinding,
          }),
        ),
      ).toThrow(/binding/);
    });

    it('refuses a completed receipt from the other version', () => {
      const otherReceipt = makeReceipt(otherKey);

      expect(() =>
        planReviewRetry(
          makePlanInput(expectedKey, {
            kind: 'completed',
            reviewKey,
            writeKey: expectedKey,
            receipt: otherReceipt,
          }),
        ),
      ).toThrow(/receipt/);

      expect(() =>
        planReviewRetryWithDelay(
          makeDelayInput(expectedKey, {
            kind: 'completed',
            reviewKey,
            writeKey: expectedKey,
            receipt: otherReceipt,
          }),
        ),
      ).toThrow(/receipt/);
    });

    it('refuses observations carrying the other version write key', () => {
      expect(() =>
        planReviewRetry(
          makePlanInput(expectedKey, {
            kind: 'pending',
            reviewKey,
            writeKey: otherKey,
          }),
        ),
      ).toThrow(/binding/);

      expect(() =>
        planReviewRetry(
          makePlanInput(expectedKey, {
            kind: 'absent',
            reviewKey,
            writeKey: otherKey,
            retryAfter: deadlineMs,
          }),
        ),
      ).toThrow(/binding/);

      expect(() =>
        planReviewRetry(
          makePlanInput(expectedKey, {
            kind: 'accepted',
            reviewKey,
            writeKey: otherKey,
            reviewId,
            headSha,
            bodyDigest,
          }),
        ),
      ).toThrow(/binding/);

      expect(() =>
        planReviewRetryWithDelay(makeDelayInput(expectedKey, makeAbsentDelayObservation(otherKey))),
      ).toThrow(/binding/);

      expect(() =>
        planReviewRetryWithDelay(
          makeDelayInput(expectedKey, {
            kind: 'completed',
            reviewKey,
            writeKey: otherKey,
            receipt: makeReceipt(expectedKey),
          }),
        ),
      ).toThrow(/binding/);
    });
  });

  it('allows an intentional update with a distinct recorded versioned key and fixed target review ID', () => {
    const update = { targetReviewId: reviewId, previousWriteKey: currentKey };

    expect(() =>
      planReviewRetry(
        makePlanInput(
          currentKey,
          { kind: 'absent', reviewKey, writeKey: currentKey, retryAfter: deadlineMs },
          { update },
        ),
      ),
    ).toThrow(/distinct write key/);

    const absent: ReviewWriteObservation = {
      kind: 'absent',
      reviewKey,
      writeKey: alternateVersionKey,
      retryAfter: deadlineMs,
    };
    expect(
      planReviewRetry(makePlanInput(alternateVersionKey, absent, { now: deadlineMs - 1, update })),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });

    const directUpdate = planReviewRetry(
      makePlanInput(alternateVersionKey, absent, { now: deadlineMs, update }),
    );
    expect(directUpdate).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: alternateVersionKey,
      targetReviewId: reviewId,
    });

    const delayedAbsent = makeAbsentDelayObservation(alternateVersionKey);
    expect(
      planReviewRetryWithDelay(
        makeDelayInput(alternateVersionKey, delayedAbsent, {
          clock: () => deadlineMs - 1,
          update,
        }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });

    const delayedUpdate = planReviewRetryWithDelay(
      makeDelayInput(alternateVersionKey, delayedAbsent, {
        clock: () => deadlineMs,
        update,
      }),
    );
    expect(delayedUpdate).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: alternateVersionKey,
      targetReviewId: reviewId,
    });

    const accepted = planReviewRetryWithDelay(
      makeDelayInput(
        alternateVersionKey,
        {
          kind: 'accepted',
          reviewKey,
          writeKey: alternateVersionKey,
          reviewId,
          headSha,
          bodyDigest,
        },
        { update },
      ),
    );
    const expectedReceipt = makeReceipt(alternateVersionKey, reviewId);
    expect(accepted).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: expectedReceipt,
    });
    if (accepted.action !== 'return-receipt') throw new Error('expected update receipt');

    expect(
      planReviewRetryWithDelay(
        makeDelayInput(
          alternateVersionKey,
          {
            kind: 'completed',
            reviewKey,
            writeKey: alternateVersionKey,
            receipt: accepted.receipt,
          },
          { update },
        ),
      ),
    ).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: expectedReceipt,
    });

    expect(() =>
      planReviewRetryWithDelay(
        makeDelayInput(
          alternateVersionKey,
          {
            kind: 'accepted',
            reviewKey,
            writeKey: alternateVersionKey,
            reviewId: reviewId + 1,
            headSha,
            bodyDigest,
          },
          { update },
        ),
      ),
    ).toThrow(/accepted review observation/);
  });

  it.each([`ctr:0:${digest}`, `ctr:01:${digest}`, `ctr:1000000000:${digest}`])(
    'rejects persisted keys outside the core version format (%s)',
    (invalidKey) => {
      expect(PersistedIdempotencyKeySchema.safeParse(invalidKey).success).toBe(false);
      expect(() =>
        planReviewRetry(
          makePlanInput(invalidKey, { kind: 'pending', reviewKey, writeKey: invalidKey }),
        ),
      ).toThrow(/binding/);
      expect(() =>
        planReviewRetryWithDelay(
          makeDelayInput(invalidKey, { kind: 'pending', reviewKey, writeKey: invalidKey }),
        ),
      ).toThrow(/binding/);
    },
  );
});
