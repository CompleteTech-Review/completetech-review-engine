import { describe, expect, it } from 'vitest';
import { completeReview, prepareReview, reviewIdentity } from '../src/activities.js';

const input = {
  tenantId: 'tenant-1',
  repository: 'CompleteTech-Review/example',
  pullRequestNumber: 42,
  headSha: 'b'.repeat(40),
};

describe('review activities', () => {
  it('derives a stable review identity for a head SHA', () => {
    expect(reviewIdentity(input)).toBe(
      reviewIdentity({ ...input, repository: input.repository.toUpperCase() }),
    );
    expect(reviewIdentity(input)).toHaveLength(32);
  });

  it('changes identity when the head changes', () => {
    expect(reviewIdentity(input)).not.toBe(reviewIdentity({ ...input, headSha: 'c'.repeat(40) }));
  });

  it('completes a prepared review', async () => {
    const prepared = await prepareReview(input);
    expect(prepared.reviewId).toBe(reviewIdentity(input));
    expect(await completeReview(prepared)).toEqual({
      reviewId: prepared.reviewId,
      headSha: input.headSha,
      status: 'completed',
    });
  });
});
