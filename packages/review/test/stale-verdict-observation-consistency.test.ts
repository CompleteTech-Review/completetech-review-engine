import { describe, expect, it } from 'vitest';
import {
  planStaleReviewDismissals,
  type StaleReviewObservation,
} from '../src/stale-review-plan.js';
import {
  recheckStaleReviewDismissals,
  type StaleReviewRecheckObservation,
} from '../src/stale-review-recheck.js';

const head = 'a'.repeat(40);
const old = 'b'.repeat(40);
const binding = {
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  appBotId: 10,
  expectedHeadSha: head,
};
const review = (id: number, authorId = 10, commitId = old, state = 'APPROVED') => ({
  id,
  authorId,
  commitId,
  state,
});
const observation = (
  reviews: readonly StaleReviewObservation[],
  extra: Record<string, unknown> = {},
) => ({
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  appBotId: 10,
  headSha: head,
  complete: true,
  reviews,
  ...extra,
});

const recheck = (
  reviews: readonly StaleReviewObservation[],
  headReader: () => string = () => head,
) =>
  recheckStaleReviewDismissals({
    binding,
    selectedReviewIds: [1, 2],
    read: async () => ({
      ...observation(reviews),
      get headSha() {
        return headReader();
      },
    }),
  });

describe('stale verdict observation consistency', () => {
  it('captures a changing review ID once before selecting bot and human verdicts', () => {
    let reads = 0;
    const changingBot = {
      get id() {
        reads += 1;
        return reads === 1 ? 1 : 2;
      },
      authorId: 10,
      commitId: old,
      state: 'APPROVED',
    };
    const human = review(2, 99);

    expect(
      planStaleReviewDismissals({
        headSha: head,
        appBotId: 10,
        publishedReviewIds: [1, 2],
        reviews: [changingBot, human],
      }),
    ).toEqual([1]);
    expect(reads).toBe(1);
  });

  it('captures a changing fresh head once and classifies the observed changed head', async () => {
    let reads = 0;
    await expect(recheck([review(1)], () => (++reads === 1 ? old : head))).resolves.toEqual({
      status: 'replan',
      reason: 'head_changed',
      reviewIds: [],
    });
    expect(reads).toBe(1);
  });

  it('treats a throwing reader property as uncertain inventory', async () => {
    await expect(
      recheckStaleReviewDismissals({
        binding,
        selectedReviewIds: [1],
        read: async (): Promise<StaleReviewRecheckObservation> => ({
          installationId: 1,
          repositoryId: 2,
          pullRequestNumber: 3,
          appBotId: 10,
          get headSha(): string {
            throw new Error('unreadable');
          },
          complete: true,
          reviews: [review(1)],
        }),
      }),
    ).resolves.toEqual({ status: 'replan', reason: 'uncertain_inventory', reviewIds: [] });
  });

  it('treats duplicate observed IDs as uncertain inventory', async () => {
    await expect(recheck([review(1), review(1)])).resolves.toEqual({
      status: 'replan',
      reason: 'uncertain_inventory',
      reviewIds: [],
    });
  });

  it('keeps ordinary stale verdict order and leaves current-head reviews untouched', async () => {
    await expect(recheck([review(2), review(1), review(3, 10, head)], () => head)).resolves.toEqual(
      { status: 'ready', reviewIds: [2, 1] },
    );
  });
});
