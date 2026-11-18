import { describe, expect, it } from 'vitest';
import {
  CapturedFeedbackKindSchema,
  CapturedFeedbackSignalSchema,
  FEEDBACK_POLARITY,
  applyFeedbackSignal,
  lifecycleFeedbackFor,
  startFindingLifecycle,
  transitionFindingLifecycle,
} from '../src/index.js';

const base = {
  findingId: 'f1',
  reviewRunId: 'run-1',
  kind: 'resolve',
  source: 'github_review_thread',
  actorType: 'user',
  actorId: 'github:7',
  occurredAt: '2026-11-03T12:00:00.000Z',
  idempotencyKey: 'github:delivery:d1:f1',
} as const;

describe('captured feedback signals', () => {
  it('requires a finding link and rejects agent actors and unknown fields', () => {
    expect(CapturedFeedbackSignalSchema.parse(base)).toEqual(base);
    const { findingId: _omit, ...unlinked } = base;
    expect(CapturedFeedbackSignalSchema.safeParse(unlinked).success).toBe(false);
    expect(CapturedFeedbackSignalSchema.safeParse({ ...base, findingId: '' }).success).toBe(false);
    expect(CapturedFeedbackSignalSchema.safeParse({ ...base, actorType: 'agent' }).success).toBe(
      false,
    );
    expect(CapturedFeedbackSignalSchema.safeParse({ ...base, agentId: 'x' }).success).toBe(false);
    expect(CapturedFeedbackSignalSchema.safeParse({ ...base, occurredAt: 'now' }).success).toBe(
      false,
    );
  });

  it('assigns a polarity to every kind', () => {
    for (const kind of CapturedFeedbackKindSchema.options) {
      expect(['accepted', 'rejected', 'cleared', 'neutral']).toContain(FEEDBACK_POLARITY[kind]);
    }
    expect(FEEDBACK_POLARITY.suggestion_applied).toBe('accepted');
    expect(FEEDBACK_POLARITY.thumbs_down).toBe('rejected');
    expect(FEEDBACK_POLARITY.reopen).toBe('cleared');
  });

  it('does not treat a review-dismissal override as a rejection', () => {
    // A stale review dismissed after a fix is indistinguishable from a disagreement.
    expect(FEEDBACK_POLARITY.override).toBe('neutral');
  });

  it('maps lifecycle-relevant kinds onto the finding lifecycle', () => {
    expect(lifecycleFeedbackFor({ ...base, kind: 'suggestion_applied' })).toEqual({
      signal: 'resolve',
      actorType: 'user',
      actorId: 'github:7',
      occurredAt: base.occurredAt,
    });
    expect(lifecycleFeedbackFor({ ...base, kind: 'false_positive', reason: 'n/a' })).toEqual({
      signal: 'dismiss',
      actorType: 'user',
      actorId: 'github:7',
      reason: 'n/a',
      occurredAt: base.occurredAt,
    });
    expect(lifecycleFeedbackFor({ ...base, kind: 'reopen' })?.signal).toBe('reopen');
    expect(lifecycleFeedbackFor({ ...base, kind: 'thumbs_up' })).toBeUndefined();
    expect(lifecycleFeedbackFor({ ...base, kind: 'override' })).toBeUndefined();
    expect(() => lifecycleFeedbackFor({ ...base, kind: 'shrug' })).toThrow();

    let published = startFindingLifecycle({
      findingId: 'f1',
      actorType: 'agent',
      actorId: 'a',
      occurredAt: '2026-11-03T11:00:00.000Z',
    });
    for (const to of ['verification', 'confirmed', 'published'] as const) {
      published = transitionFindingLifecycle(published, {
        to,
        actorType: 'system',
        actorId: 's',
        occurredAt: '2026-11-03T11:30:00.000Z',
      });
    }
    const resolved = applyFeedbackSignal(published, lifecycleFeedbackFor(base));
    expect(resolved.state).toBe('resolved');
  });
});
