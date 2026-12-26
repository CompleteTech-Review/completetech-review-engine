import { describe, expect, it } from 'vitest';
import {
  FeedbackPayloadError,
  mapCommentReactions,
  mapGitHubFeedbackDelivery,
  type GitHubFeedbackDelivery,
  type PublishedFindingIndex,
} from '@ctr/github-app/feedback-signals';
import { scoreFeedbackPrecision } from '../src/index.js';

// Synthetic payloads in the shape of GitHub webhook and REST bodies; no live system.
const run = 'run-1';
const findings = [
  { findingId: 'f1', reviewRunId: run, agentId: 'agent-a' },
  { findingId: 'f2', reviewRunId: run, agentId: 'agent-b' },
  { findingId: 'f3', reviewRunId: run, agentId: 'agent-b' },
  { findingId: 'f4', reviewRunId: run, agentId: 'agent-a' },
];
const index: PublishedFindingIndex = {
  comments: new Map([
    [101, { findingId: 'f1', reviewRunId: run }],
    [102, { findingId: 'f2', reviewRunId: run }],
    [103, { findingId: 'f3', reviewRunId: run }],
    [104, { findingId: 'f4', reviewRunId: run }],
  ]),
  reviews: new Map([
    [
      900,
      [
        { findingId: 'f1', reviewRunId: run },
        { findingId: 'f2', reviewRunId: run },
      ],
    ],
  ]),
};
const dev = { login: 'dev', id: 7, type: 'User' };
const stranger = { login: 'stranger', id: 99, type: 'User' };
const eligible: ReadonlySet<number> = new Set([7]);

function thread(action: string, rootId: number, deliveryId: string, at: string) {
  return {
    event: 'pull_request_review_thread',
    deliveryId,
    receivedAt: at,
    payload: { action, sender: dev, thread: { comments: [{ id: rootId }] } },
  } satisfies GitHubFeedbackDelivery;
}

function reaction(id: number, content: string, user: object, createdAt: string) {
  return { id, content, user, created_at: createdAt };
}

function capture() {
  return [
    // f1: thread resolved by the developer.
    ...mapGitHubFeedbackDelivery(thread('resolved', 101, 'd1', '2026-11-03T10:00:00Z'), index),
    // f2: thumbs down from an eligible reactor; a stranger's thumbs up must not count.
    ...mapCommentReactions(
      102,
      [
        reaction(1, '-1', dev, '2026-11-03T10:01:00Z'),
        reaction(2, '+1', stranger, '2026-11-03T10:02:00Z'),
      ],
      index,
      eligible,
    ),
    // f3: thumbs up.
    ...mapCommentReactions(103, [reaction(3, '+1', dev, '2026-11-03T10:03:00Z')], index, eligible),
    // The review that carried f1 and f2 is dismissed: recorded, never scored.
    ...mapGitHubFeedbackDelivery(
      {
        event: 'pull_request_review',
        deliveryId: 'd2',
        receivedAt: '2026-11-03T11:00:00Z',
        payload: { action: 'dismissed', sender: dev, review: { id: 900 } },
      },
      index,
    ),
  ];
}

describe('webhook and reaction signals feed per-agent precision', () => {
  it('links every signal to its finding and scores the finding agent', () => {
    const signals = capture();
    expect(signals.map((s) => [s.findingId, s.kind]).sort()).toEqual([
      ['f1', 'override'],
      ['f1', 'resolve'],
      ['f2', 'override'],
      ['f2', 'thumbs_down'],
      ['f3', 'thumbs_up'],
    ]);
    for (const signal of signals) {
      expect(findings.some((f) => f.findingId === signal.findingId)).toBe(true);
      expect(signal.reviewRunId).toBe(run);
    }
    expect(scoreFeedbackPrecision(findings, signals)).toEqual([
      // f1 accepted, f4 has no feedback.
      { agentId: 'agent-a', findings: 2, accepted: 1, rejected: 0, undetermined: 1, precision: 1 },
      // f2 rejected, f3 accepted.
      {
        agentId: 'agent-b',
        findings: 2,
        accepted: 1,
        rejected: 1,
        undetermined: 0,
        precision: 0.5,
      },
    ]);
  });

  it('gives the same result when the captured signals are replayed or reordered', () => {
    const signals = capture();
    const expected = scoreFeedbackPrecision(findings, signals);
    expect(scoreFeedbackPrecision(findings, [...signals].reverse())).toEqual(expected);
    expect(scoreFeedbackPrecision(findings, [...signals, ...capture()])).toEqual(expected);
  });

  it('lets a later reopen withdraw a thread resolution but not another verdict', () => {
    const signals = [
      ...capture(),
      ...mapGitHubFeedbackDelivery(thread('unresolved', 101, 'd3', '2026-11-03T12:00:00Z'), index),
    ];
    const [agentA] = scoreFeedbackPrecision(findings, signals);
    expect(agentA).toMatchObject({ agentId: 'agent-a', accepted: 0, undetermined: 2 });
    expect(scoreFeedbackPrecision(findings, signals)[1]).toMatchObject({
      accepted: 1,
      rejected: 1,
    });
  });

  it('refused or unlinked input produces no signal and leaves precision unchanged', () => {
    const before = scoreFeedbackPrecision(findings, capture());
    const refused = [
      // A thread on a comment this installation did not publish.
      ...mapGitHubFeedbackDelivery(thread('resolved', 999, 'd9', '2026-11-03T13:00:00Z'), index),
      // A reaction from a reactor outside the vetted set.
      ...mapCommentReactions(
        104,
        [reaction(5, '-1', stranger, '2026-11-03T13:00:00Z')],
        index,
        eligible,
      ),
      // A reaction on an unpublished comment.
      ...mapCommentReactions(
        998,
        [reaction(6, '-1', dev, '2026-11-03T13:00:00Z')],
        index,
        eligible,
      ),
    ];
    expect(refused).toEqual([]);
    expect(scoreFeedbackPrecision(findings, [...capture(), ...refused])).toEqual(before);
  });

  it('fails closed on a malformed delivery and on a signal for an unknown finding', () => {
    expect(() =>
      mapGitHubFeedbackDelivery(
        { ...thread('resolved', 101, 'd1', '2026-11-03T10:00:00Z'), payload: 'nope' },
        index,
      ),
    ).toThrow(FeedbackPayloadError);
    expect(() => scoreFeedbackPrecision(findings.slice(1), capture())).toThrow('unknown_finding');
  });
});
