import { describe, expect, it } from 'vitest';
import { FeedbackPrecisionError, scoreFeedbackPrecision } from '../src/index.js';

const findings = [
  { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' },
  { findingId: 'f2', reviewRunId: 'run-1', agentId: 'dataguard' },
  { findingId: 'f3', reviewRunId: 'run-1', agentId: 'dataguard' },
  { findingId: 'f4', reviewRunId: 'run-1', agentId: 'apiwarden' },
  { findingId: 'f5', reviewRunId: 'run-2', agentId: 'apiwarden' },
];

let sequence = 0;
function signal(findingId: string, kind: string, minute: number, extra: object = {}) {
  sequence++;
  return {
    findingId,
    reviewRunId: findingId === 'f5' ? 'run-2' : 'run-1',
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'github:7',
    occurredAt: `2026-11-03T12:${String(minute).padStart(2, '0')}:00.000Z`,
    idempotencyKey: `k-${sequence}`,
    ...extra,
  };
}

describe('per-agent precision from feedback signals', () => {
  it('uses the latest decisive user signal per finding and groups by the finding agent', () => {
    const result = scoreFeedbackPrecision(findings, [
      signal('f1', 'resolve', 1),
      signal('f1', 'reopen', 2), // clears the earlier resolve
      signal('f2', 'thumbs_down', 3),
      signal('f2', 'suggestion_applied', 4), // later verdict wins
      signal('f3', 'override', 5),
      signal('f4', 'false_positive', 1),
      signal('f5', 'thumbs_up', 1, { actorType: 'github_app' }), // not developer judgement
    ]);
    expect(result).toEqual([
      {
        agentId: 'apiwarden',
        findings: 2,
        accepted: 0,
        rejected: 1,
        undetermined: 1,
        precision: 0,
      },
      {
        agentId: 'dataguard',
        findings: 3,
        accepted: 1,
        rejected: 1,
        undetermined: 1,
        precision: 0.5,
      },
    ]);
  });

  it('orders by time, not input order, and reports null precision without verdicts', () => {
    const result = scoreFeedbackPrecision(findings.slice(0, 1), [
      signal('f1', 'dismiss', 9),
      signal('f1', 'thumbs_up', 1),
    ]);
    expect(result[0]).toMatchObject({ accepted: 0, rejected: 1, precision: 0 });
    expect(scoreFeedbackPrecision(findings.slice(0, 1), [])[0]?.precision).toBeNull();
  });

  it('counts a redelivered signal once', () => {
    const resolve = signal('f1', 'resolve', 1);
    const result = scoreFeedbackPrecision(findings.slice(0, 1), [resolve, { ...resolve }]);
    expect(result[0]?.accepted).toBe(1);
  });

  it.each([
    ['github_review_thread', 'resolve', 'dismiss'],
    ['github_review', 'override', 'thumbs_up'],
  ])('scores a %s redelivery at its earliest receipt time', (source, kind, laterKind) => {
    const first = signal('f1', kind, 1, { source });
    const later = signal('f1', laterKind, 5);
    const redelivered = { ...first, occurredAt: '2026-11-03T12:09:00.000Z' };
    const expected =
      laterKind === 'dismiss' ? { accepted: 0, rejected: 1 } : { accepted: 1, rejected: 0 };
    for (const order of [
      [first, later, redelivered],
      [redelivered, later, first],
    ]) {
      const result = scoreFeedbackPrecision(findings.slice(0, 1), order);
      expect(result[0]).toMatchObject(expected);
    }
  });

  it.each([
    ['api', 'resolve'],
    ['github_reaction', 'thumbs_up'],
    ['github_suggestion', 'suggestion_applied'],
  ])('rejects conflicting event timestamps from %s', (source, kind) => {
    const first = signal('f1', kind, 1, { source });
    const conflict = { ...first, occurredAt: '2026-11-03T12:09:00.000Z' };
    expect(() => scoreFeedbackPrecision(findings, [first, conflict])).toThrow(
      'idempotency_conflict',
    );
  });

  it('fails closed on signals not linked to a known finding or with conflicting keys', () => {
    const fail = (signals: unknown[], reason: string, input = findings) => {
      expect(() => scoreFeedbackPrecision(input, signals)).toThrow(FeedbackPrecisionError);
      expect(() => scoreFeedbackPrecision(input, signals)).toThrow(reason);
    };
    fail([signal('missing', 'resolve', 1)], 'unknown_finding');
    fail([signal('f1', 'resolve', 1, { reviewRunId: 'run-2' })], 'review_run_mismatch');
    fail([signal('f1', 'resolve', 1, { findingId: undefined })], 'signal');
    fail([signal('f1', 'resolve', 1, { actorType: 'agent' })], 'signal');
    const first = signal('f1', 'resolve', 1);
    fail([first, { ...first, kind: 'dismiss' }], 'idempotency_conflict');
    fail([], 'duplicate_finding', [findings[0]!, findings[0]!]);
    fail([], 'finding', [{ findingId: 'f9', reviewRunId: 'run-1', agentId: '' }]);
  });
});
