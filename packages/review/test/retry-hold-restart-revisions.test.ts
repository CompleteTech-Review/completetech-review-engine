import { describe, expect, it } from 'vitest';
import {
  bindRetryAfterDelay,
  planReviewRetryWithDelay,
  type DelayedReviewWriteObservation,
  type RetryDelayBinding,
} from '../src/review-retry-delay-binding.js';
import type { ReviewRetryPlan, ReviewWriteReceipt } from '../src/review-retry-plan.js';

const reviewKey = 'run:run-restart-revisions';
const otherReviewKey = 'run:run-other';
const writeKey0 = `ctr:1:${'0'.repeat(64)}`;
const writeKey1 = `ctr:1:${'1'.repeat(64)}`;
const writeKey2 = `ctr:1:${'2'.repeat(64)}`;
const headSha = 'a'.repeat(40);
const originalReviewId = 501;
const bodyDigest0 = 'sha256:body-v0';
const bodyDigest1 = 'sha256:body-v1';

/** Simulate restart persistence: only plain JSON observations and holds survive. */
function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('retry hold restart across deliberate body revisions', () => {
  it('preserves holds, enforces lost-ack recovery, replays receipts and refuses stale-hold reuse across two revisions', () => {
    let dispatchCount = 0;
    const recordDecision = (plan: ReviewRetryPlan): ReviewRetryPlan => {
      if (plan.dispatch) {
        dispatchCount += 1;
      }
      return plan;
    };

    // 1. Start with an accepted initial review.
    const initialObservation = roundTrip<DelayedReviewWriteObservation>({
      kind: 'accepted',
      reviewKey,
      writeKey: writeKey0,
      reviewId: originalReviewId,
      headSha,
      bodyDigest: bodyDigest0,
    });
    const initialPlan = recordDecision(
      planReviewRetryWithDelay({
        reviewKey,
        writeKey: writeKey0,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        clock: () => 10_000,
        observation: initialObservation,
      }),
    );
    expect(initialPlan).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: {
        reviewKey,
        writeKey: writeKey0,
        state: 'completed',
        reviewId: originalReviewId,
        headSha,
        bodyDigest: bodyDigest0,
      },
    });
    expect(dispatchCount).toBe(0);

    // 2. First deliberate body revision under a distinct write key.
    //    Exercise overlapping delay observations arriving out of order,
    //    persisting each hold through a JSON round trip.
    let hold: RetryDelayBinding = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey1,
        observedAtMs: 20_000,
        retryAfterSeconds: 20,
      }),
    );
    expect(hold).toEqual({
      reviewKey,
      writeKey: writeKey1,
      observedAtMs: 20_000,
      retryAfterSeconds: 20,
      retryAfterMs: 40_000,
    });

    // Earlier observation with shorter deadline (25_000 < 40_000) must not shorten hold.
    hold = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey1,
        observedAtMs: 15_000,
        retryAfterSeconds: 10,
        existingHold: hold,
      }),
    );
    expect(hold).toEqual({
      reviewKey,
      writeKey: writeKey1,
      observedAtMs: 20_000,
      retryAfterSeconds: 20,
      retryAfterMs: 40_000,
    });

    // Later observation with shorter candidate deadline (35_000 < 40_000) must not shorten hold.
    hold = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey1,
        observedAtMs: 25_000,
        retryAfterSeconds: '10',
        existingHold: hold,
      }),
    );
    expect(hold).toEqual({
      reviewKey,
      writeKey: writeKey1,
      observedAtMs: 20_000,
      retryAfterSeconds: 20,
      retryAfterMs: 40_000,
    });

    // Later observation with equal deadline (40_000 === 40_000) preserves original anchor.
    hold = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey1,
        observedAtMs: 30_000,
        retryAfterSeconds: 10,
        existingHold: hold,
      }),
    );
    expect(hold).toEqual({
      reviewKey,
      writeKey: writeKey1,
      observedAtMs: 20_000,
      retryAfterSeconds: 20,
      retryAfterMs: 40_000,
    });

    // Out-of-order observation with longer deadline (52_000 > 40_000) extends the hold.
    hold = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey1,
        observedAtMs: 22_000,
        retryAfterSeconds: '30',
        existingHold: hold,
      }),
    );
    expect(hold).toEqual({
      reviewKey,
      writeKey: writeKey1,
      observedAtMs: 22_000,
      retryAfterSeconds: 30,
      retryAfterMs: 52_000,
    });

    // Later arriving shorter deadline (48_000 < 52_000) still cannot shorten the hold.
    hold = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey1,
        observedAtMs: 28_000,
        retryAfterSeconds: 20,
        existingHold: hold,
      }),
    );
    expect(hold).toEqual({
      reviewKey,
      writeKey: writeKey1,
      observedAtMs: 22_000,
      retryAfterSeconds: 30,
      retryAfterMs: 52_000,
    });

    // 3. Before expiry, confirmed absence defers.
    const beforeExpiryObservation = roundTrip<DelayedReviewWriteObservation>({
      kind: 'absent',
      reviewKey,
      writeKey: writeKey1,
      independentlyConfirmed: true,
      delayBinding: hold,
    });
    expect(
      recordDecision(
        planReviewRetryWithDelay({
          reviewKey,
          writeKey: writeKey1,
          headSha,
          currentHeadSha: headSha,
          authorized: true,
          clock: () => 51_999,
          observation: beforeExpiryObservation,
          update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
        }),
      ),
    ).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    expect(dispatchCount).toBe(0);

    // 4. At expiry, pending and unknown outcomes cannot dispatch.
    const pendingAtExpiry = roundTrip<DelayedReviewWriteObservation>({
      kind: 'pending',
      reviewKey,
      writeKey: writeKey1,
    });
    expect(
      recordDecision(
        planReviewRetryWithDelay({
          reviewKey,
          writeKey: writeKey1,
          headSha,
          currentHeadSha: headSha,
          authorized: true,
          clock: () => 52_000,
          observation: pendingAtExpiry,
          update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
        }),
      ),
    ).toEqual({
      action: 'reconcile',
      dispatch: false,
    });

    const unknownAtExpiry = roundTrip<DelayedReviewWriteObservation>({
      kind: 'unknown',
      reviewKey,
      writeKey: writeKey1,
    });
    expect(
      recordDecision(
        planReviewRetryWithDelay({
          reviewKey,
          writeKey: writeKey1,
          headSha,
          currentHeadSha: headSha,
          authorized: true,
          clock: () => 52_000,
          observation: unknownAtExpiry,
          update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
        }),
      ),
    ).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'uncertain',
    });
    expect(dispatchCount).toBe(0);

    // 5. At expiry, confirmed absence permits only an update to the original review ID.
    const absentAtExpiry = roundTrip<DelayedReviewWriteObservation>({
      kind: 'absent',
      reviewKey,
      writeKey: writeKey1,
      independentlyConfirmed: true,
      delayBinding: hold,
    });
    const updatePlan = recordDecision(
      planReviewRetryWithDelay({
        reviewKey,
        writeKey: writeKey1,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        clock: () => 52_000,
        observation: absentAtExpiry,
        update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
      }),
    );
    expect(updatePlan).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: writeKey1,
      targetReviewId: originalReviewId,
    });
    expect(dispatchCount).toBe(1);

    // 6. Simulate remote acceptance followed by caller timeout (lost acknowledgement).
    const timeoutUnknown = roundTrip<DelayedReviewWriteObservation>({
      kind: 'unknown',
      reviewKey,
      writeKey: writeKey1,
    });
    expect(
      recordDecision(
        planReviewRetryWithDelay({
          reviewKey,
          writeKey: writeKey1,
          headSha,
          currentHeadSha: headSha,
          authorized: true,
          clock: () => 53_000,
          observation: timeoutUnknown,
          update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
        }),
      ),
    ).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'uncertain',
    });

    const timeoutPending = roundTrip<DelayedReviewWriteObservation>({
      kind: 'pending',
      reviewKey,
      writeKey: writeKey1,
    });
    expect(
      recordDecision(
        planReviewRetryWithDelay({
          reviewKey,
          writeKey: writeKey1,
          headSha,
          currentHeadSha: headSha,
          authorized: true,
          clock: () => 53_500,
          observation: timeoutPending,
          update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
        }),
      ),
    ).toEqual({
      action: 'reconcile',
      dispatch: false,
    });
    expect(dispatchCount).toBe(1);

    // Eventual confirmation yields the completed receipt bound to the original review ID.
    const confirmedObservation = roundTrip<DelayedReviewWriteObservation>({
      kind: 'accepted',
      reviewKey,
      writeKey: writeKey1,
      reviewId: originalReviewId,
      headSha,
      bodyDigest: bodyDigest1,
    });
    const confirmedPlan = recordDecision(
      planReviewRetryWithDelay({
        reviewKey,
        writeKey: writeKey1,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        clock: () => 54_000,
        observation: confirmedObservation,
        update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
      }),
    );
    const expectedReceipt1: ReviewWriteReceipt = {
      reviewKey,
      writeKey: writeKey1,
      state: 'completed',
      reviewId: originalReviewId,
      headSha,
      bodyDigest: bodyDigest1,
    };
    expect(confirmedPlan).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: expectedReceipt1,
    });
    expect(dispatchCount).toBe(1);

    // 7. Replay the persisted receipt without dispatching again.
    const replayObservation = roundTrip<DelayedReviewWriteObservation>({
      kind: 'completed',
      reviewKey,
      writeKey: writeKey1,
      receipt: confirmedPlan.action === 'return-receipt' ? confirmedPlan.receipt : expectedReceipt1,
    });
    expect(
      recordDecision(
        planReviewRetryWithDelay({
          reviewKey,
          writeKey: writeKey1,
          headSha,
          currentHeadSha: headSha,
          authorized: true,
          clock: () => 55_000,
          observation: replayObservation,
          update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
        }),
      ),
    ).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: expectedReceipt1,
    });
    expect(dispatchCount).toBe(1);

    // 8. Attempt a second deliberate revision using the previous hold and require refusal.
    const persistedPreviousHold = roundTrip(hold);
    expect(() =>
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey2,
        observedAtMs: 60_000,
        retryAfterSeconds: 5,
        existingHold: persistedPreviousHold,
      }),
    ).toThrow('Invalid or mismatched Retry-After delay binding');

    const secondRevisionWithOldHold = roundTrip<DelayedReviewWriteObservation>({
      kind: 'absent',
      reviewKey,
      writeKey: writeKey2,
      independentlyConfirmed: true,
      delayBinding: persistedPreviousHold,
    });
    expect(() =>
      planReviewRetryWithDelay({
        reviewKey,
        writeKey: writeKey2,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        clock: () => 60_000,
        observation: secondRevisionWithOldHold,
        update: { targetReviewId: originalReviewId, previousWriteKey: writeKey1 },
      }),
    ).toThrow('Invalid or mismatched Retry-After delay binding');
    expect(dispatchCount).toBe(1);
  });

  it('refuses reused write keys, cross-review holds and mismatched review IDs without dispatch', () => {
    let dispatchCount = 0;
    const holdForRevision1 = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey1,
        observedAtMs: 20_000,
        retryAfterSeconds: 10,
      }),
    );

    // Revision update cannot reuse the previous write key.
    expect(() =>
      planReviewRetryWithDelay({
        reviewKey,
        writeKey: writeKey1,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        clock: () => 30_000,
        observation: roundTrip({
          kind: 'absent',
          reviewKey,
          writeKey: writeKey1,
          independentlyConfirmed: true,
          delayBinding: holdForRevision1,
        }),
        update: { targetReviewId: originalReviewId, previousWriteKey: writeKey1 },
      }),
    ).toThrow('A deliberate review update needs a distinct write key and existing review ID');

    // Hold from another reviewKey cannot be merged into this review.
    expect(() =>
      bindRetryAfterDelay({
        reviewKey: otherReviewKey,
        writeKey: writeKey1,
        observedAtMs: 25_000,
        retryAfterSeconds: 10,
        existingHold: holdForRevision1,
      }),
    ).toThrow('Invalid or mismatched Retry-After delay binding');

    // Unconfirmed absence cannot dispatch at expiry.
    expect(() =>
      planReviewRetryWithDelay({
        reviewKey,
        writeKey: writeKey1,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        clock: () => 30_000,
        observation: roundTrip({
          kind: 'absent',
          reviewKey,
          writeKey: writeKey1,
          independentlyConfirmed: false as unknown as true,
          delayBinding: holdForRevision1,
        }),
        update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
      }),
    ).toThrow('Retry-After delay path requires an independently confirmed absent observation');

    // Accepted confirmation pointing to a different review ID fails closed.
    expect(() =>
      planReviewRetryWithDelay({
        reviewKey,
        writeKey: writeKey1,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        clock: () => 30_000,
        observation: roundTrip({
          kind: 'accepted',
          reviewKey,
          writeKey: writeKey1,
          reviewId: originalReviewId + 1,
          headSha,
          bodyDigest: bodyDigest1,
        }),
        update: { targetReviewId: originalReviewId, previousWriteKey: writeKey0 },
      }),
    ).toThrow('Mismatched accepted review observation');

    // Fresh hold for revision 2 works cleanly when bound to writeKey2 and targeting originalReviewId.
    const holdForRevision2 = roundTrip(
      bindRetryAfterDelay({
        reviewKey,
        writeKey: writeKey2,
        observedAtMs: 60_000,
        retryAfterSeconds: 5,
      }),
    );
    const revision2Plan = planReviewRetryWithDelay({
      reviewKey,
      writeKey: writeKey2,
      headSha,
      currentHeadSha: headSha,
      authorized: true,
      clock: () => 65_000,
      observation: roundTrip({
        kind: 'absent',
        reviewKey,
        writeKey: writeKey2,
        independentlyConfirmed: true,
        delayBinding: holdForRevision2,
      }),
      update: { targetReviewId: originalReviewId, previousWriteKey: writeKey1 },
    });
    if (revision2Plan.dispatch) {
      dispatchCount += 1;
    }
    expect(revision2Plan).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: writeKey2,
      targetReviewId: originalReviewId,
    });
    expect(dispatchCount).toBe(1);
  });
});
