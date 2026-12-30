import { describe, expect, it } from 'vitest';
import { executeScopedOfflineLargePrReview } from '../src/large-pr-trigger-scope.js';

const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const snapshot = {
  tenantId: 'tenant-a',
  repository: 'org/repo',
  pullRequestNumber: 1,
  headSha,
  files: [{ filename: 'src/a.ts', additions: 7, deletions: 4, content: 'const x = 1;' }],
};
const review = {
  tenantId: snapshot.tenantId,
  repository: snapshot.repository,
  pullRequestNumber: snapshot.pullRequestNumber,
  headSha,
};
const trigger = { ...review, authorized: true };

describe('scoped offline large PR trigger', () => {
  it('keeps two PRs sharing a head independently scoped', async () => {
    const secondPrSnapshot = { ...snapshot, pullRequestNumber: 2 };
    const secondPrReview = { ...review, pullRequestNumber: 2 };
    const result = await executeScopedOfflineLargePrReview(secondPrSnapshot, secondPrReview, 10, {
      ...trigger,
      pullRequestNumber: 2,
    });
    await expect(executeScopedOfflineLargePrReview(snapshot, secondPrReview, 10)).rejects.toThrow(
      'Snapshot scope mismatch',
    );
    const crossPrObservation = await executeScopedOfflineLargePrReview(snapshot, review, 10, {
      ...trigger,
      pullRequestNumber: 2,
    });
    expect(result.mode).toBe('full');
    expect(crossPrObservation.mode).toBe('summary-only');
  });

  it.each([
    ['tenant', { tenantId: 'tenant-b' }],
    ['repository', { repository: 'fork/repo' }],
  ])('rejects a snapshot with mismatched %s scope', async (_scope, change) => {
    await expect(
      executeScopedOfflineLargePrReview({ ...snapshot, ...change }, review, 10, trigger),
    ).rejects.toThrow('Snapshot scope mismatch');
  });

  it.each([
    ['tenant', { tenantId: 'tenant-b' }],
    ['repository', { repository: 'fork/repo' }],
  ])('does not accept a cross-%s trigger observation', async (_scope, change) => {
    const result = await executeScopedOfflineLargePrReview(snapshot, review, 10, {
      ...trigger,
      ...change,
    });
    expect(result.mode).toBe('summary-only');
  });

  it('does not accept an observation for a changed head', async () => {
    const result = await executeScopedOfflineLargePrReview(snapshot, review, 10, {
      ...trigger,
      headSha: otherHeadSha,
    });
    expect(result.mode).toBe('summary-only');
  });

  it('runs full review on an exact authorized explicit trigger', async () => {
    const result = await executeScopedOfflineLargePrReview(snapshot, review, 10, trigger);
    expect(result.mode).toBe('full');
    if (result.mode === 'full') {
      expect(result.review.tenantId).toBe(review.tenantId);
      expect(result.review.repository).toBe(review.repository);
      expect(result.review.pullRequestNumber).toBe(review.pullRequestNumber);
      expect(result.review.headSha).toBe(headSha);
    }
  });

  it('runs full review at the exact threshold without a trigger', async () => {
    const result = await executeScopedOfflineLargePrReview(snapshot, review, 11);
    expect(result.mode).toBe('full');
  });

  it('keeps an oversized result incomplete when the trigger is unauthorized or absent', async () => {
    const unauthorized = await executeScopedOfflineLargePrReview(snapshot, review, 10, {
      ...trigger,
      authorized: false,
    });
    const unavailable = await executeScopedOfflineLargePrReview(snapshot, review, 10);
    expect(unauthorized).toMatchObject({ mode: 'summary-only', requiredReview: 'incomplete' });
    expect(unavailable).toMatchObject({ mode: 'summary-only', requiredReview: 'incomplete' });
  });

  it('keeps an authorized oversized review incomplete when snapshot contents are missing', async () => {
    const result = await executeScopedOfflineLargePrReview(
      { ...snapshot, files: [{ ...snapshot.files[0]!, content: null }] },
      review,
      10,
    );
    expect(result).toMatchObject({ mode: 'summary-only', requiredReview: 'incomplete' });
  });
});
