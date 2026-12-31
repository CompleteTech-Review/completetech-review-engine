import { describe, expect, it } from 'vitest';
import {
  CapturedFeedbackKindSchema,
  CapturedFeedbackSignalSchema,
  FEEDBACK_POLARITY,
  applyFeedbackSignal,
  createLearnedSuppression,
  lifecycleFeedbackFor,
  matchLearnedSuppression,
  startFindingLifecycle,
  transitionFindingLifecycle,
  type CapturedFeedbackKind,
  type CapturedFeedbackSignal,
  type FeedbackPolarity,
  type FeedbackSource,
  type FindingLifecycle,
  type LearnedSuppression,
} from '../src/index.js';

const SCOPE = {
  tenantId: 'tenant-acme',
  repositoryId: 'repo-payments',
  agentId: 'agent-security',
  fingerprint: 'fp-sql-string-concat',
} as const;

const SOURCE_FOR_KIND: Readonly<Record<CapturedFeedbackKind, FeedbackSource>> = {
  resolve: 'github_review_thread',
  suggestion_applied: 'github_suggestion',
  thumbs_up: 'github_reaction',
  reopen: 'github_review_thread',
  thumbs_down: 'github_reaction',
  dismiss: 'command',
  false_positive: 'api',
  override: 'github_review',
};

const EXPECTED_POLARITY: Readonly<Record<CapturedFeedbackKind, FeedbackPolarity>> = {
  resolve: 'accepted',
  suggestion_applied: 'accepted',
  thumbs_up: 'accepted',
  reopen: 'cleared',
  thumbs_down: 'rejected',
  dismiss: 'rejected',
  false_positive: 'rejected',
  override: 'neutral',
};

function makePublishedFinding(findingId: string, baseTime: string): FindingLifecycle {
  const baseMs = Date.parse(baseTime);
  const at = (offsetMs: number) => new Date(baseMs + offsetMs).toISOString();

  let lifecycle = startFindingLifecycle({
    findingId,
    actorType: 'agent',
    actorId: SCOPE.agentId,
    occurredAt: at(0),
  });
  for (const [step, to] of (['verification', 'confirmed', 'published'] as const).entries()) {
    lifecycle = transitionFindingLifecycle(lifecycle, {
      to,
      actorType: 'system',
      actorId: 'pipeline',
      occurredAt: at((step + 1) * 1_000),
    });
  }
  return lifecycle;
}

function makeFeedback(
  overrides: Partial<CapturedFeedbackSignal> & Pick<CapturedFeedbackSignal, 'kind'>,
): CapturedFeedbackSignal {
  return CapturedFeedbackSignalSchema.parse({
    findingId: 'finding-1',
    reviewRunId: 'run-1',
    source: SOURCE_FOR_KIND[overrides.kind],
    actorType: 'user',
    actorId: 'github:42',
    occurredAt: '2026-04-01T10:00:00.000Z',
    idempotencyKey: `feedback:${overrides.kind}:run-1:finding-1`,
    ...overrides,
  });
}

function makeRule(
  feedback: CapturedFeedbackSignal,
  overrides: Partial<LearnedSuppression> = {},
): LearnedSuppression {
  return createLearnedSuppression({
    ...SCOPE,
    findingId: feedback.findingId,
    reviewRunId: feedback.reviewRunId,
    feedback,
    auditEventId: 'audit-rule-1',
    startsAt: '2026-04-01T10:05:00.000Z',
    expiresAt: '2026-04-08T10:05:00.000Z',
    ...overrides,
  });
}

describe('suppression feedback timeline', () => {
  it('enumerates all captured feedback kinds and allows only rejected kinds to support an audited rule', () => {
    const kinds = CapturedFeedbackKindSchema.options;
    expect(kinds).toHaveLength(8);
    expect(new Set(kinds)).toEqual(new Set(Object.keys(EXPECTED_POLARITY)));

    const grouped: Record<FeedbackPolarity, CapturedFeedbackKind[]> = {
      accepted: [],
      rejected: [],
      cleared: [],
      neutral: [],
    };

    for (const kind of kinds) {
      const polarity = FEEDBACK_POLARITY[kind];
      expect(polarity).toBe(EXPECTED_POLARITY[kind]);
      grouped[polarity].push(kind);

      const feedback = makeFeedback({
        kind,
        ...(kind === 'dismiss' || kind === 'false_positive' ? { reason: 'not applicable' } : {}),
      });

      if (polarity === 'rejected') {
        const rule = makeRule(feedback, { auditEventId: `audit-${kind}` });
        expect(matchLearnedSuppression(rule, SCOPE, rule.startsAt)).toBe(`audit-${kind}`);
      } else {
        expect(() => makeRule(feedback, { auditEventId: `audit-${kind}` })).toThrow();
      }
    }

    expect(grouped.accepted.sort()).toEqual(['resolve', 'suggestion_applied', 'thumbs_up']);
    expect(grouped.rejected.sort()).toEqual(['dismiss', 'false_positive', 'thumbs_down']);
    expect(grouped.cleared).toEqual(['reopen']);
    expect(grouped.neutral).toEqual(['override']);
  });

  it('projects captured feedback onto the finding lifecycle alongside suppression eligibility', () => {
    const published = makePublishedFinding('finding-1', '2026-04-01T09:50:00.000Z');

    // Accepted kinds that resolve the thread move the lifecycle to resolved, never to a rule.
    for (const kind of ['resolve', 'suggestion_applied'] as const) {
      const signal = makeFeedback({ kind });
      const projected = lifecycleFeedbackFor(signal);
      expect(projected?.signal).toBe('resolve');
      const resolved = applyFeedbackSignal(published, projected);
      expect(resolved.state).toBe('resolved');
      expect(() => makeRule(signal)).toThrow();
    }

    // Reopen clears an accepted resolution and starts a new epoch, still ineligible for suppression.
    const resolveSignal = makeFeedback({ kind: 'resolve' });
    const resolved = applyFeedbackSignal(published, lifecycleFeedbackFor(resolveSignal));
    const reopenSignal = makeFeedback({
      kind: 'reopen',
      occurredAt: '2026-04-01T10:02:00.000Z',
      idempotencyKey: 'feedback:reopen:run-1:finding-1',
    });
    const reopenProjected = lifecycleFeedbackFor(reopenSignal);
    expect(reopenProjected?.signal).toBe('reopen');
    const reopened = applyFeedbackSignal(resolved, reopenProjected);
    expect(reopened.epoch).toBe(2);
    expect(reopened.state).toBe('detected');
    expect(() => makeRule(reopenSignal)).toThrow();

    // Reactions and review-dismissal overrides do not transition the lifecycle.
    for (const kind of ['thumbs_up', 'thumbs_down', 'override'] as const) {
      const signal = makeFeedback({ kind });
      expect(lifecycleFeedbackFor(signal)).toBeUndefined();
      if (kind === 'thumbs_down') {
        expect(makeRule(signal, { auditEventId: 'audit-thumbs-down' }).auditEventId).toBe(
          'audit-thumbs-down',
        );
      } else {
        expect(() => makeRule(signal)).toThrow();
      }
    }

    // Command/API dismissals transition published -> disputed -> rejected and can back a rule.
    for (const kind of ['dismiss', 'false_positive'] as const) {
      const signal = makeFeedback({ kind, reason: 'expected behavior in test fixture' });
      const projected = lifecycleFeedbackFor(signal);
      expect(projected?.signal).toBe('dismiss');
      const rejected = applyFeedbackSignal(published, projected);
      expect(rejected.state).toBe('rejected');
      expect(rejected.events.slice(-2).map((event) => event.toState)).toEqual([
        'disputed',
        'rejected',
      ]);
      const rule = makeRule(signal, { auditEventId: `audit-${kind}` });
      expect(matchLearnedSuppression(rule, SCOPE, rule.startsAt)).toBe(`audit-${kind}`);
    }
  });

  it('compares equivalent timestamp offsets across creation, revocation, expiry and evaluation', () => {
    const feedback = makeFeedback({
      kind: 'dismiss',
      reason: 'intentional pattern',
      occurredAt: '2026-04-01T12:00:00.000+02:00', // 10:00:00.000Z
    });
    const rule = makeRule(feedback, {
      auditEventId: 'audit-offset-1',
      startsAt: '2026-04-01T05:05:00.000-05:00', // 10:05:00.000Z
      expiresAt: '2026-04-08T19:05:00.000+09:00', // 2026-04-08T10:05:00.000Z
      revokedAt: '2026-04-03T10:05:00.000Z',
    });

    // Exact start boundary via different offsets.
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-01T10:04:59.999Z')).toBeNull();
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-01T10:04:59.999+00:00')).toBeNull();
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-01T10:05:00.000Z')).toBe('audit-offset-1');
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-01T12:05:00.000+02:00')).toBe(
      'audit-offset-1',
    );
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-01T06:05:00.000-04:00')).toBe(
      'audit-offset-1',
    );

    // Exact revocation boundary before natural expiry.
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-03T12:04:59.999+02:00')).toBe(
      'audit-offset-1',
    );
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-03T05:05:00.000-05:00')).toBeNull();
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-03T10:05:00.000Z')).toBeNull();

    // Still inactive at and after natural expiry.
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-08T10:04:59.999Z')).toBeNull();
    expect(matchLearnedSuppression(rule, SCOPE, '2026-04-08T10:05:00.000Z')).toBeNull();

    // Unrevoked rule matches right up to 1ms before expiry and stops at exact expiry.
    const unrevoked = makeRule(feedback, {
      auditEventId: 'audit-offset-unrevoked',
      startsAt: '2026-04-01T05:05:00.000-05:00',
      expiresAt: '2026-04-08T19:05:00.000+09:00',
    });
    expect(matchLearnedSuppression(unrevoked, SCOPE, '2026-04-08T10:04:59.999Z')).toBe(
      'audit-offset-unrevoked',
    );
    expect(matchLearnedSuppression(unrevoked, SCOPE, '2026-04-08T05:05:00.000-05:00')).toBeNull();
  });

  it('tracks a multi-review sequence with revocation and a later rule for the same fingerprint', () => {
    // Review 1: thumbs_down creates rule 1, later revoked before natural expiry.
    const run1Feedback = makeFeedback({
      findingId: 'finding-r1',
      reviewRunId: 'run-1',
      kind: 'thumbs_down',
      occurredAt: '2026-04-01T10:00:00.000Z',
      idempotencyKey: 'github:reaction:101:finding-r1',
    });
    const rule1 = makeRule(run1Feedback, {
      auditEventId: 'audit-seq-1',
      startsAt: '2026-04-01T10:05:00.000Z',
      expiresAt: '2026-04-15T10:05:00.000Z',
      revokedAt: '2026-04-04T09:00:00.000Z',
    });

    // Review 2: occurs while rule 1 is active -> suppressed under audit-seq-1.
    expect(matchLearnedSuppression(rule1, SCOPE, '2026-04-02T12:00:00.000Z')).toBe('audit-seq-1');

    // Review 3: occurs after rule 1 is revoked, before its natural expiry -> no match.
    expect(matchLearnedSuppression(rule1, SCOPE, '2026-04-04T09:00:00.000Z')).toBeNull();
    expect(matchLearnedSuppression(rule1, SCOPE, '2026-04-05T12:00:00.000Z')).toBeNull();

    // Review 4: new finding and run with different rejection evidence and audit identity.
    const run4Published = makePublishedFinding('finding-r4', '2026-04-06T08:00:00.000Z');
    const run4Feedback = makeFeedback({
      findingId: 'finding-r4',
      reviewRunId: 'run-4',
      kind: 'false_positive',
      source: 'api',
      reason: 'parameterized wrapper in module',
      occurredAt: '2026-04-06T08:10:00.000Z',
      idempotencyKey: 'api:fp:run-4:finding-r4',
    });
    const run4Lifecycle = applyFeedbackSignal(run4Published, lifecycleFeedbackFor(run4Feedback));
    expect(run4Lifecycle.state).toBe('rejected');

    const rule2 = makeRule(run4Feedback, {
      auditEventId: 'audit-seq-2',
      startsAt: '2026-04-06T08:15:00.000Z',
      expiresAt: '2026-04-20T08:15:00.000Z',
    });

    // Distinct evidence and audit identity; rule 1 stays inactive after revocation.
    expect(rule2.feedback.idempotencyKey).not.toBe(rule1.feedback.idempotencyKey);
    expect(rule2.feedback.kind).not.toBe(rule1.feedback.kind);
    expect(rule2.findingId).not.toBe(rule1.findingId);
    expect(rule2.reviewRunId).not.toBe(rule1.reviewRunId);
    expect(rule2.auditEventId).not.toBe(rule1.auditEventId);

    expect(matchLearnedSuppression(rule1, SCOPE, '2026-04-06T08:15:00.000Z')).toBeNull();
    expect(matchLearnedSuppression(rule2, SCOPE, '2026-04-06T08:14:59.999Z')).toBeNull();
    expect(matchLearnedSuppression(rule2, SCOPE, '2026-04-06T08:15:00.000Z')).toBe('audit-seq-2');
    expect(matchLearnedSuppression(rule2, SCOPE, '2026-04-20T08:14:59.999Z')).toBe('audit-seq-2');
    expect(matchLearnedSuppression(rule2, SCOPE, '2026-04-20T08:15:00.000Z')).toBeNull();
  });

  it('isolates matches by tenant, repository, agent and fingerprint', () => {
    const feedback = makeFeedback({ kind: 'false_positive', reason: 'safe sink' });
    const rule = makeRule(feedback, { auditEventId: 'audit-isolated' });

    expect(matchLearnedSuppression(rule, SCOPE, rule.startsAt)).toBe('audit-isolated');
    expect(
      matchLearnedSuppression(rule, { ...SCOPE, tenantId: 'tenant-other' }, rule.startsAt),
    ).toBeNull();
    expect(
      matchLearnedSuppression(rule, { ...SCOPE, repositoryId: 'repo-other' }, rule.startsAt),
    ).toBeNull();
    expect(
      matchLearnedSuppression(rule, { ...SCOPE, agentId: 'agent-style' }, rule.startsAt),
    ).toBeNull();
    expect(
      matchLearnedSuppression(rule, { ...SCOPE, fingerprint: 'fp-other' }, rule.startsAt),
    ).toBeNull();
  });

  it('rejects substituting an old feedback event for a different finding or review run', () => {
    const oldFeedback = makeFeedback({
      findingId: 'finding-old',
      reviewRunId: 'run-old',
      kind: 'dismiss',
      reason: 'superseded finding',
      occurredAt: '2026-03-01T10:00:00.000Z',
      idempotencyKey: 'command:dismiss:run-old:finding-old',
    });

    // Matching provenance succeeds.
    const valid = makeRule(oldFeedback, {
      auditEventId: 'audit-old',
      startsAt: '2026-03-01T10:05:00.000Z',
      expiresAt: '2026-03-10T10:05:00.000Z',
    });
    expect(matchLearnedSuppression(valid, SCOPE, '2026-03-01T10:05:00.000Z')).toBe('audit-old');

    // Substituting a new findingId fails.
    expect(() =>
      makeRule(oldFeedback, {
        findingId: 'finding-new',
        reviewRunId: 'run-old',
        auditEventId: 'audit-sub-finding',
        startsAt: '2026-04-01T10:05:00.000Z',
        expiresAt: '2026-04-08T10:05:00.000Z',
      }),
    ).toThrow();

    // Substituting a new reviewRunId fails.
    expect(() =>
      makeRule(oldFeedback, {
        findingId: 'finding-old',
        reviewRunId: 'run-new',
        auditEventId: 'audit-sub-run',
        startsAt: '2026-04-01T10:05:00.000Z',
        expiresAt: '2026-04-08T10:05:00.000Z',
      }),
    ).toThrow();

    // Substituting both findingId and reviewRunId fails.
    expect(() =>
      makeRule(oldFeedback, {
        findingId: 'finding-new',
        reviewRunId: 'run-new',
        auditEventId: 'audit-sub-both',
        startsAt: '2026-04-01T10:05:00.000Z',
        expiresAt: '2026-04-08T10:05:00.000Z',
      }),
    ).toThrow();
  });
});
