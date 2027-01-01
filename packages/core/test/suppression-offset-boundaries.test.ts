import { describe, expect, it } from 'vitest';
import {
  CapturedFeedbackSignalSchema,
  createLearnedSuppression,
  matchLearnedSuppression,
  type CapturedFeedbackSignal,
  type LearnedSuppression,
} from '../src/index.js';

type OffsetFormatOptions = {
  /** Use explicit `Z`, `+00:00`, or `-00:00` when offsetMinutes is 0. */
  zeroStyle?: 'Z' | '+00:00' | '-00:00' | undefined;
  /** Number of fractional second digits to emit (0–3). Defaults to 3. */
  fractionDigits?: 0 | 1 | 2 | 3 | undefined;
};

/**
 * Independently formats an integer UTC epoch millisecond with an explicit UTC offset,
 * without delegating back to `Date.parse`.
 */
function formatWithOffset(
  epochMs: number,
  offsetMinutes: number,
  options: OffsetFormatOptions = {},
): string {
  const { zeroStyle = 'Z', fractionDigits = 3 } = options;
  const shifted = new Date(epochMs + offsetMinutes * 60_000);
  const year = String(shifted.getUTCFullYear()).padStart(4, '0');
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = String(shifted.getUTCHours()).padStart(2, '0');
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
  const second = String(shifted.getUTCSeconds()).padStart(2, '0');
  const millis = String(shifted.getUTCMilliseconds()).padStart(3, '0');

  const fraction = fractionDigits === 0 ? '' : `.${millis.slice(0, fractionDigits)}`;
  let offset: string;
  if (offsetMinutes === 0) {
    offset = zeroStyle;
  } else {
    const sign = offsetMinutes > 0 ? '+' : '-';
    const abs = Math.abs(offsetMinutes);
    const oh = String(Math.floor(abs / 60)).padStart(2, '0');
    const om = String(abs % 60).padStart(2, '0');
    offset = `${sign}${oh}:${om}`;
  }
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${fraction}${offset}`;
}

const baseScope = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  agentId: 'agent-1',
  fingerprint: 'fp-1',
};

type TimelineRule = {
  record: LearnedSuppression;
  startsAtMs: number;
  expiresAtMs: number;
  revokedAtMs?: number;
};

/**
 * Independent integer millisecond oracle for suppression matching.
 */
function expectedAuditId(
  rule: TimelineRule,
  candidate: typeof baseScope,
  atMs: number,
): string | null {
  const inScope =
    rule.record.tenantId === candidate.tenantId &&
    rule.record.repositoryId === candidate.repositoryId &&
    rule.record.agentId === candidate.agentId &&
    rule.record.fingerprint === candidate.fingerprint;
  if (!inScope) return null;
  if (atMs < rule.startsAtMs || atMs >= rule.expiresAtMs) return null;
  if (rule.revokedAtMs !== undefined && atMs >= rule.revokedAtMs) return null;
  return rule.record.auditEventId;
}

function makeFeedback(
  occurredAt: string,
  overrides: Partial<CapturedFeedbackSignal> = {},
): CapturedFeedbackSignal {
  return CapturedFeedbackSignalSchema.parse({
    findingId: 'finding-1',
    reviewRunId: 'run-1',
    kind: 'thumbs_down',
    source: 'github_reaction',
    actorType: 'user',
    actorId: 'reviewer-1',
    occurredAt,
    idempotencyKey: 'feedback-key-1',
    ...overrides,
  });
}

function makeRuleInput(
  feedback: CapturedFeedbackSignal,
  startsAt: string,
  expiresAt: string,
  extra: {
    auditEventId?: string;
    revokedAt?: string;
    repositoryId?: string;
  } = {},
) {
  return {
    ...baseScope,
    ...(extra.repositoryId === undefined ? {} : { repositoryId: extra.repositoryId }),
    findingId: feedback.findingId,
    reviewRunId: feedback.reviewRunId,
    feedback,
    auditEventId: extra.auditEventId ?? 'audit-1',
    startsAt,
    expiresAt,
    ...(extra.revokedAt === undefined ? {} : { revokedAt: extra.revokedAt }),
  };
}

const evalOffsets: ReadonlyArray<{ offsetMinutes: number; zeroStyle?: 'Z' | '+00:00' | '-00:00' }> =
  [
    { offsetMinutes: 0, zeroStyle: 'Z' },
    { offsetMinutes: 0, zeroStyle: '+00:00' },
    { offsetMinutes: 0, zeroStyle: '-00:00' },
    { offsetMinutes: -720 }, // -12:00
    { offsetMinutes: -300 }, // -05:00
    { offsetMinutes: -210 }, // -03:30
    { offsetMinutes: 120 }, // +02:00
    { offsetMinutes: 330 }, // +05:30
    { offsetMinutes: 345 }, // +05:45
    { offsetMinutes: 540 }, // +09:00
    { offsetMinutes: 840 }, // +14:00
  ];

describe('learned suppression offset boundary timeline', () => {
  it('matches across a year boundary when every field uses a different UTC offset', () => {
    const feedbackAtMs = Date.UTC(2025, 11, 31, 23, 30, 0, 0);
    const startsAtMs = Date.UTC(2025, 11, 31, 23, 59, 59, 999);
    const expiresAtMs = Date.UTC(2026, 0, 1, 0, 0, 0, 500);

    const feedback = makeFeedback(formatWithOffset(feedbackAtMs, 840)); // 2026-01-01T13:30:00.000+14:00
    const startsAt = formatWithOffset(startsAtMs, -720); // 2025-12-31T11:59:59.999-12:00
    const expiresAt = formatWithOffset(expiresAtMs, 330); // 2026-01-01T05:30:00.500+05:30

    const record = createLearnedSuppression(
      makeRuleInput(feedback, startsAt, expiresAt, { auditEventId: 'audit-year' }),
    );
    const timelineRule: TimelineRule = { record, startsAtMs, expiresAtMs };

    const probes = [
      startsAtMs - 1,
      startsAtMs,
      startsAtMs + 1, // exact UTC year rollover: 2026-01-01T00:00:00.000Z
      expiresAtMs - 1,
      expiresAtMs,
      expiresAtMs + 1,
    ];

    for (const atMs of probes) {
      const expected = expectedAuditId(timelineRule, baseScope, atMs);
      for (const spec of evalOffsets) {
        const at = formatWithOffset(atMs, spec.offsetMinutes, { zeroStyle: spec.zeroStyle });
        expect(matchLearnedSuppression(record, baseScope, at)).toBe(expected);
      }
    }
  });

  it('matches across a leap-day boundary when every field uses a different UTC offset', () => {
    const feedbackAtMs = Date.UTC(2024, 1, 28, 22, 0, 0, 0);
    const startsAtMs = Date.UTC(2024, 1, 28, 23, 59, 59, 999);
    const expiresAtMs = Date.UTC(2024, 2, 1, 0, 0, 0, 0);

    const feedback = makeFeedback(formatWithOffset(feedbackAtMs, 345), {
      kind: 'dismiss',
      source: 'command',
      idempotencyKey: 'feedback-leap-1',
    }); // 2024-02-29T03:45:00.000+05:45
    const startsAt = formatWithOffset(startsAtMs, -210); // 2024-02-28T20:29:59.999-03:30
    const expiresAt = formatWithOffset(expiresAtMs, 120); // 2024-03-01T02:00:00.000+02:00

    const record = createLearnedSuppression(
      makeRuleInput(feedback, startsAt, expiresAt, { auditEventId: 'audit-leap' }),
    );
    const timelineRule: TimelineRule = { record, startsAtMs, expiresAtMs };

    const probes = [
      startsAtMs - 1,
      startsAtMs,
      Date.UTC(2024, 1, 29, 0, 0, 0, 0),
      Date.UTC(2024, 1, 29, 12, 0, 0, 0),
      expiresAtMs - 1,
      expiresAtMs,
      expiresAtMs + 1,
    ];

    for (const atMs of probes) {
      const expected = expectedAuditId(timelineRule, baseScope, atMs);
      for (const spec of evalOffsets) {
        const at = formatWithOffset(atMs, spec.offsetMinutes, { zeroStyle: spec.zeroStyle });
        expect(matchLearnedSuppression(record, baseScope, at)).toBe(expected);
      }
    }
  });

  it('treats equal instants written with different offsets and fractional digits identically', () => {
    const feedbackAtMs = Date.UTC(2026, 5, 15, 10, 0, 0, 500);
    const startsAtMs = Date.UTC(2026, 5, 15, 11, 0, 0, 0);
    const expiresAtMs = Date.UTC(2026, 5, 15, 12, 0, 0, 500);

    const feedback = makeFeedback(
      formatWithOffset(feedbackAtMs, -300, { fractionDigits: 1 }), // .5-05:00
      { kind: 'false_positive', source: 'api', idempotencyKey: 'feedback-eq-1' },
    );
    const record = createLearnedSuppression(
      makeRuleInput(
        feedback,
        formatWithOffset(startsAtMs, 0, { zeroStyle: '-00:00', fractionDigits: 0 }),
        formatWithOffset(expiresAtMs, 330, { fractionDigits: 2 }), // .50+05:30
        { auditEventId: 'audit-eq' },
      ),
    );

    const startRepresentations = [
      formatWithOffset(startsAtMs, 0, { zeroStyle: 'Z', fractionDigits: 0 }),
      formatWithOffset(startsAtMs, 0, { zeroStyle: 'Z', fractionDigits: 1 }),
      formatWithOffset(startsAtMs, 0, { zeroStyle: 'Z', fractionDigits: 2 }),
      formatWithOffset(startsAtMs, 0, { zeroStyle: 'Z', fractionDigits: 3 }),
      formatWithOffset(startsAtMs, 0, { zeroStyle: '+00:00', fractionDigits: 3 }),
      formatWithOffset(startsAtMs, 0, { zeroStyle: '-00:00', fractionDigits: 3 }),
      formatWithOffset(startsAtMs, -300, { fractionDigits: 3 }),
      formatWithOffset(startsAtMs, 330, { fractionDigits: 3 }),
      formatWithOffset(startsAtMs, 840, { fractionDigits: 0 }),
      formatWithOffset(startsAtMs, -720, { fractionDigits: 2 }),
    ];

    for (const repr of startRepresentations) {
      expect(matchLearnedSuppression(record, baseScope, repr)).toBe('audit-eq');
    }

    const expiryRepresentations = [
      formatWithOffset(expiresAtMs, 0, { zeroStyle: 'Z', fractionDigits: 1 }),
      formatWithOffset(expiresAtMs, 0, { zeroStyle: '+00:00', fractionDigits: 2 }),
      formatWithOffset(expiresAtMs, 0, { zeroStyle: '-00:00', fractionDigits: 3 }),
      formatWithOffset(expiresAtMs, -300, { fractionDigits: 1 }),
      formatWithOffset(expiresAtMs, 330, { fractionDigits: 3 }),
    ];

    for (const repr of expiryRepresentations) {
      expect(matchLearnedSuppression(record, baseScope, repr)).toBeNull();
    }
    expect(matchLearnedSuppression(record, baseScope, formatWithOffset(expiresAtMs - 1, 540))).toBe(
      'audit-eq',
    );
  });

  it('handles revocation exactly at activation, one millisecond before, and mid-window', () => {
    const feedbackAtMs = Date.UTC(2025, 11, 31, 20, 0, 0, 0);
    const startsAtMs = Date.UTC(2026, 0, 1, 0, 0, 0, 0);
    const expiresAtMs = Date.UTC(2026, 0, 1, 2, 0, 0, 0);

    const feedback = makeFeedback(formatWithOffset(feedbackAtMs, 540)); // 2026-01-01T05:00:00.000+09:00
    const startsAt = formatWithOffset(startsAtMs, 0, { zeroStyle: 'Z' });
    const expiresAt = formatWithOffset(expiresAtMs, -300);

    // Revoked at exact activation instant using a different UTC offset.
    const revokedAtStart = createLearnedSuppression(
      makeRuleInput(feedback, startsAt, expiresAt, {
        auditEventId: 'audit-revoked-at-start',
        revokedAt: formatWithOffset(startsAtMs, 330), // 2026-01-01T05:30:00.000+05:30
      }),
    );
    const revokedAtStartTimeline: TimelineRule = {
      record: revokedAtStart,
      startsAtMs,
      expiresAtMs,
      revokedAtMs: startsAtMs,
    };
    for (const atMs of [startsAtMs - 1, startsAtMs, startsAtMs + 1, expiresAtMs - 1, expiresAtMs]) {
      const expected = expectedAuditId(revokedAtStartTimeline, baseScope, atMs);
      expect(expected).toBeNull();
      for (const spec of evalOffsets) {
        const at = formatWithOffset(atMs, spec.offsetMinutes, { zeroStyle: spec.zeroStyle });
        expect(matchLearnedSuppression(revokedAtStart, baseScope, at)).toBeNull();
      }
    }

    // Revoked 1 ms before activation (written in a different offset) is rejected.
    expect(() =>
      createLearnedSuppression(
        makeRuleInput(feedback, startsAt, expiresAt, {
          auditEventId: 'audit-revoked-early',
          revokedAt: formatWithOffset(startsAtMs - 1, 330),
        }),
      ),
    ).toThrow();

    // Revoked mid-window (written in a different offset) stops matching at the exact ms.
    const revokedMidMs = Date.UTC(2026, 0, 1, 1, 0, 0, 0);
    const revokedMid = createLearnedSuppression(
      makeRuleInput(feedback, startsAt, expiresAt, {
        auditEventId: 'audit-revoked-mid',
        revokedAt: formatWithOffset(revokedMidMs, -210),
      }),
    );
    expect(
      matchLearnedSuppression(revokedMid, baseScope, formatWithOffset(revokedMidMs - 1, 840)),
    ).toBe('audit-revoked-mid');
    expect(
      matchLearnedSuppression(revokedMid, baseScope, formatWithOffset(revokedMidMs, 840)),
    ).toBeNull();
  });

  it('orders feedback by instant rather than lexical text order', () => {
    // Earlier instant that sorts LATER as text.
    const earlierInstant = '2026-01-01T05:00:00.000+05:30'; // UTC 2025-12-31T23:30:00.000Z
    const activation = '2025-12-31T23:45:00.000Z';
    const expiry = '2026-01-01T01:00:00.000Z';

    expect(earlierInstant > activation).toBe(true);
    expect(Date.parse(earlierInstant)).toBeLessThan(Date.parse(activation));

    const validRecord = createLearnedSuppression(
      makeRuleInput(makeFeedback(earlierInstant), activation, expiry, {
        auditEventId: 'audit-lexical-flip',
      }),
    );
    expect(matchLearnedSuppression(validRecord, baseScope, '2025-12-31T18:45:00.000-05:00')).toBe(
      'audit-lexical-flip',
    );

    // Converse: later instant (by 1 ms) that sorts EARLIER as text must be rejected.
    const laterInstant = '2025-12-31T19:00:00.001-05:00'; // UTC 2026-01-01T00:00:00.001Z
    const earlierActivation = '2026-01-01T00:00:00.000Z';

    expect(laterInstant < earlierActivation).toBe(true);
    expect(Date.parse(laterInstant)).toBeGreaterThan(Date.parse(earlierActivation));

    expect(() =>
      createLearnedSuppression(
        makeRuleInput(makeFeedback(laterInstant), earlierActivation, expiry, {
          auditEventId: 'audit-invalid-order',
        }),
      ),
    ).toThrow();
  });

  it('switches audit attribution atomically between two adjacent rules and rejects another repository', () => {
    const t0 = Date.UTC(2025, 11, 31, 22, 0, 0, 0);
    const boundary = Date.UTC(2026, 0, 1, 0, 0, 0, 0);
    const t2 = Date.UTC(2026, 0, 1, 2, 0, 0, 0);

    const feedbackA = makeFeedback(formatWithOffset(t0 - 60_000, 330), {
      findingId: 'finding-a',
      reviewRunId: 'run-a',
      idempotencyKey: 'feedback-a',
    });
    const feedbackB = makeFeedback(formatWithOffset(boundary - 60_000, 840), {
      findingId: 'finding-b',
      reviewRunId: 'run-b',
      kind: 'dismiss',
      source: 'command',
      idempotencyKey: 'feedback-b',
    });

    const ruleA = createLearnedSuppression(
      makeRuleInput(
        feedbackA,
        formatWithOffset(t0, -300),
        formatWithOffset(boundary, 540), // 2026-01-01T09:00:00.000+09:00
        { auditEventId: 'audit-rule-a' },
      ),
    );
    const ruleB = createLearnedSuppression(
      makeRuleInput(
        feedbackB,
        formatWithOffset(boundary, -300), // 2025-12-31T19:00:00.000-05:00
        formatWithOffset(t2, 120),
        { auditEventId: 'audit-rule-b' },
      ),
    );

    const timelineA: TimelineRule = { record: ruleA, startsAtMs: t0, expiresAtMs: boundary };
    const timelineB: TimelineRule = { record: ruleB, startsAtMs: boundary, expiresAtMs: t2 };
    const otherRepoCandidate = { ...baseScope, repositoryId: 'repo-2' };

    for (const atMs of [
      t0 - 1,
      t0,
      boundary - 2,
      boundary - 1,
      boundary,
      boundary + 1,
      t2 - 1,
      t2,
    ]) {
      const expectedA = expectedAuditId(timelineA, baseScope, atMs);
      const expectedB = expectedAuditId(timelineB, baseScope, atMs);

      // No gap and no overlap across the entire adjacent window.
      if (atMs >= t0 && atMs < t2) {
        expect((expectedA !== null) !== (expectedB !== null)).toBe(true);
      }

      for (const spec of evalOffsets) {
        const at = formatWithOffset(atMs, spec.offsetMinutes, { zeroStyle: spec.zeroStyle });
        expect(matchLearnedSuppression(ruleA, baseScope, at)).toBe(expectedA);
        expect(matchLearnedSuppression(ruleB, baseScope, at)).toBe(expectedB);

        // Near-match on another repository must never return an audit ID.
        expect(matchLearnedSuppression(ruleA, otherRepoCandidate, at)).toBeNull();
        expect(matchLearnedSuppression(ruleB, otherRepoCandidate, at)).toBeNull();
      }
    }
  });

  it('continues rejecting non-rejection feedback regardless of UTC offsets', () => {
    const feedbackAt = '2026-01-01T05:00:00.000+05:30';
    const startsAt = '2025-12-31T23:45:00.000Z';
    const expiresAt = '2026-01-01T02:00:00.000+02:00';

    for (const kind of ['override', 'thumbs_up'] as const) {
      const feedback = makeFeedback(feedbackAt, {
        kind,
        source: kind === 'override' ? 'github_review' : 'github_reaction',
        idempotencyKey: `feedback-${kind}`,
      });
      expect(() =>
        createLearnedSuppression(makeRuleInput(feedback, startsAt, expiresAt)),
      ).toThrow();
    }
  });
});
