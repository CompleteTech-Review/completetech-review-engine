import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MockReviewPublisher, renderDryRunPayload, runMockReview } from '../src/index.js';
import { planReviewRetry, type ReviewRetryPlanInput } from '../src/review-retry-plan.js';

const TENANT_ID = 'fixture-tenant';
const REPOSITORY = 'fictional/widgets';
const PULL_REQUEST_NUMBER = 42;
const ORIGINAL_HEAD = 'a'.repeat(40);
const REPLACEMENT_HEAD = 'b'.repeat(40);
const ORIGINAL_WRITE_KEY = `ctr:1:${'a'.repeat(64)}`;
const REPLACEMENT_WRITE_KEY = `ctr:1:${'b'.repeat(64)}`;

async function commentPayload(headSha: string, pullRequestNumber = PULL_REQUEST_NUMBER) {
  const result = await runMockReview({
    tenantId: TENANT_ID,
    repository: REPOSITORY,
    pullRequestNumber,
    headSha,
    reviewEventPolicy: 'comment_only',
    files: [],
  });
  return renderDryRunPayload(result);
}

function retryInput(
  reviewKey: string,
  writeKey: string,
  headSha: string,
  currentHeadSha: string,
  now: number,
  observation: ReviewRetryPlanInput['observation'],
): ReviewRetryPlanInput {
  return {
    reviewKey,
    writeKey,
    headSha,
    currentHeadSha,
    authorized: true,
    now,
    observation,
  };
}

describe('late comment retry after a head transition', () => {
  it('blocks stale absence, returns late acceptance, and dispatches eligible current-head work', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'late-comment-retry-'));
    try {
      const publisher = new MockReviewPublisher(directory);
      const original = await commentPayload(ORIGINAL_HEAD);
      const originalReviewKey = original.summary.reviewKey;
      expect(original.review.event).toBe('COMMENT');
      expect(original.review.commit_id).toBe(ORIGINAL_HEAD);
      expect(original.writes).toEqual([]);

      const initial = planReviewRetry(
        retryInput(originalReviewKey, ORIGINAL_WRITE_KEY, ORIGINAL_HEAD, ORIGINAL_HEAD, 10, {
          kind: 'absent',
          reviewKey: originalReviewKey,
          writeKey: ORIGINAL_WRITE_KEY,
          retryAfter: 10,
        }),
      );
      expect(initial).toMatchObject({ action: 'retry', dispatch: true });
      if (!initial.dispatch) throw new Error('Expected initial dispatch');
      const uncertainRecord = publisher.publish(original);
      expect(uncertainRecord.review.commit_id).toBe(ORIGINAL_HEAD);
      // The write was dispatched, but its outcome is now unknown to the caller.
      const unknown = planReviewRetry(
        retryInput(originalReviewKey, ORIGINAL_WRITE_KEY, ORIGINAL_HEAD, ORIGINAL_HEAD, 11, {
          kind: 'unknown',
          reviewKey: originalReviewKey,
          writeKey: ORIGINAL_WRITE_KEY,
        }),
      );
      expect(unknown).toEqual({ action: 'defer', dispatch: false, reason: 'uncertain' });

      const replacement = await commentPayload(REPLACEMENT_HEAD);
      const replacementRecord = publisher.publish(replacement);
      expect(replacementRecord.review.event).toBe('COMMENT');
      expect(replacementRecord.review.commit_id).toBe(REPLACEMENT_HEAD);

      expect(() =>
        planReviewRetry(
          retryInput(originalReviewKey, ORIGINAL_WRITE_KEY, ORIGINAL_HEAD, REPLACEMENT_HEAD, 30, {
            kind: 'absent',
            reviewKey: originalReviewKey,
            writeKey: ORIGINAL_WRITE_KEY,
            retryAfter: 20,
          }),
        ),
      ).toThrow(/Stale head/);

      const lateAccepted = planReviewRetry(
        retryInput(originalReviewKey, ORIGINAL_WRITE_KEY, ORIGINAL_HEAD, REPLACEMENT_HEAD, 31, {
          kind: 'accepted',
          reviewKey: originalReviewKey,
          writeKey: ORIGINAL_WRITE_KEY,
          reviewId: 501,
          headSha: ORIGINAL_HEAD,
          bodyDigest: 'sha256:original-comment',
        }),
      );
      expect(lateAccepted).toEqual({
        action: 'return-receipt',
        dispatch: false,
        receipt: {
          reviewKey: originalReviewKey,
          writeKey: ORIGINAL_WRITE_KEY,
          state: 'completed',
          reviewId: 501,
          headSha: ORIGINAL_HEAD,
          bodyDigest: 'sha256:original-comment',
        },
      });

      const current = await commentPayload(REPLACEMENT_HEAD, PULL_REQUEST_NUMBER + 1);
      const eligible = planReviewRetry(
        retryInput(
          current.summary.reviewKey,
          REPLACEMENT_WRITE_KEY,
          REPLACEMENT_HEAD,
          REPLACEMENT_HEAD,
          40,
          {
            kind: 'absent',
            reviewKey: current.summary.reviewKey,
            writeKey: REPLACEMENT_WRITE_KEY,
            retryAfter: 40,
          },
        ),
      );
      expect(eligible).toMatchObject({ action: 'retry', dispatch: true });
      if (!eligible.dispatch) throw new Error('Expected eligible current-head dispatch');
      const currentRecord = publisher.publish(current);
      expect(currentRecord.review.commit_id).toBe(REPLACEMENT_HEAD);

      expect(readdirSync(directory)).toHaveLength(3);
      const reader = new MockReviewPublisher(directory);
      expect(reader.read(REPOSITORY, PULL_REQUEST_NUMBER, replacementRecord.reviewKey)).toEqual(
        replacementRecord,
      );
      expect(reader.read(REPOSITORY, PULL_REQUEST_NUMBER + 1, currentRecord.reviewKey)).toEqual(
        currentRecord,
      );
      expect(reader.read(REPOSITORY, PULL_REQUEST_NUMBER, uncertainRecord.reviewKey)).toEqual(
        uncertainRecord,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
