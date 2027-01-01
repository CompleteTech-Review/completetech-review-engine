import { describe, expect, it } from 'vitest';
import {
  commitLearnedSuppression,
  type LearnedSuppressionAtomicRecorder,
  type LearnedSuppressionAuditSummary,
} from '../src/learned-suppression-commit.js';
import { matchLearnedSuppression, type LearnedSuppression } from '../src/learned-suppression.js';

const signal = {
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  kind: 'thumbs_down',
  source: 'github_reaction',
  actorType: 'user',
  actorId: 'reviewer-1',
  reason: 'private dismissal reason',
  occurredAt: '2026-01-01T00:00:00Z',
  idempotencyKey: 'feedback-1',
};
const feedbackRecord = { tenantId: 'tenant-1', repositoryId: 'repo-1', signal };
const findingRecord = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
};
const selection = {
  scope: {
    tenantId: 'tenant-1',
    repositoryId: 'repo-1',
    agentId: 'agent-1',
    fingerprint: 'fp-1',
  },
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  feedbackIdempotencyKey: 'feedback-1',
  auditEventId: 'audit-1',
  startsAt: '2026-01-01T01:00:00Z',
  expiresAt: '2026-01-02T01:00:00Z',
};

function memoryRecorder() {
  const entries = new Map<
    string,
    { suppression: LearnedSuppression; audit: LearnedSuppressionAuditSummary }
  >();
  const recordAtomically: LearnedSuppressionAtomicRecorder = async ({ suppression, audit }) => {
    const prior = entries.get(audit.feedbackIdempotencyKey);
    if (prior) {
      return JSON.stringify(prior) === JSON.stringify({ suppression, audit })
        ? 'replayed'
        : 'conflict';
    }
    entries.set(audit.feedbackIdempotencyKey, { suppression, audit });
    return 'committed';
  };
  return { entries, recordAtomically };
}

const request = (overrides: Record<string, unknown> = {}) => ({
  feedbackRecord,
  findingRecord,
  selection,
  recordAtomically: async () => 'committed' as const,
  ...overrides,
});

describe('commitLearnedSuppression', () => {
  it('atomically records the selected rule with a reason-free audit summary', async () => {
    const recorder = memoryRecorder();
    const result = await commitLearnedSuppression({
      ...request(),
      recordAtomically: recorder.recordAtomically,
    });
    expect(result.status).toBe('committed');
    expect(recorder.entries.size).toBe(1);
    expect(JSON.stringify([...recorder.entries.values()].map(({ audit }) => audit))).not.toContain(
      signal.reason,
    );
  });

  it('allows identical replay after a lost acknowledgement and rejects conflicting event reuse', async () => {
    const recorder = memoryRecorder();
    const call = { ...request(), recordAtomically: recorder.recordAtomically };
    const first = await commitLearnedSuppression(call);
    // The store committed, but the caller lost its acknowledgement.
    const replay = await commitLearnedSuppression(call);
    expect(first.status).toBe('committed');
    expect(replay.status).toBe('replayed');
    const conflict = await commitLearnedSuppression({
      ...call,
      selection: { ...selection, auditEventId: 'audit-different' },
    });
    expect(conflict.status).toBe('conflict');
    expect(recorder.entries.size).toBe(1);
  });

  it('refuses wrong repository, inconsistent identity and neutral feedback before recording', async () => {
    let calls = 0;
    const recordAtomically: LearnedSuppressionAtomicRecorder = async () => {
      calls += 1;
      return 'committed';
    };
    for (const input of [
      request({
        feedbackRecord: { ...feedbackRecord, repositoryId: 'repo-other' },
        recordAtomically,
      }),
      request({ findingRecord: { ...findingRecord, reviewRunId: 'run-other' }, recordAtomically }),
      request({
        selection: { ...selection, feedbackIdempotencyKey: 'event-other' },
        recordAtomically,
      }),
      request({
        feedbackRecord: { ...feedbackRecord, signal: { ...signal, kind: 'override' } },
        recordAtomically,
      }),
    ]) {
      expect((await commitLearnedSuppression(input)).status).toBe('conflict');
    }
    expect(calls).toBe(0);
  });

  it('returns unavailable after recorder failure and exposes no matchable rule', async () => {
    const result = await commitLearnedSuppression({
      ...request(),
      recordAtomically: async () => {
        throw new Error('storage details');
      },
    });
    expect(result).toEqual({ status: 'unavailable' });
  });

  it('returns only committed rules, whose expiry and revocation are enforced by matching', async () => {
    const result = await commitLearnedSuppression({
      ...request(),
      recordAtomically: async () => 'committed',
    });
    expect(result.status).toBe('committed');
    if (result.status !== 'committed') throw new Error('expected commit');
    const candidate = {
      tenantId: 'tenant-1',
      repositoryId: 'repo-1',
      agentId: 'agent-1',
      fingerprint: 'fp-1',
    };
    expect(matchLearnedSuppression(result.suppression, candidate, selection.expiresAt)).toBeNull();
    const revoked: LearnedSuppression = {
      ...result.suppression,
      revokedAt: '2026-01-01T02:00:00Z',
    };
    expect(matchLearnedSuppression(revoked, candidate, '2026-01-01T02:00:00Z')).toBeNull();
  });
});
