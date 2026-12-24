import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { composeConsolidatedReview, MockReviewPublisher, runMockReview } from '../src/index.js';

it('persists one updated mock review for repeated publishes of a run', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'review-key-'));
  try {
    const result = await runMockReview({
      tenantId: 'fixture-tenant',
      repository: 'fictional/widgets',
      pullRequestNumber: 7,
      headSha: 'b'.repeat(40),
      files: [],
    });
    const payload = composeConsolidatedReview(result);
    const retry = { ...payload, review: { ...payload.review, body: 'Updated synthetic review' } };
    new MockReviewPublisher(directory).publish(payload);
    new MockReviewPublisher(directory).publish(retry);
    const persisted = new MockReviewPublisher(directory).read(
      payload.repository,
      payload.pullRequestNumber,
      payload.summary.reviewKey,
    );
    expect(persisted.reviewKey).toBe(payload.summary.reviewKey);
    expect(persisted.review.body).toBe('Updated synthetic review');
    expect(readdirSync(directory)).toHaveLength(1);
    new MockReviewPublisher(directory).publish({ ...payload, pullRequestNumber: 8 });
    expect(readdirSync(directory)).toHaveLength(2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('uses one review record across repository casing changes on retry', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'review-casing-'));
  try {
    const run = async (repository: string) =>
      composeConsolidatedReview(
        await runMockReview({
          tenantId: 'fixture-tenant',
          repository,
          pullRequestNumber: 7,
          headSha: 'b'.repeat(40),
          files: [],
        }),
      );
    const original = await run('Fictional/Widgets');
    const retry = await run('fictional/widgets');
    expect(retry.summary.reviewKey).toBe(original.summary.reviewKey);
    new MockReviewPublisher(directory).publish(original);
    const latest = new MockReviewPublisher(directory).publish({
      ...retry,
      review: { ...retry.review, body: 'Retried with a different spelling' },
    });
    const reader = new MockReviewPublisher(directory);
    expect(readdirSync(directory)).toHaveLength(1);
    for (const name of [original.repository, retry.repository, 'FICTIONAL/widgets']) {
      expect(reader.read(name, retry.pullRequestNumber, retry.summary.reviewKey)).toEqual(latest);
    }
    new MockReviewPublisher(directory).publish({ ...retry, repository: 'other/widgets' });
    expect(readdirSync(directory)).toHaveLength(2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
