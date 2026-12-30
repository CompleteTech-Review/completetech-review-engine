import { describe, expect, it } from 'vitest';
import {
  planReviewRetry,
  type ReviewRetryPlanInput,
  type ReviewWriteObservation,
} from '../src/review-retry-plan.js';

const reviewKey = 'run:run-1';
const writeKey = `ctr:1:${'a'.repeat(64)}`;
const otherWriteKey = `ctr:1:${'b'.repeat(64)}`;
const head = 'a'.repeat(40);
const bodyDigest = 'sha256:body-1';
const receipt = {
  reviewKey,
  writeKey,
  state: 'completed' as const,
  reviewId: 73,
  headSha: head,
  bodyDigest,
};
const absent: ReviewWriteObservation = { kind: 'absent', reviewKey, writeKey, retryAfter: 1000 };

function input(overrides: Partial<ReviewRetryPlanInput> = {}): ReviewRetryPlanInput {
  return {
    reviewKey,
    writeKey,
    headSha: head,
    currentHeadSha: head,
    authorized: true,
    now: 1000,
    observation: absent,
    ...overrides,
  };
}

describe('review retry plan', () => {
  it('returns the original exact receipt without dispatching', () => {
    expect(
      planReviewRetry(input({ observation: { kind: 'completed', reviewKey, writeKey, receipt } })),
    ).toEqual({
      action: 'return-receipt',
      receipt,
      dispatch: false,
    });
  });

  it.each([null, false, 0, '', 'update', {}])(
    'rejects malformed supplied update data before considering absence (%j)',
    (update) => {
      expect(() =>
        planReviewRetry(input({ update: update as NonNullable<ReviewRetryPlanInput['update']> })),
      ).toThrow(/deliberate review update/);
    },
  );

  it('rejects whitespace-only review identifiers and receipt digests while preserving opaque values', () => {
    expect(() => planReviewRetry(input({ reviewKey: ' \t ' }))).toThrow(/binding/);
    expect(() =>
      planReviewRetry(
        input({
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey,
            receipt: { ...receipt, bodyDigest: ' \n ' },
          },
        }),
      ),
    ).toThrow(/receipt/);

    const opaqueReceipt = { ...receipt, bodyDigest: ' digest:opaque value ' };
    expect(
      planReviewRetry(
        input({ observation: { kind: 'completed', reviewKey, writeKey, receipt: opaqueReceipt } }),
      ),
    ).toEqual({ action: 'return-receipt', receipt: opaqueReceipt, dispatch: false });
  });

  it('requires reconciliation for pending writes and defers uncertain outcomes', () => {
    expect(
      planReviewRetry(input({ observation: { kind: 'pending', reviewKey, writeKey } })),
    ).toEqual({ action: 'reconcile', dispatch: false });
    expect(
      planReviewRetry(input({ observation: { kind: 'unknown', reviewKey, writeKey } })),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'uncertain' });
  });

  it('records confirmed acceptance after a timeout and replay returns it without another dispatch', () => {
    const accepted: ReviewWriteObservation = {
      kind: 'accepted',
      reviewKey,
      writeKey,
      reviewId: 73,
      headSha: head,
      bodyDigest,
    };
    const first = planReviewRetry(input({ observation: accepted }));
    expect(first).toEqual({ action: 'return-receipt', dispatch: false, receipt });
    if (first.action !== 'return-receipt') throw new Error('expected receipt');
    expect(
      planReviewRetry(
        input({ observation: { kind: 'completed', reviewKey, writeKey, receipt: first.receipt } }),
      ),
    ).toEqual({
      action: 'return-receipt',
      receipt,
      dispatch: false,
    });
  });

  it('waits until Retry-After and retries with the recorded key at the deadline', () => {
    expect(planReviewRetry(input({ now: 999 }))).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    expect(planReviewRetry(input({ now: 1000 }))).toEqual({
      action: 'retry',
      dispatch: true,
      reviewKey,
      writeKey,
    });
  });

  it('fails closed for stale heads, denied authority and mismatched bindings', () => {
    expect(() => planReviewRetry(input({ currentHeadSha: 'b'.repeat(40) }))).toThrow(/Stale head/);
    expect(() => planReviewRetry(input({ authorized: false }))).toThrow(/denied/);
    expect(() =>
      planReviewRetry(input({ observation: { ...absent, writeKey: otherWriteKey } })),
    ).toThrow(/binding/);
    expect(() =>
      planReviewRetry(
        input({
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey,
            receipt: { ...receipt, writeKey: otherWriteKey },
          },
        }),
      ),
    ).toThrow(/receipt/);
  });

  it('requires a distinct key for an intentional update and targets the existing review', () => {
    const update = { targetReviewId: 73, previousWriteKey: writeKey };
    expect(() => planReviewRetry(input({ update }))).toThrow(/distinct write key/);
    expect(
      planReviewRetry(
        input({
          writeKey: otherWriteKey,
          observation: { ...absent, writeKey: otherWriteKey },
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

  it('rejects a completed receipt bound to a different review than the update target', () => {
    expect(() =>
      planReviewRetry(
        input({
          writeKey: otherWriteKey,
          update: { targetReviewId: 73, previousWriteKey: writeKey },
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey: otherWriteKey,
            receipt: { ...receipt, writeKey: otherWriteKey, reviewId: 74 },
          },
        }),
      ),
    ).toThrow(/receipt/);
  });

  it('keeps an update bound through pending, uncertainty, Retry-After, absence and accepted replay', () => {
    const update = { targetReviewId: 73, previousWriteKey: writeKey };
    const updatedInput = (overrides: Partial<ReviewRetryPlanInput> = {}) =>
      input({
        writeKey: otherWriteKey,
        update,
        observation: { ...absent, writeKey: otherWriteKey },
        ...overrides,
      });

    expect(
      planReviewRetry(
        updatedInput({
          observation: { kind: 'pending', reviewKey, writeKey: otherWriteKey },
        }),
      ),
    ).toEqual({ action: 'reconcile', dispatch: false });
    expect(
      planReviewRetry(
        updatedInput({
          observation: { kind: 'unknown', reviewKey, writeKey: otherWriteKey },
        }),
      ),
    ).toEqual({ action: 'defer', dispatch: false, reason: 'uncertain' });
    expect(planReviewRetry(updatedInput({ now: 999 }))).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    const dispatch = {
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: otherWriteKey,
      targetReviewId: 73,
    };
    expect(planReviewRetry(updatedInput())).toEqual(dispatch);

    const accepted = planReviewRetry(
      updatedInput({
        observation: {
          kind: 'accepted',
          reviewKey,
          writeKey: otherWriteKey,
          reviewId: 73,
          headSha: head,
          bodyDigest,
        },
      }),
    );
    expect(accepted).toEqual({
      action: 'return-receipt',
      dispatch: false,
      receipt: {
        reviewKey,
        writeKey: otherWriteKey,
        state: 'completed',
        reviewId: 73,
        headSha: head,
        bodyDigest,
      },
    });
    if (accepted.action !== 'return-receipt') throw new Error('expected accepted receipt');
    expect(
      planReviewRetry(
        updatedInput({
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey: otherWriteKey,
            receipt: accepted.receipt,
          },
        }),
      ),
    ).toEqual({ action: 'return-receipt', receipt: accepted.receipt, dispatch: false });
  });

  it('rejects an update acceptance that changes the existing review ID', () => {
    expect(() =>
      planReviewRetry(
        input({
          writeKey: otherWriteKey,
          update: { targetReviewId: 73, previousWriteKey: writeKey },
          observation: {
            kind: 'accepted',
            reviewKey,
            writeKey: otherWriteKey,
            reviewId: 74,
            headSha: head,
            bodyDigest,
          },
        }),
      ),
    ).toThrow(/accepted review observation/);
  });
});
