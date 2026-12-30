import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  mapCommentReactions,
  mapGitHubFeedbackDelivery,
  type GitHubFeedbackDelivery,
  type PublishedFindingIndex,
} from '@ctr/github-app/feedback-signals';
import { FeedbackPrecisionError } from '../src/feedback-precision.js';
import { scoreFeedbackPrecisionPublicationCohorts } from '../src/feedback-publication-cohorts.js';

const fixture = JSON.parse(
  await readFile(
    new URL('../../../fixtures/evaluation/published-feedback-v1.json', import.meta.url),
    'utf8',
  ),
) as {
  version: number;
  runs: { reviewRunId: string; preset: string; publishedAt: string }[];
  findings: { findingId: string; reviewRunId: string; agentId: string; publishedAt: string }[];
  boundaries: string[];
  expected: {
    agentId: string;
    findings: number;
    accepted: number;
    rejected: number;
    undetermined: number;
  }[][];
};

const dev = { login: 'dev', id: 7, type: 'User' };
const index: PublishedFindingIndex = {
  // These published object ids and association shape follow webhook-feedback-precision.test.ts.
  comments: new Map([
    [101, { findingId: 'f1', reviewRunId: 'run-early' }],
    [102, { findingId: 'f2', reviewRunId: 'run-early' }],
    [103, { findingId: 'f3', reviewRunId: 'run-late' }],
    [104, { findingId: 'f4', reviewRunId: 'run-late' }],
  ]),
  reviews: new Map([
    [
      900,
      [
        { findingId: 'f1', reviewRunId: 'run-early' },
        { findingId: 'f2', reviewRunId: 'run-early' },
      ],
    ],
  ]),
};

function thread(action: string, id: string, receivedAt: string): GitHubFeedbackDelivery {
  return {
    event: 'pull_request_review_thread',
    deliveryId: id,
    receivedAt,
    payload: { action, sender: dev, thread: { comments: [{ id: 101 }] } },
  };
}

function captures() {
  const resolution = mapGitHubFeedbackDelivery(
    thread('resolved', 'resolve-f1', '2026-11-03T10:02:00Z'),
    index,
  );
  const reopen = mapGitHubFeedbackDelivery(
    thread('unresolved', 'reopen-f1', '2026-11-03T10:05:00Z'),
    index,
  );
  const down = mapCommentReactions(
    102,
    [{ id: 2, content: '-1', user: dev, created_at: '2026-11-03T10:02:00Z' }],
    index,
    new Set([7]),
  );
  const up = mapCommentReactions(
    103,
    [{ id: 3, content: '+1', user: dev, created_at: '2026-11-03T10:05:00Z' }],
    index,
    new Set([7]),
  );
  const dismissed = mapGitHubFeedbackDelivery(
    {
      event: 'pull_request_review',
      deliveryId: 'dismiss-review',
      receivedAt: '2026-11-03T10:05:30Z',
      payload: { action: 'dismissed', sender: dev, review: { id: 900 } },
    },
    index,
  );
  const commandDismissal = {
    findingId: 'f4',
    reviewRunId: 'run-late',
    kind: 'dismiss',
    source: 'command',
    actorType: 'user',
    actorId: 'github:7',
    reason: 'confirmed false positive',
    occurredAt: '2026-11-03T10:05:00Z',
    idempotencyKey: 'command:dismiss:f4:request-1',
  };
  return [...resolution, ...down, ...up, ...reopen, ...dismissed, commandDismissal];
}

function score(signals: readonly unknown[]) {
  return scoreFeedbackPrecisionPublicationCohorts(
    fixture.findings.map(({ findingId, reviewRunId, agentId }) => ({
      findingId,
      reviewRunId,
      agentId,
    })),
    signals,
    fixture.runs.map(({ reviewRunId, preset }) => ({ reviewRunId, preset })),
    fixture.runs.map(({ reviewRunId, publishedAt }) => ({ reviewRunId, publishedAt })),
    fixture.findings.map(({ findingId, publishedAt }) => ({ findingId, publishedAt })),
    fixture.boundaries,
  );
}

describe('published feedback replay across publication cohorts', () => {
  it('scores mapped signals at each run and finding publication boundary', () => {
    expect(fixture.version).toBe(1);
    const rows = score(captures());
    for (const [i, boundary] of fixture.boundaries.entries()) {
      const byAgent = new Map<string, (typeof fixture.expected)[number][number]>();
      for (const row of rows.filter((candidate) => candidate.asOf === boundary)) {
        const totals = byAgent.get(row.agentId) ?? {
          agentId: row.agentId,
          findings: 0,
          accepted: 0,
          rejected: 0,
          undetermined: 0,
        };
        totals.findings += row.findings;
        totals.accepted += row.accepted;
        totals.rejected += row.rejected;
        totals.undetermined += row.undetermined;
        byAgent.set(row.agentId, totals);
      }
      expect([...byAgent.values()]).toEqual(fixture.expected[i]);
    }
    expect(rows.some((row) => row.asOf === fixture.boundaries[0])).toBe(false);
  });

  it('is stable when deliveries are reordered or replayed with identical keys', () => {
    const signals = captures();
    expect(score([...signals].reverse())).toEqual(score(signals));
    expect(score([...signals, ...signals])).toEqual(score(signals));
  });

  it('rejects a run mismatch even while the referenced finding is unpublished', () => {
    const mismatch = {
      findingId: 'f3',
      reviewRunId: 'run-early',
      kind: 'thumbs_up',
      source: 'api',
      actorType: 'user',
      actorId: 'github:7',
      occurredAt: '2026-11-03T10:02:00Z',
      idempotencyKey: 'mismatched-run:f3',
    };
    expect(() => score([mismatch])).toThrow(FeedbackPrecisionError);
    expect(() => score([mismatch])).toThrow('review_run_mismatch');
  });
});
