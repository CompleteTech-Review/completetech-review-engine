import { describe, expect, it } from 'vitest';
import {
  createLearnedSuppression,
  matchLearnedSuppression,
  type LearnedSuppression,
} from '../src/index.js';

const feedback = {
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  kind: 'thumbs_down',
  source: 'github_reaction',
  actorType: 'user',
  actorId: 'reviewer',
  occurredAt: '2026-01-01T00:00:00Z',
  idempotencyKey: 'feedback-1',
};
const input = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  feedback,
  auditEventId: 'audit-1',
  startsAt: '2026-01-01T01:00:00Z',
  expiresAt: '2026-01-02T01:00:00Z',
};
const candidate = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
};

describe('learned suppression decisions', () => {
  it('matches only the exact scope within the half-open interval and returns the audit reference', () => {
    const record: LearnedSuppression = createLearnedSuppression(input);
    expect(matchLearnedSuppression(record, candidate, '2026-01-01T00:59:59.999Z')).toBeNull();
    expect(matchLearnedSuppression(record, candidate, input.startsAt)).toBe('audit-1');
    expect(matchLearnedSuppression(record, candidate, '2026-01-02T00:59:59.999Z')).toBe('audit-1');
    expect(matchLearnedSuppression(record, candidate, input.expiresAt)).toBeNull();
    for (const key of ['tenantId', 'repositoryId', 'agentId', 'fingerprint'] as const) {
      expect(
        matchLearnedSuppression(record, { ...candidate, [key]: 'other' }, input.startsAt),
      ).toBeNull();
    }
  });

  it('stops matching at revocation', () => {
    const record = createLearnedSuppression({ ...input, revokedAt: '2026-01-01T02:00:00Z' });
    expect(matchLearnedSuppression(record, candidate, input.startsAt)).toBe('audit-1');
    expect(matchLearnedSuppression(record, candidate, '2026-01-01T02:00:00Z')).toBeNull();
    expect(() =>
      createLearnedSuppression({ ...input, revokedAt: '2025-12-31T00:00:00Z' }),
    ).toThrow();
  });

  it('rejects missing audit, non-rejection feedback, mismatched provenance and invalid windows', () => {
    for (const invalid of [
      { ...input, auditEventId: '' },
      { ...input, auditEventId: ' ' },
      { ...input, expiresAt: input.startsAt },
      { ...input, expiresAt: 'invalid' },
      { ...input, startsAt: '2025-12-31T00:00:00Z' },
      { ...input, findingId: 'other' },
      { ...input, reviewRunId: 'other' },
      { ...input, feedback: { ...feedback, kind: 'override' } },
      { ...input, feedback: { ...feedback, kind: 'thumbs_up' } },
    ])
      expect(() => createLearnedSuppression(invalid)).toThrow();
  });

  it('rejects sub-millisecond timestamps at every interval boundary', () => {
    const earlier = '2026-01-01T01:00:00.000800Z';
    const later = '2026-01-01T01:00:00.000900Z';
    // Activation, expiry, revocation and feedback ordering cannot be rounded.
    for (const invalid of [
      { ...input, startsAt: later },
      { ...input, expiresAt: later },
      { ...input, revokedAt: later },
      {
        ...input,
        startsAt: '2026-01-01T01:00:00.000Z',
        feedback: { ...feedback, occurredAt: later },
      },
    ]) {
      expect(() => createLearnedSuppression(invalid)).toThrow();
    }
    const record = createLearnedSuppression(input);
    expect(() => matchLearnedSuppression(record, candidate, earlier)).toThrow();
    expect(() =>
      matchLearnedSuppression(record, candidate, '2026-01-01T01:00:00.0008+00:00'),
    ).toThrow();
    expect(matchLearnedSuppression(record, candidate, '2026-01-01T01:00:00.000+00:00')).toBe(
      'audit-1',
    );
  });

  it('fails closed on invalid records or evaluation times', () => {
    const record = createLearnedSuppression(input);
    expect(() =>
      matchLearnedSuppression({ ...record, auditEventId: '' }, candidate, input.startsAt),
    ).toThrow();
    expect(() => matchLearnedSuppression(record, candidate, 'invalid')).toThrow();
  });
});
