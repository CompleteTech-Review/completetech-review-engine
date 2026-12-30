import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MockReviewPublisher,
  planStaleReviewDismissals,
  renderDryRunPayload,
  runMockReview,
} from '../src/index.js';

const TENANT_ID = 'fixture-tenant';
const REPOSITORY = 'fictional/widgets';
const PULL_REQUEST_NUMBER = 42;
const FIRST_HEAD_SHA = 'a'.repeat(40);
const SECOND_HEAD_SHA = 'b'.repeat(40);
const APP_BOT_ID = 10;
const HUMAN_AUTHOR_ID = 25;

async function renderCommentForHead(headSha: string) {
  const result = await runMockReview({
    tenantId: TENANT_ID,
    repository: REPOSITORY,
    pullRequestNumber: PULL_REQUEST_NUMBER,
    headSha,
    reviewEventPolicy: 'comment_only',
    files: [],
  });
  return { result, payload: renderDryRunPayload(result) };
}

describe('comment head transition (local publisher regression)', () => {
  it('publishes two head-bound COMMENT reviews, replays the replacement, and preserves history', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'comment-head-transition-'));
    try {
      const first = await renderCommentForHead(FIRST_HEAD_SHA);
      expect(first.payload.dryRun).toBe(true);
      expect(first.payload.writes).toEqual([]);
      expect(first.payload.review.event).toBe('COMMENT');
      expect(first.payload.review.commit_id).toBe(FIRST_HEAD_SHA);
      expect(first.payload.summary.reviewKey).toBe(`run:${first.result.runId}`);

      const firstPublished = new MockReviewPublisher(directory).publish(first.payload);
      expect(readdirSync(directory)).toHaveLength(1);

      const second = await renderCommentForHead(SECOND_HEAD_SHA);
      expect(second.payload.dryRun).toBe(true);
      expect(second.payload.writes).toEqual([]);
      expect(second.payload.review.event).toBe('COMMENT');
      expect(second.payload.review.commit_id).toBe(SECOND_HEAD_SHA);
      expect(second.payload.summary.reviewKey).toBe(`run:${second.result.runId}`);
      expect(second.payload.summary.reviewKey).not.toBe(first.payload.summary.reviewKey);

      const secondPublished = new MockReviewPublisher(directory).publish(second.payload);
      expect(readdirSync(directory)).toHaveLength(2);

      // Replay the replacement using a fresh publisher instance over the same directory.
      const replayed = new MockReviewPublisher(directory).publish(second.payload);
      expect(replayed).toEqual(secondPublished);
      expect(readdirSync(directory)).toHaveLength(2);

      const reader = new MockReviewPublisher(directory);
      expect(reader.read(REPOSITORY, PULL_REQUEST_NUMBER, first.payload.summary.reviewKey)).toEqual(
        firstPublished,
      );
      expect(
        reader.read(REPOSITORY, PULL_REQUEST_NUMBER, second.payload.summary.reviewKey),
      ).toEqual(secondPublished);

      // Trusted fixture inventory after the head advances to SECOND_HEAD_SHA.
      // Human verdict ID is included in publishedReviewIds to confirm author filtering alone excludes it.
      const firstCommentId = 101;
      const secondCommentId = 102;
      const staleAppVerdictId = 103;
      const humanVerdictId = 104;
      const inventory = {
        headSha: SECOND_HEAD_SHA,
        appBotId: APP_BOT_ID,
        publishedReviewIds: [firstCommentId, secondCommentId, staleAppVerdictId, humanVerdictId],
        reviews: [
          {
            id: firstCommentId,
            authorId: APP_BOT_ID,
            commitId: FIRST_HEAD_SHA,
            state: 'COMMENTED',
          },
          {
            id: secondCommentId,
            authorId: APP_BOT_ID,
            commitId: SECOND_HEAD_SHA,
            state: 'COMMENTED',
          },
          {
            id: staleAppVerdictId,
            authorId: APP_BOT_ID,
            commitId: FIRST_HEAD_SHA,
            state: 'APPROVED',
          },
          {
            id: humanVerdictId,
            authorId: HUMAN_AUTHOR_ID,
            commitId: FIRST_HEAD_SHA,
            state: 'CHANGES_REQUESTED',
          },
        ],
      };

      expect(planStaleReviewDismissals(inventory)).toEqual([staleAppVerdictId]);
      // Repeated selection is stable and never selects either COMMENT or the human verdict.
      expect(planStaleReviewDismissals(inventory)).toEqual([staleAppVerdictId]);
      expect(
        planStaleReviewDismissals({
          ...inventory,
          reviews: inventory.reviews.map((review) =>
            review.id === staleAppVerdictId ? { ...review, state: 'DISMISSED' } : review,
          ),
        }),
      ).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('updates only the replacement record when a replay carries a revised body', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'comment-head-transition-'));
    try {
      const first = await renderCommentForHead(FIRST_HEAD_SHA);
      const second = await renderCommentForHead(SECOND_HEAD_SHA);
      const publisher = new MockReviewPublisher(directory);
      const firstPublished = publisher.publish(first.payload);
      publisher.publish(second.payload);

      const revised = {
        ...second.payload,
        review: { ...second.payload.review, body: 'Revised replacement COMMENT for second head' },
      };
      const revisedPublished = new MockReviewPublisher(directory).publish(revised);

      expect(readdirSync(directory)).toHaveLength(2);
      expect(revisedPublished.reviewKey).toBe(second.payload.summary.reviewKey);
      expect(revisedPublished.review.commit_id).toBe(SECOND_HEAD_SHA);
      expect(revisedPublished.review.event).toBe('COMMENT');
      expect(revisedPublished.review.body).toBe('Revised replacement COMMENT for second head');

      const reader = new MockReviewPublisher(directory);
      expect(reader.read(REPOSITORY, PULL_REQUEST_NUMBER, first.payload.summary.reviewKey)).toEqual(
        firstPublished,
      );
      expect(
        reader.read(REPOSITORY, PULL_REQUEST_NUMBER, second.payload.summary.reviewKey),
      ).toEqual(revisedPublished);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
