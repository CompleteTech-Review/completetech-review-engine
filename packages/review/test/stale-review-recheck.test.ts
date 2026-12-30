import { describe, expect, it, vi } from 'vitest';
import { recheckStaleReviewDismissals } from '../src/stale-review-recheck.js';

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
const observation = (overrides: Record<string, unknown> = {}) => ({
  installationId: binding.installationId,
  repositoryId: binding.repositoryId,
  pullRequestNumber: binding.pullRequestNumber,
  appBotId: binding.appBotId,
  headSha: binding.expectedHeadSha,
  complete: true,
  reviews: [review(1)],
  ...overrides,
});
const run = (reader: () => Promise<ReturnType<typeof observation>>, selected = [1]) =>
  recheckStaleReviewDismissals({ binding, selectedReviewIds: selected, read: reader });

describe('stale review dismissal recheck', () => {
  it('returns only selected verdicts that remain eligible in a fresh complete observation', async () => {
    const read = vi.fn(async () => observation({ reviews: [review(1), review(2)] }));
    await expect(run(read, [1])).resolves.toEqual({ status: 'ready', reviewIds: [1] });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('requires replanning when the head changes while the reader is observing', async () => {
    await expect(run(async () => observation({ headSha: 'c'.repeat(40) }))).resolves.toEqual({
      status: 'replan',
      reason: 'head_changed',
      reviewIds: [],
    });
  });

  it('excludes a verdict that has since been dismissed', async () => {
    await expect(
      run(async () => observation({ reviews: [review(1, 10, old, 'DISMISSED')] })),
    ).resolves.toEqual({
      status: 'ready',
      reviewIds: [],
    });
  });

  it('never adds a verdict that appeared outside the original selection', async () => {
    await expect(
      run(async () => observation({ reviews: [review(1), review(2)] }), [1]),
    ).resolves.toEqual({
      status: 'ready',
      reviewIds: [1],
    });
  });

  it('excludes a selected review that is now authored by someone else', async () => {
    await expect(run(async () => observation({ reviews: [review(1, 99)] }))).resolves.toEqual({
      status: 'ready',
      reviewIds: [],
    });
  });

  it('requires replanning for an incomplete or misbound inventory', async () => {
    for (const update of [
      { complete: false },
      { installationId: 99 },
      { repositoryId: 99 },
      { pullRequestNumber: 99 },
      { appBotId: 99 },
    ]) {
      await expect(run(async () => observation(update))).resolves.toMatchObject({
        status: 'replan',
        reviewIds: [],
      });
    }
  });

  it('classifies a changed head as uncertain when the inventory is incomplete or misbound', async () => {
    for (const update of [
      { repositoryId: 99, headSha: 'c'.repeat(40) },
      { installationId: 99, headSha: 'c'.repeat(40) },
      { pullRequestNumber: 99, headSha: 'c'.repeat(40) },
      { appBotId: 99, headSha: 'c'.repeat(40) },
      { complete: false, headSha: 'c'.repeat(40) },
      { reviews: undefined, headSha: 'c'.repeat(40) },
      { headSha: 'not-a-sha' },
    ]) {
      await expect(run(async () => observation(update))).resolves.toEqual({
        status: 'replan',
        reason: 'uncertain_inventory',
        reviewIds: [],
      });
    }
  });

  it('is read-only and returns the same result on a second identical read', async () => {
    const read = vi.fn(async () => observation());
    const first = await run(read);
    const second = await run(read);
    expect(first).toEqual({ status: 'ready', reviewIds: [1] });
    expect(second).toEqual(first);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('fails closed on invalid selected IDs or ambiguous observations', async () => {
    await expect(run(async () => observation(), [0])).rejects.toThrow();
    await expect(
      run(async () => observation({ reviews: [review(1), review(1)] })),
    ).resolves.toEqual({
      status: 'replan',
      reason: 'uncertain_inventory',
      reviewIds: [],
    });
  });
});
