import { describe, expect, it } from 'vitest';
import {
  mapCommentReactions,
  mapGitHubFeedbackDelivery,
  type GitHubFeedbackDelivery,
  type PublishedFindingIndex,
} from '@ctr/github-app/feedback-signals';
import {
  detectFeedbackAcceptanceDrops,
  type FeedbackAlertFinding,
  type FeedbackAlertRun,
} from '../src/feedback-alerts.js';
import { scoreFeedbackPrecisionSeries } from '../src/feedback-precision.js';

const tenantId = 'tenant-synthetic';
const runId = 'run-synthetic';
const beforeAt = '2026-11-03T12:00:00Z';
const afterAt = '2026-11-03T13:00:00Z';
const human = { login: 'reviewer', id: 7, type: 'User' };
const bot = { login: 'automation[bot]', id: 8, type: 'Bot' };
const eligibleReactors = new Set([7]);

function delivery(action: string, deliveryId: string, receivedAt: string): GitHubFeedbackDelivery {
  return {
    event: 'pull_request_review_thread',
    deliveryId,
    receivedAt,
    payload: { action, sender: human, thread: { comments: [{ id: 101 }] } },
  };
}

function reaction(id: number, content: string, user: object, createdAt: string) {
  return { id, content, user, created_at: createdAt };
}

function finding(findingId: string, agentId: string, model: string): FeedbackAlertFinding {
  return {
    tenantId,
    findingId,
    reviewRunId: runId,
    agentId,
    modelProvenance: {
      reviewRunId: runId,
      provider: 'synthetic-provider',
      model,
      modelRevision: 'revision-1',
    },
  };
}

describe('mapped feedback to acceptance drop replay', () => {
  it('maps scoped GitHub feedback through both observations deterministically', () => {
    const decliningIndex: PublishedFindingIndex = {
      comments: new Map([
        [101, { findingId: 'a-1', reviewRunId: runId }],
        [102, { findingId: 'a-2', reviewRunId: runId }],
        [103, { findingId: 'a-3', reviewRunId: runId }],
      ]),
      reviews: new Map([[900, [{ findingId: 'a-3', reviewRunId: runId }]]]),
    };
    // This index represents a separate scoped publication. Comment 101 is reused safely.
    const steadyIndex: PublishedFindingIndex = {
      comments: new Map([
        [101, { findingId: 'b-1', reviewRunId: runId }],
        [104, { findingId: 'b-2', reviewRunId: runId }],
      ]),
      reviews: new Map(),
    };

    const firstResolve = mapGitHubFeedbackDelivery(
      delivery('resolved', 'resolve-a1', '2026-11-03T11:00:00Z'),
      decliningIndex,
    );
    const resolutionA2 = mapGitHubFeedbackDelivery(
      delivery('resolved', 'resolve-a2', '2026-11-03T11:05:00Z'),
      {
        ...decliningIndex,
        comments: new Map([
          ...decliningIndex.comments,
          [101, { findingId: 'a-2', reviewRunId: runId }],
        ]),
      },
    );
    const resolutionA3 = mapGitHubFeedbackDelivery(
      delivery('resolved', 'resolve-a3', '2026-11-03T11:10:00Z'),
      {
        ...decliningIndex,
        comments: new Map([
          ...decliningIndex.comments,
          [101, { findingId: 'a-3', reviewRunId: runId }],
        ]),
      },
    );
    const reopen = mapGitHubFeedbackDelivery(
      delivery('unresolved', 'reopen-a1', '2026-11-03T12:30:00Z'),
      decliningIndex,
    );
    const eligibleDownvote = mapCommentReactions(
      102,
      [
        reaction(1, '-1', human, '2026-11-03T12:20:00Z'),
        reaction(2, '-1', bot, '2026-11-03T12:21:00Z'),
      ],
      decliningIndex,
      eligibleReactors,
    );
    const steadyVotes = [
      ...mapCommentReactions(
        101,
        [reaction(3, '+1', human, '2026-11-03T11:15:00Z')],
        steadyIndex,
        eligibleReactors,
      ),
      ...mapCommentReactions(
        104,
        [reaction(4, '+1', human, '2026-11-03T11:20:00Z')],
        steadyIndex,
        eligibleReactors,
      ),
    ];
    const override = mapGitHubFeedbackDelivery(
      {
        event: 'pull_request_review',
        deliveryId: 'dismiss-a3',
        receivedAt: '2026-11-03T12:40:00Z',
        payload: { action: 'dismissed', sender: human, review: { id: 900 } },
      },
      decliningIndex,
    );
    const laterReceiptReplay = mapGitHubFeedbackDelivery(
      delivery('resolved', 'resolve-a1', '2026-11-03T12:50:00Z'),
      decliningIndex,
    );

    expect(firstResolve[0]?.findingId).toBe('a-1');
    expect(eligibleDownvote.map((signal) => signal.findingId)).toEqual(['a-2']);
    expect(override.map((signal) => [signal.findingId, signal.kind])).toEqual([
      ['a-3', 'override'],
    ]);
    expect(steadyVotes.map((signal) => signal.findingId)).toEqual(['b-1', 'b-2']);

    const findings = [
      finding('a-1', 'agent-a', 'model-a'),
      finding('a-2', 'agent-a', 'model-a'),
      finding('a-3', 'agent-a', 'model-a'),
      finding('a-4', 'agent-a', 'model-a'),
      finding('a-5', 'agent-a', 'model-a'),
      finding('b-1', 'agent-b', 'model-b'),
      finding('b-2', 'agent-b', 'model-b'),
    ];
    const runs: FeedbackAlertRun[] = [{ tenantId, reviewRunId: runId, preset: 'synthetic-preset' }];
    const signals = [
      ...firstResolve,
      ...resolutionA2,
      ...resolutionA3,
      ...reopen,
      ...eligibleDownvote,
      ...steadyVotes,
      ...override,
      ...laterReceiptReplay,
    ];
    const request = {
      tenantId,
      findings,
      signals,
      runs,
      boundaries: [beforeAt, afterAt] as [string, string],
      options: { tolerance: 0.3, minimumDecisions: 2 },
    };
    const result = detectFeedbackAcceptanceDrops(request);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      previous: {
        agentId: 'agent-a',
        model: 'model-a',
        accepted: 3,
        rejected: 0,
        undetermined: 2,
        precision: 1,
      },
      current: {
        agentId: 'agent-a',
        model: 'model-a',
        accepted: 1,
        rejected: 1,
        undetermined: 3,
        precision: 0.5,
      },
      drop: 0.5,
      findingIds: ['a-1', 'a-2'],
    });
    expect(result.candidates.some((candidate) => candidate.current.agentId === 'agent-b')).toBe(
      false,
    );
    const allGroups = scoreFeedbackPrecisionSeries(findings, signals, runs, [beforeAt, afterAt]);
    expect(allGroups.filter((point) => point.agentId === 'agent-b')).toMatchObject([
      { accepted: 2, rejected: 0, undetermined: 0, precision: 1 },
      { accepted: 2, rejected: 0, undetermined: 0, precision: 1 },
    ]);

    const replayed = detectFeedbackAcceptanceDrops({
      ...request,
      signals: [...signals].reverse(),
      boundaries: [afterAt, beforeAt],
    });
    expect(replayed).toEqual(result);

    const atTolerance = detectFeedbackAcceptanceDrops({
      ...request,
      options: { tolerance: 0.5, minimumDecisions: 2 },
    });
    expect(atTolerance.candidates).toEqual([]);
  });
});
