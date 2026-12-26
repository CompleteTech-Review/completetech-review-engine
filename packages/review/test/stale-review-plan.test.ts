import { describe, expect, it } from 'vitest';
import { planStaleReviewDismissals } from '../src/stale-review-plan.js';

const head = 'a'.repeat(40);
const old = 'b'.repeat(40);
const review = (id: number, authorId: number, commitId: string, state: string) => ({
  id,
  authorId,
  commitId,
  state,
});

describe('stale review dismissal plan', () => {
  it.each(['APPROVED', 'CHANGES_REQUESTED'])('selects a previous %s after a new head', (state) => {
    const previous = review(1, 10, old, state);
    const current = review(2, 10, head, state);
    const snapshot = {
      appBotId: 10,
      publishedReviewIds: [1, 2, 3, 4],
      reviews: [previous, current, review(3, 11, old, state), review(4, 10, old, 'COMMENTED')],
    };

    expect(planStaleReviewDismissals({ ...snapshot, headSha: old })).toEqual([2]);
    expect(planStaleReviewDismissals({ ...snapshot, headSha: head })).toEqual([1]);
    expect(
      planStaleReviewDismissals({
        ...snapshot,
        headSha: head,
        reviews: [{ ...previous, state: 'DISMISSED' }, ...snapshot.reviews.slice(1)],
      }),
    ).toEqual([]);
  });

  it('selects only recorded app verdicts on an older head', () => {
    expect(
      planStaleReviewDismissals({
        headSha: head,
        appBotId: 10,
        publishedReviewIds: [1, 2, 3, 4, 5, 6],
        reviews: [
          review(1, 10, old, 'APPROVED'),
          review(2, 10, old, 'CHANGES_REQUESTED'),
          review(3, 10, head, 'APPROVED'),
          review(4, 11, old, 'APPROVED'),
          review(5, 10, old, 'COMMENTED'),
          review(6, 10, old, 'DISMISSED'),
          review(7, 10, old, 'APPROVED'),
        ],
      }),
    ).toEqual([1, 2]);
  });

  it('rejects invalid or ambiguous input instead of returning a partial plan', () => {
    const base = {
      headSha: head,
      appBotId: 10,
      publishedReviewIds: [1],
      reviews: [review(1, 10, old, 'APPROVED')],
    };
    for (const input of [
      { ...base, headSha: 'bad' },
      { ...base, appBotId: 0 },
      { ...base, publishedReviewIds: [1, 1] },
      { ...base, reviews: [base.reviews[0]!, base.reviews[0]!] },
      { ...base, reviews: [review(1, 10, 'bad', 'APPROVED')] },
      { ...base, reviews: [review(1, 10, old, 'UNKNOWN')] },
    ])
      expect(() => planStaleReviewDismissals(input)).toThrow();
  });

  it('replans against each observed head and excludes dismissed verdicts on retry', () => {
    const later = 'c'.repeat(40);
    const snapshot = {
      appBotId: 10,
      publishedReviewIds: [1, 2],
      reviews: [review(1, 10, old, 'APPROVED'), review(2, 10, head, 'CHANGES_REQUESTED')],
    };
    expect(planStaleReviewDismissals({ ...snapshot, headSha: head.toUpperCase() })).toEqual([1]);
    expect(planStaleReviewDismissals({ ...snapshot, headSha: later })).toEqual([1, 2]);
    expect(
      planStaleReviewDismissals({
        ...snapshot,
        headSha: later,
        reviews: [review(1, 10, old, 'DISMISSED'), snapshot.reviews[1]!],
      }),
    ).toEqual([2]);
  });
});
