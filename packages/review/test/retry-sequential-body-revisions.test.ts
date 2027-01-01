import { describe, expect, it } from 'vitest';
import { planReviewRetry, type ReviewWriteReceipt } from '../src/review-retry-plan.js';

const reviewKey = 'run:sequential-body-revisions';
const initialWriteKey = `ctr:1:${'a'.repeat(64)}`;
const firstEditWriteKey = `ctr:1:${'b'.repeat(64)}`;
const secondEditWriteKey = `ctr:1:${'c'.repeat(64)}`;
const headSha = 'd'.repeat(40);
const existingReviewId = 481;
const retryAfter = 2000;

function updateInput(
  writeKey: string,
  observation: Parameters<typeof planReviewRetry>[0]['observation'],
  overrides: Partial<Parameters<typeof planReviewRetry>[0]> = {},
) {
  return {
    reviewKey,
    writeKey,
    headSha,
    currentHeadSha: headSha,
    authorized: true,
    now: retryAfter,
    observation,
    update: { targetReviewId: existingReviewId, previousWriteKey: initialWriteKey },
    ...overrides,
  };
}

function completedReceipt(writeKey: string, bodyDigest: string): ReviewWriteReceipt {
  return {
    reviewKey,
    writeKey,
    state: 'completed',
    reviewId: existingReviewId,
    headSha,
    bodyDigest,
  };
}

describe('sequential deliberate review body revisions', () => {
  it('binds two edits to separate writes, the existing review, and a replayable final receipt', () => {
    const originalReceipt = completedReceipt(initialWriteKey, 'sha256:original-body');
    expect(
      planReviewRetry({
        reviewKey,
        writeKey: initialWriteKey,
        headSha,
        currentHeadSha: headSha,
        authorized: true,
        now: retryAfter,
        observation: {
          kind: 'completed',
          reviewKey,
          writeKey: initialWriteKey,
          receipt: originalReceipt,
        },
      }),
    ).toEqual({ action: 'return-receipt', receipt: originalReceipt, dispatch: false });

    const firstEditAccepted = {
      kind: 'accepted' as const,
      reviewKey,
      writeKey: firstEditWriteKey,
      reviewId: existingReviewId,
      headSha,
      bodyDigest: 'sha256:first-edit',
    };
    const firstEditReceipt = completedReceipt(firstEditWriteKey, 'sha256:first-edit');
    expect(
      planReviewRetry(
        updateInput(firstEditWriteKey, firstEditAccepted, {
          update: { targetReviewId: existingReviewId, previousWriteKey: initialWriteKey },
        }),
      ),
    ).toEqual({ action: 'return-receipt', receipt: firstEditReceipt, dispatch: false });

    const secondUpdate = {
      targetReviewId: existingReviewId,
      previousWriteKey: firstEditWriteKey,
    };
    const secondInput = (
      observation: Parameters<typeof planReviewRetry>[0]['observation'],
      overrides: Partial<Parameters<typeof planReviewRetry>[0]> = {},
    ) =>
      planReviewRetry(
        updateInput(secondEditWriteKey, observation, { update: secondUpdate, ...overrides }),
      );

    expect(() => secondInput(firstEditAccepted)).toThrow(/binding/);
    expect(() =>
      secondInput({
        kind: 'completed',
        reviewKey,
        writeKey: secondEditWriteKey,
        receipt: firstEditReceipt,
      }),
    ).toThrow(/receipt/);
    expect(() =>
      secondInput({
        kind: 'completed',
        reviewKey,
        writeKey: secondEditWriteKey,
        receipt: completedReceipt(initialWriteKey, 'sha256:first-edit'),
      }),
    ).toThrow(/receipt/);

    expect(secondInput({ kind: 'unknown', reviewKey, writeKey: secondEditWriteKey })).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'uncertain',
    });

    const absent = {
      kind: 'absent' as const,
      reviewKey,
      writeKey: secondEditWriteKey,
      retryAfter,
    };
    expect(secondInput(absent, { now: retryAfter - 1 })).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    expect(secondInput(absent)).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: secondEditWriteKey,
      targetReviewId: existingReviewId,
    });

    const secondEditAccepted = {
      kind: 'accepted' as const,
      reviewKey,
      writeKey: secondEditWriteKey,
      reviewId: existingReviewId,
      headSha,
      bodyDigest: 'sha256:second-edit',
    };
    const finalReceipt = completedReceipt(secondEditWriteKey, 'sha256:second-edit');
    expect(secondInput(secondEditAccepted)).toEqual({
      action: 'return-receipt',
      receipt: finalReceipt,
      dispatch: false,
    });
    expect(
      secondInput({
        kind: 'completed',
        reviewKey,
        writeKey: secondEditWriteKey,
        receipt: finalReceipt,
      }),
    ).toEqual({ action: 'return-receipt', receipt: finalReceipt, dispatch: false });
  });

  it('withdraws authority before an otherwise eligible second edit retry', () => {
    const absent = {
      kind: 'absent' as const,
      reviewKey,
      writeKey: secondEditWriteKey,
      retryAfter,
    };
    expect(() =>
      planReviewRetry(
        updateInput(secondEditWriteKey, absent, {
          update: { targetReviewId: existingReviewId, previousWriteKey: firstEditWriteKey },
          authorized: false,
        }),
      ),
    ).toThrow(/denied/);
  });
});
