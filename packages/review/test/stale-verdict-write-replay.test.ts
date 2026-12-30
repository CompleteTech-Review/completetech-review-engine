import { describe, expect, it } from 'vitest';
import { planStaleReviewDismissals } from '../src/stale-review-plan.js';
import {
  recheckStaleReviewDismissals,
  type AuthorizedStaleReviewBinding,
  type StaleReviewRecheckObservation,
} from '../src/stale-review-recheck.js';

const firstHead = 'a'.repeat(40);
const secondHead = 'c'.repeat(40);
const oldHead = 'b'.repeat(40);
const appBotId = 10;
const binding = (expectedHeadSha = firstHead): AuthorizedStaleReviewBinding => ({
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
const inventory = (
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

describe('stale verdict write replay', () => {
  it('rechecks inventory before every write and requires replanning after a head transition', async () => {
    let currentHead = firstHead;
    const reviews = [
      review(101, appBotId, oldHead),
      review(102, appBotId, oldHead, 'CHANGES_REQUESTED'),
      review(201, 20, oldHead, 'CHANGES_REQUESTED'),
    ];
    const receipts = [101, 102];
    const selected = planStaleReviewDismissals({
      headSha: firstHead,
      appBotId,
      publishedReviewIds: receipts,
      reviews,
    });
    const recorded: number[] = [];
    const recordDismissal = (id: number) => {
      recorded.push(id);
      if (recorded.length === 1) currentHead = secondHead;
    };

    expect(selected).toEqual([101, 102]);
    for (const id of selected) {
      const result = await recheckStaleReviewDismissals({
        binding: binding(),
        selectedReviewIds: [id],
        read: async () => inventory(currentHead, reviews),
      });
      if (result.status === 'ready') {
        for (const eligibleId of result.reviewIds) recordDismissal(eligibleId);
      } else {
        expect(result).toEqual({ status: 'replan', reason: 'head_changed', reviewIds: [] });
      }
    }
    expect(recorded).toEqual([101]);
  });

  it('replay omits an already dismissed verdict, a human verdict, and a current-head verdict', async () => {
    const replayHead = secondHead;
    const reviews = [
      review(101, appBotId, oldHead, 'DISMISSED'),
      review(102, appBotId, oldHead, 'CHANGES_REQUESTED'),
      review(201, 20, oldHead, 'CHANGES_REQUESTED'),
      review(103, appBotId, replayHead, 'APPROVED'),
    ];
    const receipts = [101, 102, 103];
    const selected = planStaleReviewDismissals({
      headSha: replayHead,
      appBotId,
      publishedReviewIds: receipts,
      reviews,
    });
    const recorded: number[] = [];
    const recordDismissal = (id: number) => recorded.push(id);

    expect(selected).toEqual([102]);
    for (const id of selected) {
      const result = await recheckStaleReviewDismissals({
        binding: binding(replayHead),
        selectedReviewIds: [id],
        read: async () => inventory(replayHead, reviews),
      });
      expect(result).toEqual({ status: 'ready', reviewIds: [102] });
      if (result.status === 'ready') {
        for (const eligibleId of result.reviewIds) recordDismissal(eligibleId);
      }
    }
    expect(recorded).toEqual([102]);

    const incomplete = await recheckStaleReviewDismissals({
      binding: binding(replayHead),
      selectedReviewIds: [102],
      read: async () => inventory(replayHead, reviews, false),
    });
    expect(incomplete).toEqual({ status: 'replan', reason: 'uncertain_inventory', reviewIds: [] });
    expect(recorded).toEqual([102]);
  });
});
