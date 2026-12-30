import { describe, expect, it } from 'vitest';
import {
  planReviewRetry,
  type ReviewRetryPlanInput,
  type ReviewWriteObservation,
  type ReviewWriteReceipt,
} from '../src/review-retry-plan.js';

const reviewKey = 'run:run-owned-1';
const writeKey = `ctr:1:${'a'.repeat(64)}`;
const updateWriteKey = `ctr:1:${'b'.repeat(64)}`;
const otherWriteKey = `ctr:1:${'c'.repeat(64)}`;
const head = 'a'.repeat(40);
const staleHead = 'b'.repeat(40);
const bodyDigest = 'sha256:owned-body-1';

function makeReceipt(overrides: Partial<ReviewWriteReceipt> = {}): ReviewWriteReceipt {
  return {
    reviewKey,
    writeKey,
    state: 'completed',
    reviewId: 73,
    headSha: head,
    bodyDigest,
    ...overrides,
  };
}

function makeInput(overrides: Partial<ReviewRetryPlanInput> = {}): ReviewRetryPlanInput {
  return {
    reviewKey,
    writeKey,
    headSha: head,
    currentHeadSha: head,
    authorized: true,
    now: 1000,
    observation: { kind: 'absent', reviewKey, writeKey, retryAfter: 1000 },
    ...overrides,
  };
}

describe('review retry owned intent', () => {
  it('returns a detached receipt for completed writes so mutation after return cannot alter the original', () => {
    const originalReceipt = makeReceipt();
    const plan = planReviewRetry(
      makeInput({
        observation: { kind: 'completed', reviewKey, writeKey, receipt: originalReceipt },
      }),
    );

    expect(plan).toEqual({
      action: 'return-receipt',
      receipt: originalReceipt,
      dispatch: false,
    });
    if (plan.action !== 'return-receipt') throw new Error('expected return-receipt');
    expect(plan.receipt).not.toBe(originalReceipt);

    (plan.receipt as { reviewId: number; bodyDigest: string }).reviewId = 999;
    (plan.receipt as { reviewId: number; bodyDigest: string }).bodyDigest = 'mutated';

    expect(originalReceipt.reviewId).toBe(73);
    expect(originalReceipt.bodyDigest).toBe(bodyDigest);
  });

  it('returns a detached receipt for accepted writes and isolates later mutation across replay', () => {
    const accepted = planReviewRetry(
      makeInput({
        observation: {
          kind: 'accepted',
          reviewKey,
          writeKey,
          reviewId: 73,
          headSha: head,
          bodyDigest,
        },
      }),
    );
    expect(accepted.action).toBe('return-receipt');
    if (accepted.action !== 'return-receipt') throw new Error('expected return-receipt');
    expect(accepted.dispatch).toBe(false);

    const replay = planReviewRetry(
      makeInput({
        observation: { kind: 'completed', reviewKey, writeKey, receipt: accepted.receipt },
      }),
    );
    expect(replay.action).toBe('return-receipt');
    if (replay.action !== 'return-receipt') throw new Error('expected return-receipt');
    expect(replay.receipt).not.toBe(accepted.receipt);

    (replay.receipt as { bodyDigest: string }).bodyDigest = 'sha256:caller-edited';
    expect(accepted.receipt.bodyDigest).toBe(bodyDigest);
  });

  it('captures changing input and observation getters once for completed writes', () => {
    let reviewKeyReads = 0;
    let writeKeyReads = 0;
    let headReads = 0;
    let currentHeadReads = 0;
    let authorizedReads = 0;
    let nowReads = 0;
    let observationReads = 0;
    let kindReads = 0;
    let obsReviewKeyReads = 0;
    let obsWriteKeyReads = 0;
    let receiptReads = 0;
    let receiptIdReads = 0;
    let receiptHeadReads = 0;
    let receiptDigestReads = 0;

    const receipt = {
      get reviewKey() {
        return reviewKey;
      },
      get writeKey() {
        return writeKey;
      },
      state: 'completed' as const,
      get reviewId() {
        receiptIdReads += 1;
        return receiptIdReads === 1 ? 73 : 999;
      },
      get headSha() {
        receiptHeadReads += 1;
        return receiptHeadReads === 1 ? head : staleHead;
      },
      get bodyDigest() {
        receiptDigestReads += 1;
        return receiptDigestReads === 1 ? bodyDigest : 'sha256:changed';
      },
    };

    const observation = {
      get kind() {
        kindReads += 1;
        return kindReads === 1 ? ('completed' as const) : ('absent' as const);
      },
      get reviewKey() {
        obsReviewKeyReads += 1;
        return obsReviewKeyReads === 1 ? reviewKey : 'run:other';
      },
      get writeKey() {
        obsWriteKeyReads += 1;
        return obsWriteKeyReads === 1 ? writeKey : otherWriteKey;
      },
      get receipt() {
        receiptReads += 1;
        return receiptReads === 1 ? receipt : makeReceipt({ reviewId: 888 });
      },
    } as ReviewWriteObservation;

    const input = {
      get reviewKey() {
        reviewKeyReads += 1;
        return reviewKeyReads === 1 ? reviewKey : 'run:mutated';
      },
      get writeKey() {
        writeKeyReads += 1;
        return writeKeyReads === 1 ? writeKey : otherWriteKey;
      },
      get headSha() {
        headReads += 1;
        return headReads === 1 ? head : staleHead;
      },
      get currentHeadSha() {
        currentHeadReads += 1;
        return currentHeadReads === 1 ? head : staleHead;
      },
      get authorized() {
        authorizedReads += 1;
        return authorizedReads === 1;
      },
      get now() {
        nowReads += 1;
        return nowReads === 1 ? 1000 : 0;
      },
      get observation() {
        observationReads += 1;
        return observationReads === 1
          ? observation
          : ({ kind: 'unknown', reviewKey, writeKey } as ReviewWriteObservation);
      },
    } as ReviewRetryPlanInput;

    const plan = planReviewRetry(input);
    expect(plan).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: makeReceipt(),
    });
    expect(reviewKeyReads).toBe(1);
    expect(writeKeyReads).toBe(1);
    expect(headReads).toBe(1);
    expect(currentHeadReads).toBe(1);
    expect(authorizedReads).toBe(1);
    expect(nowReads).toBe(1);
    expect(observationReads).toBe(1);
    expect(kindReads).toBe(1);
    expect(obsReviewKeyReads).toBe(1);
    expect(obsWriteKeyReads).toBe(1);
    expect(receiptReads).toBe(1);
    expect(receiptIdReads).toBe(1);
    expect(receiptHeadReads).toBe(1);
    expect(receiptDigestReads).toBe(1);
  });

  it('captures changing accepted observation fields and update target once', () => {
    let targetReads = 0;
    let previousKeyReads = 0;
    let reviewIdReads = 0;
    let headReads = 0;
    let digestReads = 0;

    const plan = planReviewRetry(
      makeInput({
        writeKey: updateWriteKey,
        update: {
          get targetReviewId() {
            targetReads += 1;
            return targetReads === 1 ? 73 : 99;
          },
          get previousWriteKey() {
            previousKeyReads += 1;
            return previousKeyReads === 1 ? writeKey : updateWriteKey;
          },
        },
        observation: {
          kind: 'accepted',
          reviewKey,
          writeKey: updateWriteKey,
          get reviewId() {
            reviewIdReads += 1;
            return reviewIdReads === 1 ? 73 : 88;
          },
          get headSha() {
            headReads += 1;
            return headReads === 1 ? head : staleHead;
          },
          get bodyDigest() {
            digestReads += 1;
            return digestReads === 1 ? bodyDigest : 'sha256:drifted';
          },
        },
      }),
    );

    expect(plan).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: makeReceipt({ writeKey: updateWriteKey, reviewId: 73 }),
    });
    expect(targetReads).toBe(1);
    expect(previousKeyReads).toBe(1);
    expect(reviewIdReads).toBe(1);
    expect(headReads).toBe(1);
    expect(digestReads).toBe(1);
  });

  it('captures changing retryAfter and update target once on absent writes', () => {
    let retryAfterReads = 0;
    let targetReads = 0;

    const plan = planReviewRetry(
      makeInput({
        writeKey: updateWriteKey,
        now: 1000,
        update: {
          get targetReviewId() {
            targetReads += 1;
            return targetReads === 1 ? 73 : 99;
          },
          previousWriteKey: writeKey,
        },
        observation: {
          kind: 'absent',
          reviewKey,
          writeKey: updateWriteKey,
          get retryAfter() {
            retryAfterReads += 1;
            return retryAfterReads === 1 ? 1000 : 2000;
          },
        },
      }),
    );

    expect(plan).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: updateWriteKey,
      targetReviewId: 73,
    });
    expect(retryAfterReads).toBe(1);
    expect(targetReads).toBe(1);
  });

  it('rejects inconsistent target IDs for completed, accepted and malformed update inputs', () => {
    expect(() =>
      planReviewRetry(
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

    expect(() =>
      planReviewRetry(
        makeInput({
          writeKey: updateWriteKey,
          update: { targetReviewId: 73, previousWriteKey: writeKey },
          observation: {
            kind: 'accepted',
            reviewKey,
            writeKey: updateWriteKey,
            reviewId: 74,
            headSha: head,
            bodyDigest,
          },
        }),
      ),
    ).toThrow(/accepted review observation/);

    for (const badId of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        planReviewRetry(
          makeInput({
            writeKey: updateWriteKey,
            update: { targetReviewId: badId, previousWriteKey: writeKey },
            observation: { kind: 'absent', reviewKey, writeKey: updateWriteKey, retryAfter: 1000 },
          }),
        ),
      ).toThrow(/deliberate review update/);
    }
  });

  it('fails closed on missing observation, missing receipt and missing required fields', () => {
    expect(() =>
      planReviewRetry(makeInput({ observation: undefined as unknown as ReviewWriteObservation })),
    ).toThrow(/binding/);

    expect(() =>
      planReviewRetry(
        makeInput({
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey,
            receipt: undefined as unknown as ReviewWriteReceipt,
          },
        }),
      ),
    ).toThrow(/receipt/);

    expect(() =>
      planReviewRetry(
        makeInput({
          observation: {
            kind: 'accepted',
            reviewKey,
            writeKey,
            reviewId: 73,
            headSha: head,
            bodyDigest: '',
          },
        }),
      ),
    ).toThrow(/accepted review observation/);

    expect(() =>
      planReviewRetry(
        makeInput({
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey,
            retryAfter: Number.NaN,
          },
        }),
      ),
    ).toThrow(/reconciliation observation/);

    expect(() =>
      planReviewRetry(
        makeInput({
          observation: {
            kind: 'unexpected',
            reviewKey,
            writeKey,
          } as unknown as ReviewWriteObservation,
        }),
      ),
    ).toThrow(/reconciliation observation/);
  });

  it('allows retry and update at equal retry timestamps and defers before the deadline', () => {
    expect(
      planReviewRetry(
        makeInput({
          now: 999,
          observation: { kind: 'absent', reviewKey, writeKey, retryAfter: 1000 },
        }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });

    expect(
      planReviewRetry(
        makeInput({
          now: 1000,
          observation: { kind: 'absent', reviewKey, writeKey, retryAfter: 1000 },
        }),
      ),
    ).toEqual({ action: 'retry', dispatch: true, reviewKey, writeKey });

    expect(
      planReviewRetry(
        makeInput({
          writeKey: updateWriteKey,
          now: 1000,
          update: { targetReviewId: 73, previousWriteKey: writeKey },
          observation: { kind: 'absent', reviewKey, writeKey: updateWriteKey, retryAfter: 1000 },
        }),
      ),
    ).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: updateWriteKey,
      targetReviewId: 73,
    });
  });

  it('retains stale-head and authorization checks after confirming absence', () => {
    expect(() =>
      planReviewRetry(
        makeInput({
          currentHeadSha: staleHead,
          observation: { kind: 'absent', reviewKey, writeKey, retryAfter: 1000 },
        }),
      ),
    ).toThrow(/Stale head/);

    expect(() =>
      planReviewRetry(
        makeInput({
          authorized: false,
          observation: { kind: 'absent', reviewKey, writeKey, retryAfter: 1000 },
        }),
      ),
    ).toThrow(/denied/);
  });

  it('exercises all non-dispatch branches without permitting a write', () => {
    const completed = planReviewRetry(
      makeInput({
        observation: { kind: 'completed', reviewKey, writeKey, receipt: makeReceipt() },
      }),
    );
    expect(completed.action).toBe('return-receipt');
    expect(completed.dispatch).toBe(false);

    const accepted = planReviewRetry(
      makeInput({
        observation: {
          kind: 'accepted',
          reviewKey,
          writeKey,
          reviewId: 73,
          headSha: head,
          bodyDigest,
        },
      }),
    );
    expect(accepted.action).toBe('return-receipt');
    expect(accepted.dispatch).toBe(false);

    expect(
      planReviewRetry(makeInput({ observation: { kind: 'pending', reviewKey, writeKey } })),
    ).toEqual({ action: 'reconcile', dispatch: false });

    expect(
      planReviewRetry(makeInput({ observation: { kind: 'unknown', reviewKey, writeKey } })),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'uncertain' });

    expect(
      planReviewRetry(
        makeInput({
          now: 999,
          observation: { kind: 'absent', reviewKey, writeKey, retryAfter: 1000 },
        }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });
  });
});
