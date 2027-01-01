import { describe, expect, it } from 'vitest';
import { auditSuppressionOverlap } from '../src/suppression-overlap-audit.js';
import { createLearnedSuppression, matchLearnedSuppression } from '../src/learned-suppression.js';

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
const base = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
  findingId: 'finding-1',
  reviewRunId: 'run-1',
  feedback,
  auditEventId: 'audit-1',
  startsAt: '2026-01-01T01:00:00Z',
  expiresAt: '2026-01-01T05:00:00Z',
};
const candidate = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
};
const rangeStart = '2026-01-01T00:00:00.000Z';
const rangeEnd = '2026-01-01T06:00:00.000Z';

describe('suppression overlap audit', () => {
  it('partitions adjacent and overlapping rules, includes gaps and coalesces equal results', () => {
    const rules = [
      { ...base, startsAt: '2026-01-01T01:00:00Z', expiresAt: '2026-01-01T03:00:00Z' },
      {
        ...base,
        auditEventId: 'audit-2',
        startsAt: '2026-01-01T03:00:00Z',
        expiresAt: '2026-01-01T05:00:00Z',
      },
      {
        ...base,
        auditEventId: 'audit-3',
        startsAt: '2026-01-01T02:00:00Z',
        expiresAt: '2026-01-01T04:00:00Z',
      },
    ];
    const result = auditSuppressionOverlap(rules, candidate, rangeStart, rangeEnd);
    expect(result).toEqual([
      { startsAt: rangeStart, endsAt: '2026-01-01T01:00:00.000Z', auditEventIds: [] },
      {
        startsAt: '2026-01-01T01:00:00.000Z',
        endsAt: '2026-01-01T02:00:00.000Z',
        auditEventIds: ['audit-1'],
      },
      {
        startsAt: '2026-01-01T02:00:00.000Z',
        endsAt: '2026-01-01T03:00:00.000Z',
        auditEventIds: ['audit-1', 'audit-3'],
      },
      {
        startsAt: '2026-01-01T03:00:00.000Z',
        endsAt: '2026-01-01T04:00:00.000Z',
        auditEventIds: ['audit-2', 'audit-3'],
      },
      {
        startsAt: '2026-01-01T04:00:00.000Z',
        endsAt: '2026-01-01T05:00:00.000Z',
        auditEventIds: ['audit-2'],
      },
      { startsAt: '2026-01-01T05:00:00.000Z', endsAt: rangeEnd, auditEventIds: [] },
    ]);
  });

  it('honors early revocation and coincident end and start boundaries', () => {
    const rules = [
      { ...base, expiresAt: '2026-01-01T04:00:00Z', revokedAt: '2026-01-01T02:00:00Z' },
      {
        ...base,
        auditEventId: 'audit-2',
        startsAt: '2026-01-01T02:00:00Z',
        expiresAt: '2026-01-01T03:00:00Z',
      },
    ];
    expect(auditSuppressionOverlap(rules, candidate, '2026-01-01T01:00:00Z', rangeEnd)).toEqual([
      {
        startsAt: '2026-01-01T01:00:00.000Z',
        endsAt: '2026-01-01T02:00:00.000Z',
        auditEventIds: ['audit-1'],
      },
      {
        startsAt: '2026-01-01T02:00:00.000Z',
        endsAt: '2026-01-01T03:00:00.000Z',
        auditEventIds: ['audit-2'],
      },
      { startsAt: '2026-01-01T03:00:00.000Z', endsAt: rangeEnd, auditEventIds: [] },
    ]);
  });

  it('normalizes equivalent offsets, sorts references and verifies every interval with point lookups', () => {
    const rules = [
      {
        ...base,
        auditEventId: 'audit-z',
        startsAt: '2026-01-01T03:00:00+02:00',
        expiresAt: '2026-01-01T07:00:00+02:00',
      },
      {
        ...base,
        auditEventId: 'audit-a',
        startsAt: '2026-01-01T01:00:00+00:00',
        expiresAt: '2026-01-01T05:00:00+00:00',
      },
    ];
    const result = auditSuppressionOverlap(
      rules,
      candidate,
      '2026-01-01T02:00:00+02:00',
      '2026-01-01T08:00:00+02:00',
    );
    expect(result).toEqual([
      {
        startsAt: '2026-01-01T00:00:00.000Z',
        endsAt: '2026-01-01T01:00:00.000Z',
        auditEventIds: [],
      },
      {
        startsAt: '2026-01-01T01:00:00.000Z',
        endsAt: '2026-01-01T05:00:00.000Z',
        auditEventIds: ['audit-a', 'audit-z'],
      },
      {
        startsAt: '2026-01-01T05:00:00.000Z',
        endsAt: '2026-01-01T06:00:00.000Z',
        auditEventIds: [],
      },
    ]);
    const validated = rules.map(createLearnedSuppression);
    for (const interval of result) {
      const expected = validated
        .filter((record) => matchLearnedSuppression(record, candidate, interval.startsAt) !== null)
        .map((record) => record.auditEventId)
        .sort();
      expect(interval.auditEventIds).toEqual(expected);
    }
  });

  it('keeps agents distinct even when fingerprints match', () => {
    const otherAgentRule = { ...base, agentId: 'agent-2', auditEventId: 'audit-other-agent' };
    const result = auditSuppressionOverlap([base, otherAgentRule], candidate, rangeStart, rangeEnd);
    expect(result.find((interval) => interval.auditEventIds.length > 0)?.auditEventIds).toEqual([
      'audit-1',
    ]);
  });

  it('returns an uncovered range when all rules have expired', () => {
    expect(
      auditSuppressionOverlap([base], candidate, '2026-01-02T00:00:00Z', '2026-01-02T01:00:00Z'),
    ).toEqual([
      {
        startsAt: '2026-01-02T00:00:00.000Z',
        endsAt: '2026-01-02T01:00:00.000Z',
        auditEventIds: [],
      },
    ]);
  });

  it('rejects conflicting audit ID reuse and invalid requests', () => {
    expect(() =>
      auditSuppressionOverlap(
        [base, { ...base, expiresAt: '2026-01-01T04:00:00Z' }],
        candidate,
        rangeStart,
        rangeEnd,
      ),
    ).toThrow(/Conflicting suppression rules/);
    expect(() => auditSuppressionOverlap([base], candidate, rangeEnd, rangeStart)).toThrow();
    expect(() =>
      auditSuppressionOverlap([base], { ...candidate, agentId: ' ' }, rangeStart, rangeEnd),
    ).toThrow();
  });
});
