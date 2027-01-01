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
import type { HistoricalResult } from '../src/result-history.js';
import {
  readBoundResultHistory,
  type BoundResultHistorySnapshot,
  type ResultHistoryBinding,
} from '../src/result-history-reader.js';

const TENANT_ID = 'fixture-tenant';
const REPOSITORY = 'fictional/widgets';
const REPOSITORY_ID = 42;
const PULL_REQUEST_NUMBER = 7;
const FIRST_HEAD_SHA = 'a'.repeat(40);
const SECOND_HEAD_SHA = 'b'.repeat(40);
const APP_BOT_ID = 10;
const HUMAN_AUTHOR_ID = 25;
const OTHER_APP_BOT_ID = 99;
const REQUIRED_AGENTS = ['security', 'logic'] as const;

const BINDING: ResultHistoryBinding = {
  tenantId: TENANT_ID,
  repositoryId: REPOSITORY_ID,
  pullRequestNumber: PULL_REQUEST_NUMBER,
};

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

function readHistory(
  expectedHeadSha: string,
  getCurrentHead: () => string,
  results: readonly HistoricalResult[],
  overrides: Partial<BoundResultHistorySnapshot> = {},
) {
  return readBoundResultHistory({
    binding: BINDING,
    expectedHeadSha,
    requiredAgents: REQUIRED_AGENTS,
    getCurrentHead,
    readFixture: async (receivedBinding) => ({
      binding: overrides.binding ?? receivedBinding,
      complete: overrides.complete ?? true,
      results: overrides.results ?? [...results],
    }),
  });
}

describe('push comment and bound history replay (local regression)', () => {
  it('joins dry-run COMMENT publication with bound history across a push and delayed replay', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'push-comment-history-replay-'));
    try {
      let currentHead = FIRST_HEAD_SHA;
      const getCurrentHead = () => currentHead;
      const results: HistoricalResult[] = [];

      // Phase 1: publish a blocking first head.
      const first = await renderCommentForHead(FIRST_HEAD_SHA);
      expect(first.payload.dryRun).toBe(true);
      expect(first.payload.writes).toEqual([]);
      expect(first.payload.review.event).toBe('COMMENT');
      expect(first.payload.review.commit_id).toBe(FIRST_HEAD_SHA);
      expect(first.payload.summary.reviewKey).toBe(`run:${first.result.runId}`);

      const firstPublished = new MockReviewPublisher(directory).publish(first.payload);
      expect(readdirSync(directory)).toHaveLength(1);

      const firstSecurityBlocker: HistoricalResult = {
        id: 'h1-security-blocking',
        agentId: 'security',
        headSha: FIRST_HEAD_SHA,
        outcome: 'blocking',
      };
      const firstLogicClean: HistoricalResult = {
        id: 'h1-logic-clean',
        agentId: 'logic',
        headSha: FIRST_HEAD_SHA,
        outcome: 'non_blocking',
      };
      results.push(firstSecurityBlocker, firstLogicClean);

      const atFirstHead = await readHistory(FIRST_HEAD_SHA, getCurrentHead, results);
      expect(atFirstHead).toEqual({
        status: 'available',
        conclusion: 'blocking',
        history: [
          { ...firstSecurityBlocker, stale: false },
          { ...firstLogicClean, stale: false },
        ],
      });
      expect(
        new MockReviewPublisher(directory).read(
          REPOSITORY,
          PULL_REQUEST_NUMBER,
          first.payload.summary.reviewKey,
        ),
      ).toEqual(firstPublished);

      // Phase 2: push a second head and publish while its required results are incomplete.
      currentHead = SECOND_HEAD_SHA;
      await expect(readHistory(FIRST_HEAD_SHA, getCurrentHead, results)).resolves.toEqual({
        status: 'unavailable',
        reason: 'changed_head',
      });

      const second = await renderCommentForHead(SECOND_HEAD_SHA);
      expect(second.payload.dryRun).toBe(true);
      expect(second.payload.writes).toEqual([]);
      expect(second.payload.review.event).toBe('COMMENT');
      expect(second.payload.review.commit_id).toBe(SECOND_HEAD_SHA);
      expect(second.payload.summary.reviewKey).toBe(`run:${second.result.runId}`);
      expect(second.payload.summary.reviewKey).not.toBe(first.payload.summary.reviewKey);

      const secondPublished = new MockReviewPublisher(directory).publish(second.payload);
      expect(readdirSync(directory)).toHaveLength(2);

      const secondSecurityClean: HistoricalResult = {
        id: 'h2-security-clean',
        agentId: 'security',
        headSha: SECOND_HEAD_SHA,
        outcome: 'non_blocking',
      };
      results.push(secondSecurityClean);

      const whileIncomplete = await readHistory(SECOND_HEAD_SHA, getCurrentHead, results);
      expect(whileIncomplete).toEqual({
        status: 'available',
        conclusion: 'incomplete',
        history: [
          { ...firstSecurityBlocker, stale: true },
          { ...firstLogicClean, stale: true },
          { ...secondSecurityClean, stale: false },
        ],
      });

      const reader = new MockReviewPublisher(directory);
      expect(reader.read(REPOSITORY, PULL_REQUEST_NUMBER, first.payload.summary.reviewKey)).toEqual(
        firstPublished,
      );
      expect(
        reader.read(REPOSITORY, PULL_REQUEST_NUMBER, second.payload.summary.reviewKey),
      ).toEqual(secondPublished);

      // Phase 3: finish the replacement head's required results.
      const secondLogicClean: HistoricalResult = {
        id: 'h2-logic-clean',
        agentId: 'logic',
        headSha: SECOND_HEAD_SHA,
        outcome: 'non_blocking',
      };
      results.push(secondLogicClean);

      const afterCompletion = await readHistory(SECOND_HEAD_SHA, getCurrentHead, results);
      expect(afterCompletion).toEqual({
        status: 'available',
        conclusion: 'non_blocking',
        history: [
          { ...firstSecurityBlocker, stale: true },
          { ...firstLogicClean, stale: true },
          { ...secondSecurityClean, stale: false },
          { ...secondLogicClean, stale: false },
        ],
      });

      // Phase 4: deliver a delayed duplicate of the first publication and a late stale result.
      const replayedFirst = new MockReviewPublisher(directory).publish(first.payload);
      expect(replayedFirst).toEqual(firstPublished);
      expect(readdirSync(directory)).toHaveLength(2);

      const afterReplayReader = new MockReviewPublisher(directory);
      expect(
        afterReplayReader.read(REPOSITORY, PULL_REQUEST_NUMBER, first.payload.summary.reviewKey),
      ).toEqual(firstPublished);
      expect(
        afterReplayReader.read(REPOSITORY, PULL_REQUEST_NUMBER, second.payload.summary.reviewKey),
      ).toEqual(secondPublished);

      const lateFirstHeadBlocker: HistoricalResult = {
        id: 'h1-docs-late-blocking',
        agentId: 'docs',
        headSha: FIRST_HEAD_SHA,
        outcome: 'blocking',
      };
      results.push(lateFirstHeadBlocker);

      const afterReplay = await readHistory(SECOND_HEAD_SHA, getCurrentHead, results);
      expect(afterReplay).toEqual({
        status: 'available',
        conclusion: 'non_blocking',
        history: [
          { ...firstSecurityBlocker, stale: true },
          { ...firstLogicClean, stale: true },
          { ...secondSecurityClean, stale: false },
          { ...secondLogicClean, stale: false },
          { ...lateFirstHeadBlocker, stale: true },
        ],
      });

      // Phase 5: stale selection inventory excludes comments, human reviews, and other apps.
      const firstCommentId = 101;
      const secondCommentId = 102;
      const staleAppVerdictId = 103;
      const humanVerdictId = 104;
      const otherAppVerdictId = 105;
      const inventory = {
        headSha: SECOND_HEAD_SHA,
        appBotId: APP_BOT_ID,
        // Include human and other-app IDs as receipts to confirm author filtering excludes them.
        publishedReviewIds: [
          firstCommentId,
          secondCommentId,
          staleAppVerdictId,
          humanVerdictId,
          otherAppVerdictId,
        ],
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
            state: 'CHANGES_REQUESTED',
          },
          {
            id: humanVerdictId,
            authorId: HUMAN_AUTHOR_ID,
            commitId: FIRST_HEAD_SHA,
            state: 'CHANGES_REQUESTED',
          },
          {
            id: otherAppVerdictId,
            authorId: OTHER_APP_BOT_ID,
            commitId: FIRST_HEAD_SHA,
            state: 'APPROVED',
          },
        ],
      };

      expect(planStaleReviewDismissals(inventory)).toEqual([staleAppVerdictId]);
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

  it('returns unavailable on partial inventory, scope mismatch, or mid-read head change without altering stored reviews', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'push-comment-history-replay-'));
    try {
      const first = await renderCommentForHead(FIRST_HEAD_SHA);
      const firstPublished = new MockReviewPublisher(directory).publish(first.payload);
      const results: HistoricalResult[] = [
        {
          id: 'h1-security-blocking',
          agentId: 'security',
          headSha: FIRST_HEAD_SHA,
          outcome: 'blocking',
        },
        {
          id: 'h1-logic-clean',
          agentId: 'logic',
          headSha: FIRST_HEAD_SHA,
          outcome: 'non_blocking',
        },
      ];

      await expect(
        readHistory(FIRST_HEAD_SHA, () => FIRST_HEAD_SHA, results, { complete: false }),
      ).resolves.toEqual({ status: 'unavailable', reason: 'partial_inventory' });

      await expect(
        readHistory(FIRST_HEAD_SHA, () => FIRST_HEAD_SHA, results, {
          binding: { ...BINDING, repositoryId: REPOSITORY_ID + 1 },
        }),
      ).resolves.toEqual({ status: 'unavailable', reason: 'scope_mismatch' });

      let head = FIRST_HEAD_SHA;
      await expect(
        readBoundResultHistory({
          binding: BINDING,
          expectedHeadSha: FIRST_HEAD_SHA,
          requiredAgents: REQUIRED_AGENTS,
          getCurrentHead: () => head,
          readFixture: async (receivedBinding) => {
            head = SECOND_HEAD_SHA;
            return { binding: receivedBinding, complete: true, results };
          },
        }),
      ).resolves.toEqual({ status: 'unavailable', reason: 'changed_head' });

      expect(readdirSync(directory)).toHaveLength(1);
      expect(
        new MockReviewPublisher(directory).read(
          REPOSITORY,
          PULL_REQUEST_NUMBER,
          first.payload.summary.reviewKey,
        ),
      ).toEqual(firstPublished);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
