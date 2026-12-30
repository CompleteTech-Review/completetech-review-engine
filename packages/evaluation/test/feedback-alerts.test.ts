import { describe, expect, it } from 'vitest';
import {
  FeedbackAlertError,
  detectFeedbackAcceptanceDrops,
  type FeedbackAlertFinding,
  type FeedbackAlertRun,
} from '../src/feedback-alerts.js';
import { FeedbackPrecisionError } from '../src/feedback-precision.js';

const TENANT = 'tenant-alpha';
const T1 = '2026-11-03T12:00:00Z';
const T2 = '2026-11-03T13:00:00Z';

let sequence = 0;

function makeFinding(
  findingId: string,
  reviewRunId: string,
  agentId: string,
  modelProvenance: FeedbackAlertFinding['modelProvenance'] = {
    reviewRunId,
    provider: 'anthropic',
    model: 'claude-sonnet-4',
    modelRevision: 'rev-1',
  },
  tenantId = TENANT,
): FeedbackAlertFinding {
  return { tenantId, findingId, reviewRunId, agentId, modelProvenance };
}

function makeRun(
  reviewRunId: string,
  preset: string | null = 'standard',
  tenantId = TENANT,
): FeedbackAlertRun {
  return { tenantId, reviewRunId, preset };
}

function makeSignal(
  findingId: string,
  reviewRunId: string,
  kind: string,
  occurredAt: string,
  extra: Record<string, unknown> = {},
) {
  sequence++;
  return {
    findingId,
    reviewRunId,
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'github:42',
    occurredAt,
    idempotencyKey: `sig-${sequence}`,
    ...extra,
  };
}

describe('detectFeedbackAcceptanceDrops', () => {
  it('derives affected finding IDs for interleaved models of one agent without cross-contamination', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [
      // Interleaved findings for the same agent across two models
      makeFinding('a-1', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
      makeFinding('b-1', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'openai',
        model: 'gpt-4o',
        modelRevision: 'rev-1',
      }),
      makeFinding('a-2', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
      makeFinding('b-2', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'openai',
        model: 'gpt-4o',
        modelRevision: 'rev-1',
      }),
      makeFinding('a-3', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
      makeFinding('b-3', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'openai',
        model: 'gpt-4o',
        modelRevision: 'rev-1',
      }),
      makeFinding('a-4', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
      makeFinding('a-5', 'run-1', 'dataguard', {
        reviewRunId: 'run-1',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
    ];

    const signals = [
      // Model A: 3 accepted, 1 rejected at T1 (0.75) -> 1 accepted, 3 rejected at T2 (0.25)
      makeSignal('a-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('a-2', 'run-1', 'thumbs_up', '2026-11-03T11:20:00Z'),
      makeSignal('a-3', 'run-1', 'thumbs_up', '2026-11-03T11:30:00Z'),
      makeSignal('a-4', 'run-1', 'thumbs_down', '2026-11-03T11:40:00Z'),
      // Drops in (T1, T2]: a-2 flips accepted->rejected, a-5 goes undetermined->rejected
      makeSignal('a-2', 'run-1', 'dismiss', '2026-11-03T12:20:00Z'),
      makeSignal('a-5', 'run-1', 'false_positive', '2026-11-03T12:30:00Z'),
      // a-3 is reopened (accepted -> undetermined) in (T1, T2]
      makeSignal('a-3', 'run-1', 'resolve', '2026-11-03T11:50:00Z'),
      makeSignal('a-3', 'run-1', 'reopen', '2026-11-03T12:40:00Z'),
      // Model B: 3 accepted at T1 (1.0), 3 accepted at T2 (1.0) — no drop
      makeSignal('b-1', 'run-1', 'thumbs_up', '2026-11-03T11:15:00Z'),
      makeSignal('b-2', 'run-1', 'thumbs_up', '2026-11-03T11:25:00Z'),
      makeSignal('b-3', 'run-1', 'thumbs_up', '2026-11-03T11:35:00Z'),
    ];

    const result = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 3 },
    });

    expect(result.tenantId).toBe(TENANT);
    expect(result.previousAsOf).toBe(T1);
    expect(result.currentAsOf).toBe(T2);
    expect(result.candidates).toHaveLength(1);
    const candidate = result.candidates[0]!;
    expect(candidate.previous).toMatchObject({
      agentId: 'dataguard',
      preset: 'standard',
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      modelRevision: 'rev-1',
      accepted: 3,
      rejected: 1,
      undetermined: 1,
      precision: 0.75,
      asOf: T1,
    });
    expect(candidate.current).toMatchObject({
      agentId: 'dataguard',
      preset: 'standard',
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      modelRevision: 'rev-1',
      accepted: 2,
      rejected: 3,
      undetermined: 0,
      precision: 0.4,
      asOf: T2,
    });
    expect(candidate.drop).toBeCloseTo(0.35, 12);
    // a-1 (unchanged accepted), a-4 (unchanged rejected), and b-* (other model) must not appear
    // a-3 had thumbs_up before resolve, so reopen only cleared resolve and kept thumbs_up!
    expect(candidate.findingIds).toEqual(['a-2', 'a-5']);
  });

  it('keeps changed model revisions strictly separate', () => {
    const runs = [makeRun('run-v1', 'deep'), makeRun('run-v2', 'deep')];
    const findings = [
      makeFinding('v1-f1', 'run-v1', 'dataguard', {
        reviewRunId: 'run-v1',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
      makeFinding('v1-f2', 'run-v1', 'dataguard', {
        reviewRunId: 'run-v1',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
      makeFinding('v2-f1', 'run-v2', 'dataguard', {
        reviewRunId: 'run-v2',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-2',
      }),
      makeFinding('v2-f2', 'run-v2', 'dataguard', {
        reviewRunId: 'run-v2',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-2',
      }),
    ];
    const signals = [
      // rev-1: 2/2 accepted at T1 -> 1/2 accepted at T2 (drop 0.5)
      makeSignal('v1-f1', 'run-v1', 'resolve', '2026-11-03T11:00:00Z'),
      makeSignal('v1-f2', 'run-v1', 'resolve', '2026-11-03T11:05:00Z'),
      makeSignal('v1-f2', 'run-v1', 'dismiss', '2026-11-03T12:15:00Z'),
      // rev-2: 2/2 accepted at T1 -> 0/2 accepted at T2 (drop 1.0)
      makeSignal('v2-f1', 'run-v2', 'resolve', '2026-11-03T11:00:00Z'),
      makeSignal('v2-f2', 'run-v2', 'resolve', '2026-11-03T11:05:00Z'),
      makeSignal('v2-f1', 'run-v2', 'false_positive', '2026-11-03T12:10:00Z'),
      makeSignal('v2-f2', 'run-v2', 'thumbs_down', '2026-11-03T12:20:00Z'),
    ];

    const result = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.1, minimumDecisions: 2 },
    });

    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      previous: { modelRevision: 'rev-1', precision: 1 },
      current: { modelRevision: 'rev-1', precision: 0.5 },
      drop: 0.5,
      findingIds: ['v1-f2'],
    });
    expect(result.candidates[1]).toMatchObject({
      previous: { modelRevision: 'rev-2', precision: 1 },
      current: { modelRevision: 'rev-2', precision: 0 },
      drop: 1,
      findingIds: ['v2-f1', 'v2-f2'],
    });
  });

  it('deduplicates signals and preserves earliest receipt time for thread redeliveries', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [
      makeFinding('f1', 'run-1', 'agent'),
      makeFinding('f2', 'run-1', 'agent'),
      makeFinding('f3', 'run-1', 'agent'),
      makeFinding('f4', 'run-1', 'agent'),
    ];
    const threadResolve = makeSignal('f1', 'run-1', 'resolve', '2026-11-03T11:00:00Z', {
      source: 'github_review_thread',
      idempotencyKey: 'thread-resolve-1',
    });
    const redeliveredAfterDismiss = {
      ...threadResolve,
      occurredAt: '2026-11-03T12:55:00Z',
    };
    const exactDuplicate = makeSignal('f3', 'run-1', 'thumbs_up', '2026-11-03T11:05:00Z', {
      idempotencyKey: 'dup-1',
    });

    const signals = [
      threadResolve,
      makeSignal('f2', 'run-1', 'thumbs_up', '2026-11-03T11:02:00Z'),
      exactDuplicate,
      { ...exactDuplicate },
      makeSignal('f4', 'run-1', 'thumbs_down', '2026-11-03T11:06:00Z'),
      // Dismiss f1 after T1; redelivered threadResolve at 12:55 must NOT reverse the dismiss
      makeSignal('f1', 'run-1', 'dismiss', '2026-11-03T12:20:00Z'),
      redeliveredAfterDismiss,
      // Duplicate the dismiss too
      makeSignal('f2', 'run-1', 'thumbs_down', '2026-11-03T12:25:00Z', {
        idempotencyKey: 'dismiss-f2',
      }),
      makeSignal('f2', 'run-1', 'thumbs_down', '2026-11-03T12:25:00Z', {
        idempotencyKey: 'dismiss-f2',
      }),
    ];

    const result = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 4 },
    });

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      previous: { accepted: 3, rejected: 1, precision: 0.75 },
      current: { accepted: 1, rejected: 3, precision: 0.25 },
      drop: 0.5,
      findingIds: ['f1', 'f2'],
    });
  });

  it('ignores late feedback after the current boundary and handles reversals within the window', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [
      makeFinding('f1', 'run-1', 'agent'),
      makeFinding('f2', 'run-1', 'agent'),
      makeFinding('f3', 'run-1', 'agent'),
      makeFinding('f4', 'run-1', 'agent'),
    ];
    const signals = [
      makeSignal('f1', 'run-1', 'resolve', '2026-11-03T11:00:00Z'),
      makeSignal('f2', 'run-1', 'resolve', '2026-11-03T11:01:00Z'),
      makeSignal('f3', 'run-1', 'resolve', '2026-11-03T11:02:00Z'),
      makeSignal('f4', 'run-1', 'thumbs_up', '2026-11-03T11:03:00Z'),
      // f1: reopened in window (no earlier other verdict) -> accepted -> undetermined (affected)
      makeSignal('f1', 'run-1', 'reopen', '2026-11-03T12:10:00Z'),
      // f2: dismissed in window -> accepted -> rejected (affected), then reversed LATE after T2 (ignored)
      makeSignal('f2', 'run-1', 'dismiss', '2026-11-03T12:15:00Z'),
      makeSignal('f2', 'run-1', 'thumbs_up', '2026-11-03T14:00:00Z'),
      // f3: dismissed at 12:20 then reversed back to accepted at 12:30 (within window) -> NOT affected
      makeSignal('f3', 'run-1', 'dismiss', '2026-11-03T12:20:00Z'),
      makeSignal('f3', 'run-1', 'thumbs_up', '2026-11-03T12:30:00Z'),
      // f4: dismissed LATE after T2 -> ignored
      makeSignal('f4', 'run-1', 'dismiss', '2026-11-03T13:00:00.0001Z'),
    ];

    const result = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 3 },
    });

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      previous: { accepted: 4, rejected: 0, undetermined: 0, precision: 1 },
      current: { accepted: 2, rejected: 1, undetermined: 1, precision: 2 / 3 },
      findingIds: ['f1', 'f2'],
    });
  });

  it('does not alert when precision drop equals tolerance exactly', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = Array.from({ length: 10 }, (_, idx) =>
      makeFinding(`f-${idx}`, 'run-1', 'agent'),
    );
    const signals = [
      // T1: 8 accepted, 2 rejected (0.8)
      ...findings
        .slice(0, 8)
        .map((f) => makeSignal(f.findingId, 'run-1', 'thumbs_up', '2026-11-03T11:00:00Z')),
      ...findings
        .slice(8)
        .map((f) => makeSignal(f.findingId, 'run-1', 'thumbs_down', '2026-11-03T11:00:00Z')),
      // T2: 5 accepted, 5 rejected (0.5) -> exact drop is 0.3
      ...findings
        .slice(0, 3)
        .map((f) => makeSignal(f.findingId, 'run-1', 'dismiss', '2026-11-03T12:30:00Z')),
    ];

    const exact = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.3, minimumDecisions: 10 },
    });
    expect(exact.candidates).toEqual([]);

    const below = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.299999, minimumDecisions: 10 },
    });
    expect(below.candidates).toHaveLength(1);
    expect(below.candidates[0]?.findingIds).toEqual(['f-0', 'f-1', 'f-2']);
  });

  it('ignores groups with missing provenance or preset without leaking their finding IDs', () => {
    const runs = [makeRun('run-full', 'standard'), makeRun('run-no-preset', null)];
    const findings = [
      makeFinding('no-prov-1', 'run-full', 'agent', null),
      makeFinding('no-prov-2', 'run-full', 'agent', null),
      makeFinding('no-rev-1', 'run-full', 'agent', {
        reviewRunId: 'run-full',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: null,
      }),
      makeFinding('no-rev-2', 'run-full', 'agent', {
        reviewRunId: 'run-full',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: null,
      }),
      makeFinding('no-preset-1', 'run-no-preset', 'agent', {
        reviewRunId: 'run-no-preset',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
      makeFinding('no-preset-2', 'run-no-preset', 'agent', {
        reviewRunId: 'run-no-preset',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        modelRevision: 'rev-1',
      }),
    ];
    const signals = findings.flatMap((f) => [
      makeSignal(f.findingId, f.reviewRunId, 'thumbs_up', '2026-11-03T11:00:00Z'),
      makeSignal(f.findingId, f.reviewRunId, 'thumbs_down', '2026-11-03T12:30:00Z'),
    ]);

    const result = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0, minimumDecisions: 1 },
    });

    expect(result.candidates).toEqual([]);
  });

  it('ignores non-user signals and neutral override signals', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [makeFinding('f1', 'run-1', 'agent'), makeFinding('f2', 'run-1', 'agent')];
    const signals = [
      makeSignal('f1', 'run-1', 'thumbs_up', '2026-11-03T11:00:00Z'),
      makeSignal('f2', 'run-1', 'thumbs_up', '2026-11-03T11:00:00Z'),
      makeSignal('f1', 'run-1', 'dismiss', '2026-11-03T12:10:00Z', { actorType: 'github_app' }),
      makeSignal('f2', 'run-1', 'false_positive', '2026-11-03T12:15:00Z', { actorType: 'system' }),
      makeSignal('f2', 'run-1', 'override', '2026-11-03T12:20:00Z'),
    ];

    const result = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0, minimumDecisions: 2 },
    });

    expect(result.candidates).toEqual([]);
  });

  it('produces identical results regardless of boundary or input order', () => {
    const runs = [makeRun('run-1', 'standard')];
    const f1 = makeFinding('f1', 'run-1', 'beta');
    const f2 = makeFinding('f2', 'run-1', 'beta');
    const f3 = makeFinding('f3', 'run-1', 'alpha');
    const f4 = makeFinding('f4', 'run-1', 'alpha');
    const signals = [
      makeSignal('f1', 'run-1', 'thumbs_up', '2026-11-03T11:00:00Z'),
      makeSignal('f2', 'run-1', 'thumbs_up', '2026-11-03T11:01:00Z'),
      makeSignal('f1', 'run-1', 'dismiss', '2026-11-03T12:10:00Z'),
      makeSignal('f3', 'run-1', 'thumbs_up', '2026-11-03T11:00:00Z'),
      makeSignal('f4', 'run-1', 'thumbs_up', '2026-11-03T11:01:00Z'),
      makeSignal('f4', 'run-1', 'dismiss', '2026-11-03T12:10:00Z'),
    ];

    const forward = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings: [f1, f2, f3, f4],
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.1, minimumDecisions: 2 },
    });
    const reversed = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings: [f4, f2, f3, f1],
      signals: [...signals].reverse(),
      runs,
      boundaries: [T2, T1],
      options: { tolerance: 0.1, minimumDecisions: 2 },
    });

    expect(reversed).toEqual(forward);
    expect(forward.candidates.map((c) => c.previous.agentId)).toEqual(['alpha', 'beta']);
  });

  it('refuses unauthorized or cross-tenant inputs without returning candidates', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [makeFinding('f1', 'run-1', 'agent')];
    const signals = [
      makeSignal('f1', 'run-1', 'thumbs_up', '2026-11-03T11:00:00Z'),
      makeSignal('f1', 'run-1', 'dismiss', '2026-11-03T12:30:00Z'),
    ];

    for (const badTenant of ['', '   ']) {
      expect(() =>
        detectFeedbackAcceptanceDrops({
          tenantId: badTenant,
          findings,
          signals,
          runs,
          boundaries: [T1, T2],
          options: { tolerance: 0, minimumDecisions: 1 },
        }),
      ).toThrow(FeedbackAlertError);
    }

    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings: [makeFinding('f1', 'run-1', 'agent', undefined, 'other-tenant')],
        signals,
        runs,
        boundaries: [T1, T2],
        options: { tolerance: 0, minimumDecisions: 1 },
      }),
    ).toThrow(FeedbackAlertError);

    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings,
        signals,
        runs: [makeRun('run-1', 'standard', 'other-tenant')],
        boundaries: [T1, T2],
        options: { tolerance: 0, minimumDecisions: 1 },
      }),
    ).toThrow(FeedbackAlertError);

    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings,
        signals: [
          ...signals,
          makeSignal('other-tenant-finding', 'other-run', 'dismiss', '2026-11-03T12:40:00Z'),
        ],
        runs,
        boundaries: [T1, T2],
        options: { tolerance: 0, minimumDecisions: 1 },
      }),
    ).toThrow(FeedbackPrecisionError);
  });

  it('rejects invalid boundaries, options, and conflicting duplicate signals', () => {
    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings: [],
        signals: [],
        runs: [],
        boundaries: [T1] as unknown as [string, string],
        options: { tolerance: 0.1, minimumDecisions: 1 },
      }),
    ).toThrow(FeedbackAlertError);

    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings: [],
        signals: [],
        runs: [],
        boundaries: [T1, T2],
        options: { tolerance: -0.1, minimumDecisions: 1 },
      }),
    ).toThrow(FeedbackAlertError);

    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings: [],
        signals: [],
        runs: [],
        boundaries: [T1, T2],
        options: { tolerance: 0.1, minimumDecisions: 0 },
      }),
    ).toThrow(FeedbackAlertError);

    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings: [],
        signals: [],
        runs: [],
        boundaries: [T1, '2026-11-03T12:00:00.000Z'],
        options: { tolerance: 0.1, minimumDecisions: 1 },
      }),
    ).toThrow(FeedbackPrecisionError);

    const run = makeRun('run-1', 'standard');
    const finding = makeFinding('f1', 'run-1', 'agent');
    const sig = makeSignal('f1', 'run-1', 'thumbs_up', '2026-11-03T11:00:00Z', {
      idempotencyKey: 'conflict-key',
    });
    expect(() =>
      detectFeedbackAcceptanceDrops({
        tenantId: TENANT,
        findings: [finding],
        signals: [sig, { ...sig, occurredAt: '2026-11-03T11:05:00Z' }],
        runs: [run],
        boundaries: [T1, T2],
        options: { tolerance: 0, minimumDecisions: 1 },
      }),
    ).toThrow(FeedbackPrecisionError);
  });
});
