import { describe, expect, it } from 'vitest';
import {
  bindRetryAfterDelay,
  type DelayedReviewWriteObservation,
  type RetryDelayBinding,
} from '../src/review-retry-delay-binding.js';
import type { ReviewWriteReceipt } from '../src/review-retry-plan.js';
import {
  planReviewRetryWithExpectedBody,
  type PlanReviewRetryWithExpectedBodyInput,
} from '../src/retry-body-receipt-agreement.js';

const reviewKey = 'run:run-1';
const writeKey = `ctr:1:${'a'.repeat(64)}`;
const updatedWriteKey = `ctr:1:${'b'.repeat(64)}`;
const headSha = 'a'.repeat(40);
const nextHeadSha = 'b'.repeat(40);
const bodyDigest = 'sha256:body-v1';
const updatedBodyDigest = 'sha256:body-v2';
const observedAtMs = 10_000;
const reviewId = 73;

function makeReceipt(overrides: Partial<ReviewWriteReceipt> = {}): ReviewWriteReceipt {
  return {
    reviewKey,
    writeKey,
    state: 'completed',
    reviewId,
    headSha,
    bodyDigest,
    ...overrides,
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
  overrides: Partial<PlanReviewRetryWithExpectedBodyInput> = {},
): PlanReviewRetryWithExpectedBodyInput {
  return {
    reviewKey,
    writeKey,
    headSha,
    currentHeadSha: headSha,
    authorized: true,
    clock: () => observedAtMs,
    expectedBodyDigest: bodyDigest,
    observation: {
      kind: 'completed',
      reviewKey,
      writeKey,
      receipt: makeReceipt(),
    },
    ...overrides,
  };
}

describe('retry body receipt agreement', () => {
  it('returns a completed receipt when the observed body digest matches exactly', () => {
    const plan = planReviewRetryWithExpectedBody(makeInput());
    expect(plan).toEqual({
      action: 'return-receipt',
      receipt: makeReceipt(),
      dispatch: false,
    });
  });

  it('returns a completed receipt for an accepted observation with matching body digest', () => {
    const plan = planReviewRetryWithExpectedBody(
      makeInput({
        observation: {
          kind: 'accepted',
          reviewKey,
          writeKey,
          reviewId,
          headSha,
          bodyDigest,
        },
      }),
    );
    expect(plan).toEqual({
      action: 'return-receipt',
      receipt: makeReceipt(),
      dispatch: false,
    });
  });

  it('rejects a completed receipt whose body digest differs from the expected digest', () => {
    expect(() =>
      planReviewRetryWithExpectedBody(
        makeInput({
          expectedBodyDigest: updatedBodyDigest,
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey,
            receipt: makeReceipt({ bodyDigest }),
          },
        }),
      ),
    ).toThrow('Mismatched review body digest in receipt');
  });

  it('rejects an accepted observation whose body digest differs from the expected digest', () => {
    expect(() =>
      planReviewRetryWithExpectedBody(
        makeInput({
          expectedBodyDigest: updatedBodyDigest,
          observation: {
            kind: 'accepted',
            reviewKey,
            writeKey,
            reviewId,
            headSha,
            bodyDigest,
          },
        }),
      ),
    ).toThrow('Mismatched review body digest in receipt');
  });

  it('models timeout after acceptance followed by exact replay with no second dispatch', () => {
    const acceptedObservation: DelayedReviewWriteObservation = {
      kind: 'accepted',
      reviewKey,
      writeKey,
      reviewId,
      headSha,
      bodyDigest,
    };
    const afterTimeout = planReviewRetryWithExpectedBody(
      makeInput({
        clock: () => observedAtMs + 1_000,
        observation: acceptedObservation,
      }),
    );
    expect(afterTimeout).toEqual({
      action: 'return-receipt',
      receipt: makeReceipt(),
      dispatch: false,
    });

    if (afterTimeout.action !== 'return-receipt') {
      throw new Error('Expected return-receipt after acceptance');
    }

    const replay = planReviewRetryWithExpectedBody(
      makeInput({
        clock: () => observedAtMs + 2_000,
        observation: {
          kind: 'completed',
          reviewKey,
          writeKey,
          receipt: afterTimeout.receipt,
        },
      }),
    );
    expect(replay).toEqual({
      action: 'return-receipt',
      receipt: makeReceipt(),
      dispatch: false,
    });
  });

  it('rejects a deliberate edit whose observed receipt still describes the previous body despite matching keys and remote ID', () => {
    const update = { targetReviewId: reviewId, previousWriteKey: writeKey };
    const staleCompletedReceipt = makeReceipt({
      reviewKey,
      writeKey: updatedWriteKey,
      reviewId,
      headSha,
      bodyDigest,
    });

    expect(() =>
      planReviewRetryWithExpectedBody(
        makeInput({
          writeKey: updatedWriteKey,
          expectedBodyDigest: updatedBodyDigest,
          update,
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey: updatedWriteKey,
            receipt: staleCompletedReceipt,
          },
        }),
      ),
    ).toThrow('Mismatched review body digest in receipt');

    expect(() =>
      planReviewRetryWithExpectedBody(
        makeInput({
          writeKey: updatedWriteKey,
          expectedBodyDigest: updatedBodyDigest,
          update,
          observation: {
            kind: 'accepted',
            reviewKey,
            writeKey: updatedWriteKey,
            reviewId,
            headSha,
            bodyDigest,
          },
        }),
      ),
    ).toThrow('Mismatched review body digest in receipt');

    const matchingUpdate = planReviewRetryWithExpectedBody(
      makeInput({
        writeKey: updatedWriteKey,
        expectedBodyDigest: updatedBodyDigest,
        update,
        observation: {
          kind: 'accepted',
          reviewKey,
          writeKey: updatedWriteKey,
          reviewId,
          headSha,
          bodyDigest: updatedBodyDigest,
        },
      }),
    );
    expect(matchingUpdate).toEqual({
      action: 'return-receipt',
      receipt: makeReceipt({
        writeKey: updatedWriteKey,
        bodyDigest: updatedBodyDigest,
      }),
      dispatch: false,
    });
  });

  it('preserves planner decisions for pending, unknown and confirmed absent observations', () => {
    expect(
      planReviewRetryWithExpectedBody(
        makeInput({
          observation: { kind: 'pending', reviewKey, writeKey },
        }),
      ),
    ).toEqual({ action: 'reconcile', dispatch: false });

    expect(
      planReviewRetryWithExpectedBody(
        makeInput({
          observation: { kind: 'unknown', reviewKey, writeKey },
        }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'uncertain' });

    const binding = makeBinding(5);
    const deadline = observedAtMs + 5_000;
    const absentObservation: DelayedReviewWriteObservation = {
      kind: 'absent',
      reviewKey,
      writeKey,
      independentlyConfirmed: true,
      delayBinding: binding,
    };

    expect(
      planReviewRetryWithExpectedBody(
        makeInput({ clock: () => deadline - 1, observation: absentObservation }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });

    expect(
      planReviewRetryWithExpectedBody(
        makeInput({ clock: () => deadline, observation: absentObservation }),
      ),
    ).toEqual({ action: 'retry', dispatch: true, reviewKey, writeKey });

    expect(
      planReviewRetryWithExpectedBody(
        makeInput({
          writeKey: updatedWriteKey,
          expectedBodyDigest: updatedBodyDigest,
          clock: () => deadline,
          update: { targetReviewId: reviewId, previousWriteKey: writeKey },
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey: updatedWriteKey,
            independentlyConfirmed: true,
            delayBinding: makeBinding(5, { writeKey: updatedWriteKey }),
          },
        }),
      ),
    ).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: updatedWriteKey,
      targetReviewId: reviewId,
    });
  });

  it('compares body digests as exact opaque strings without normalization', () => {
    const nfc = 'caf\u00e9-digest';
    const nfd = 'cafe\u0301-digest';

    const mismatchedPairs: Array<[string, string]> = [
      ['sha256:body-v1', 'SHA256:body-v1'],
      ['sha256:body-v1', ' sha256:body-v1'],
      ['sha256:body-v1', 'sha256:body-v1 '],
      ['sha256:body-v1', 'sha256:body-v10'],
      ['body-v1', 'sha256:body-v1'],
      [nfc, nfd],
    ];

    for (const [expected, observed] of mismatchedPairs) {
      expect(() =>
        planReviewRetryWithExpectedBody(
          makeInput({
            expectedBodyDigest: expected,
            observation: {
              kind: 'completed',
              reviewKey,
              writeKey,
              receipt: makeReceipt({ bodyDigest: observed }),
            },
          }),
        ),
      ).toThrow('Mismatched review body digest in receipt');
    }

    const paddedOpaque = '  opaque-token-1  ';
    expect(
      planReviewRetryWithExpectedBody(
        makeInput({
          expectedBodyDigest: paddedOpaque,
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey,
            receipt: makeReceipt({ bodyDigest: paddedOpaque }),
          },
        }),
      ),
    ).toEqual({
      action: 'return-receipt',
      receipt: makeReceipt({ bodyDigest: paddedOpaque }),
      dispatch: false,
    });
  });

  it('rejects invalid inputs and invalid expected body digests even for non-receipt observations', () => {
    for (const badInput of [null, undefined, 'invalid', 42]) {
      expect(() =>
        planReviewRetryWithExpectedBody(
          badInput as unknown as PlanReviewRetryWithExpectedBodyInput,
        ),
      ).toThrow('Invalid expected review body digest');
    }

    for (const badDigest of [undefined, null, '', '   ', '\t\n', 123, {}]) {
      expect(() =>
        planReviewRetryWithExpectedBody(
          makeInput({
            expectedBodyDigest: badDigest as unknown as string,
            observation: { kind: 'pending', reviewKey, writeKey },
          }),
        ),
      ).toThrow('Invalid expected review body digest');
    }

    expect(() =>
      planReviewRetryWithExpectedBody(
        makeInput({
          currentHeadSha: nextHeadSha,
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            independentlyConfirmed: true,
            delayBinding: makeBinding(5),
          },
        }),
      ),
    ).toThrow('Stale head or denied review publication authority');

    expect(() =>
      planReviewRetryWithExpectedBody(
        makeInput({
          clock: () => Number.NaN,
        }),
      ),
    ).toThrow('Invalid injected clock');
  });

  it('reads expectedBodyDigest and update once from the input object', () => {
    let digestReads = 0;
    let updateReads = 0;
    const input = {
      ...makeInput({
        writeKey: updatedWriteKey,
        expectedBodyDigest: updatedBodyDigest,
        observation: {
          kind: 'accepted' as const,
          reviewKey,
          writeKey: updatedWriteKey,
          reviewId,
          headSha,
          bodyDigest: updatedBodyDigest,
        },
      }),
      get expectedBodyDigest(): string {
        digestReads += 1;
        return digestReads === 1 ? updatedBodyDigest : bodyDigest;
      },
      get update() {
        updateReads += 1;
        return updateReads === 1
          ? { targetReviewId: reviewId, previousWriteKey: writeKey }
          : { targetReviewId: reviewId + 1, previousWriteKey: writeKey };
      },
    };

    const plan = planReviewRetryWithExpectedBody(input);
    expect(digestReads).toBe(1);
    expect(updateReads).toBe(1);
    expect(plan).toEqual({
      action: 'return-receipt',
      receipt: makeReceipt({
        writeKey: updatedWriteKey,
        bodyDigest: updatedBodyDigest,
      }),
      dispatch: false,
    });
  });
});
