import { describe, expect, it } from 'vitest';
import { planStaleReviewDismissals } from '../src/stale-review-plan.js';
import {
  recheckStaleReviewDismissals,
  type AuthorizedStaleReviewBinding,
  type StaleReviewRecheckObservation,
} from '../src/stale-review-recheck.js';

const headA = 'a'.repeat(40);
const headB = 'b'.repeat(40);
const olderHead = 'c'.repeat(40);
const appBotId = 10;
const binding = (expectedHeadSha: string): AuthorizedStaleReviewBinding => ({
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  appBotId,
  expectedHeadSha,
});
const review = (id: number, authorId: number, commitId: string, state = 'APPROVED') => ({
  id,
  authorId,
  commitId,
  state,
});
const observation = (
  headSha: string,
  reviews: StaleReviewRecheckObservation['reviews'],
  complete = true,
): StaleReviewRecheckObservation => ({
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  appBotId,
  headSha,
  complete,
  reviews,
});

const returningReviews = [
  review(101, appBotId, headA), // An undismissed verdict from the earlier visit to A.
  review(102, appBotId, headB, 'CHANGES_REQUESTED'), // Published while the head was B.
  review(103, appBotId, olderHead, 'DISMISSED'), // Already dismissed.
  review(104, 20, headB, 'CHANGES_REQUESTED'), // Human review.
  review(105, appBotId, headB), // No publication receipt.
  review(106, appBotId, headB, 'CHANGES_REQUESTED'), // Another B-era publication.
];
const currentReceipts = [101, 102, 103, 104, 106];

describe('stale verdicts when a head returns to an earlier commit', () => {
  it('does not apply a B selection to A and replans against current receipts on return', async () => {
    const selectedOnB = planStaleReviewDismissals({
      headSha: headB,
      appBotId,
      publishedReviewIds: currentReceipts,
      reviews: returningReviews,
    });
    expect(selectedOnB).toEqual([101]);

    const returnedHeadRecheck = await recheckStaleReviewDismissals({
      binding: binding(headA),
      selectedReviewIds: selectedOnB,
      read: async () => observation(headA, returningReviews),
    });
    expect(returnedHeadRecheck).toEqual({ status: 'ready', reviewIds: [] });

    const selectedOnA = planStaleReviewDismissals({
      headSha: headA,
      appBotId,
      publishedReviewIds: currentReceipts,
      reviews: returningReviews,
    });
    expect(selectedOnA).toEqual([102, 106]);
    const recheckedOnA = await recheckStaleReviewDismissals({
      binding: binding(headA),
      selectedReviewIds: selectedOnA,
      read: async () => observation(headA, returningReviews),
    });
    expect(recheckedOnA).toEqual({ status: 'ready', reviewIds: [102, 106] });
  });

  it('recheck only narrows a fresh plan as reviews disappear or change state', async () => {
    const freshPlan = planStaleReviewDismissals({
      headSha: headA,
      appBotId,
      publishedReviewIds: currentReceipts,
      reviews: returningReviews,
    });
    expect(freshPlan).toEqual([102, 106]);

    const changedReviews = returningReviews
      .filter((item) => item.id !== 106)
      .map((item) => (item.id === 102 ? { ...item, state: 'DISMISSED' } : item));
    const result = await recheckStaleReviewDismissals({
      binding: binding(headA),
      selectedReviewIds: freshPlan,
      read: async () => observation(headA, changedReviews),
    });
    expect(result).toEqual({ status: 'ready', reviewIds: [] });
    if (result.status === 'ready') {
      expect(result.reviewIds.every((id) => freshPlan.includes(id))).toBe(true);
    }
  });

  it('keeps the same eligible set for shuffled inventories and replans on incomplete reads', async () => {
    const shuffled = [...returningReviews].reverse();
    const planned = planStaleReviewDismissals({
      headSha: headA,
      appBotId,
      publishedReviewIds: currentReceipts,
      reviews: shuffled,
    });
    expect(planned).toEqual([106, 102]);

    const shuffledResult = await recheckStaleReviewDismissals({
      binding: binding(headA),
      selectedReviewIds: planned,
      read: async () =>
        observation(
          headA,
          [...shuffled].sort((left, right) => left.id - right.id),
        ),
    });
    expect(shuffledResult.status).toBe('ready');
    if (shuffledResult.status === 'ready') {
      expect([...shuffledResult.reviewIds].sort((left, right) => left - right)).toEqual([102, 106]);
    }

    const incomplete = await recheckStaleReviewDismissals({
      binding: binding(headA),
      selectedReviewIds: planned,
      read: async () => observation(headA, shuffled, false),
    });
    expect(incomplete).toEqual({ status: 'replan', reason: 'uncertain_inventory', reviewIds: [] });
  });
});
