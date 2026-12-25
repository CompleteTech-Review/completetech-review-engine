import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type DiffPositionContext } from '@ctr/review';
import {
  mapAppliedSuggestion,
  mapCommentReactions,
  type PublishedFindingIndex,
  type SuggestionObservation,
} from '@ctr/github-app/feedback-signals';
import { FeedbackPrecisionError, scoreFeedbackPrecision } from '../src/index.js';

const headSha = 'a'.repeat(40);
const path = 'src/greeting.ts';
const original = 'export const greeting: string = "Hello";';
const replacement = 'export const greeting: string = "Welcome";';
const content = `${original}\n`;
const snapshot: DiffPositionContext['snapshot'] = {
  owner: 'synthetic',
  repo: 'repo',
  pullNumber: 7,
  headSha,
  files: [
    {
      filename: path,
      status: 'added',
      sha: createHash('sha1')
        .update(`blob ${Buffer.byteLength(content)}\0`)
        .update(content)
        .digest('hex'),
      content,
      additions: 1,
      deletions: 0,
      changes: 1,
    },
  ],
  diff: `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${original}\n`,
};

async function fixture(suggested = replacement) {
  const baseline = await runMockReview({
    tenantId: 'synthetic-tenant',
    repository: 'synthetic/repo',
    pullRequestNumber: 7,
    headSha,
    files: [{ path, content }],
  });
  const finding = {
    id: 'greeting',
    fingerprint: 'greeting',
    agentId: 'reviewer-a',
    title: 'Update greeting',
    body: 'Use a different greeting.',
    severity: 'high' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 1,
    status: 'open' as const,
    file: path,
    line: 1,
    headSha,
  };
  const payload = composeConsolidatedReview(
    { ...baseline, findings: [finding] },
    {
      snapshot,
      suggestions: new Map([[0, { expected: original, replacement: suggested }]]),
    },
  );
  const comment = payload.review.comments[0];
  expect(comment).toMatchObject({ path, line: 1, side: 'RIGHT' });
  expect(payload.writes).toEqual([]);
  // Synthetic index and parent change stand in for trusted caller-provided evidence.
  const index: PublishedFindingIndex = {
    comments: new Map([[101, { findingId: finding.id, reviewRunId: baseline.runId }]]),
    reviews: new Map(),
  };
  const observation: SuggestionObservation = {
    commentId: 101,
    commentBody: comment!.body,
    startLine: 1,
    original,
    change: { startLine: 1, removed: original, added: suggested },
    fileAtCommit: `${suggested}\n`,
    observedAt: '2026-11-03T12:05:00Z',
    commit: {
      sha: 'b'.repeat(40),
      authorId: 7,
      authorIsBot: false,
      committedAt: '2099-11-03T12:05:00Z',
    },
  };
  const findings = [
    { findingId: finding.id, reviewRunId: baseline.runId, agentId: finding.agentId },
    { findingId: 'other', reviewRunId: baseline.runId, agentId: 'reviewer-b' },
  ];
  return { observation, index, findings };
}

describe('composed suggestion feedback', () => {
  it('links an applied suggestion to its finding and run and scores replay once', async () => {
    const { observation, index, findings } = await fixture();
    expect(observation.commentBody).toContain(`\n\n\`\`\`suggestion\n${replacement}\n\`\`\``);
    const signals = mapAppliedSuggestion(observation, index);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      findingId: findings[0]!.findingId,
      reviewRunId: findings[0]!.reviewRunId,
      occurredAt: observation.observedAt,
      kind: 'suggestion_applied',
      source: 'github_suggestion',
      actorType: 'user',
      actorId: 'github:7',
    });
    expect(
      scoreFeedbackPrecision(findings, [...signals, ...mapAppliedSuggestion(observation, index)]),
    ).toEqual([
      {
        agentId: 'reviewer-a',
        findings: 1,
        accepted: 1,
        rejected: 0,
        undetermined: 0,
        precision: 1,
      },
      {
        agentId: 'reviewer-b',
        findings: 1,
        accepted: 0,
        rejected: 0,
        undetermined: 1,
        precision: null,
      },
    ]);
    const wrongRun = { ...signals[0]!, reviewRunId: 'another-run' };
    expect(() => scoreFeedbackPrecision(findings, [wrongRun])).toThrow(FeedbackPrecisionError);
    expect(() => scoreFeedbackPrecision(findings, [wrongRun])).toThrow('review_run_mismatch');
  });

  it('keeps a later developer rejection despite future Git metadata or delivery replay', async () => {
    const { observation, index, findings } = await fixture();
    const applied = mapAppliedSuggestion(observation, index);
    const rejection = mapCommentReactions(
      101,
      [
        {
          id: 3,
          content: '-1',
          user: { login: 'dev', id: 7, type: 'User' },
          created_at: '2026-11-03T12:06:00Z',
        },
      ],
      index,
      new Set([7]),
    );
    const replay = mapAppliedSuggestion(
      { ...observation, observedAt: '2026-11-03T14:05:00+02:00' },
      index,
    );
    expect(
      scoreFeedbackPrecision(findings, [...rejection, ...replay, ...applied])[0],
    ).toMatchObject({
      agentId: 'reviewer-a',
      accepted: 0,
      rejected: 1,
      precision: 0,
    });
    const drifted = mapAppliedSuggestion(
      { ...observation, observedAt: '2026-11-03T12:07:00Z' },
      index,
    );
    expect(() => scoreFeedbackPrecision(findings, [...applied, ...drifted])).toThrow(
      new FeedbackPrecisionError('idempotency_conflict'),
    );
  });

  it('rejects bot authors, wrong changes, unindexed comments, and invalid suggestions', async () => {
    const { observation, index } = await fixture();
    expect(
      mapAppliedSuggestion(
        { ...observation, commit: { ...observation.commit, authorIsBot: true } },
        index,
      ),
    ).toEqual([]);
    expect(
      mapAppliedSuggestion(
        { ...observation, change: { startLine: 1, removed: original, added: 'wrong' } },
        index,
      ),
    ).toEqual([]);
    expect(mapAppliedSuggestion({ ...observation, commentId: 999 }, index)).toEqual([]);
    const invalid = await fixture('export const greeting: = "Welcome";');
    expect(invalid.observation.commentBody).not.toContain('```suggestion');
    expect(mapAppliedSuggestion(invalid.observation, invalid.index)).toEqual([]);
  });
});
