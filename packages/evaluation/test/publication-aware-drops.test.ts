import { describe, expect, it } from 'vitest';
import {
  FeedbackAlertError,
  detectFeedbackAcceptanceDrops,
  type FeedbackAlertFinding,
  type FeedbackAlertRun,
} from '../src/feedback-alerts.js';
import { FeedbackPrecisionError } from '../src/feedback-precision.js';
import type {
  FeedbackFindingPublication,
  FeedbackRunPublication,
} from '../src/feedback-publication-cohorts.js';
import { detectPublicationAwareAcceptanceDrops } from '../src/publication-aware-drops.js';

const TENANT = 'tenant-alpha';
const T0 = '2026-11-03T11:00:00Z';
const T1 = '2026-11-03T12:00:00Z';
const T2 = '2026-11-03T13:00:00Z';
const T3 = '2026-11-03T14:00:00Z';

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

function pubRun(reviewRunId: string, publishedAt = T0): FeedbackRunPublication {
  return { reviewRunId, publishedAt };
}

function pubFinding(findingId: string, publishedAt = T0): FeedbackFindingPublication {
  return { findingId, publishedAt };
}

describe('detectPublicationAwareAcceptanceDrops', () => {
  it('detects drops caused by newly visible rejections and excludes unpublished and unchanged findings', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [
      makeFinding('f-1', 'run-1', 'dataguard'),
      makeFinding('f-2', 'run-1', 'dataguard'),
      makeFinding('f-3', 'run-1', 'dataguard'),
      makeFinding('f-late-rej', 'run-1', 'dataguard'),
      makeFinding('f-late-acc', 'run-1', 'dataguard'),
      makeFinding('f-unpub-rej', 'run-1', 'dataguard'),
    ];
    const signals = [
      // At T1: f-1 accepted, f-2 accepted, f-3 rejected -> 2/3 precision
      makeSignal('f-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('f-2', 'run-1', 'thumbs_up', '2026-11-03T11:20:00Z'),
      makeSignal('f-3', 'run-1', 'thumbs_down', '2026-11-03T11:30:00Z'),
      // Already rejected before T1, but f-late-rej becomes visible at T2
      makeSignal('f-late-rej', 'run-1', 'thumbs_down', '2026-11-03T11:35:00Z'),
      // Becomes visible at T2 with thumbs_up (not a drop driver)
      makeSignal('f-late-acc', 'run-1', 'thumbs_up', '2026-11-03T12:15:00Z'),
      // Still unpublished at T2 (published at T3)
      makeSignal('f-unpub-rej', 'run-1', 'thumbs_down', '2026-11-03T12:20:00Z'),
    ];
    const runPublications = [pubRun('run-1', T0)];
    const findingPublications = [
      pubFinding('f-1', T0),
      pubFinding('f-2', T0),
      pubFinding('f-3', T0),
      pubFinding('f-late-rej', T2),
      pubFinding('f-late-acc', T2),
      pubFinding('f-unpub-rej', T3),
    ];

    const result = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications,
      findingPublications,
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 3 },
    });

    // T1: 2 accepted, 1 rejected (2/3 ≈ 0.6667)
    // T2: f-1, f-2, f-late-acc accepted (3), f-3, f-late-rej rejected (2) -> 3/5 = 0.6
    // Wait: 2/3 - 3/5 = 1/15 ≈ 0.0667. Use tolerance 0.05 to trigger.
    expect(result.candidates).toEqual([]);

    const triggered = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications,
      findingPublications,
      boundaries: [T1, T2],
      options: { tolerance: 0.05, minimumDecisions: 3 },
    });

    expect(triggered.candidates).toHaveLength(1);
    const candidate = triggered.candidates[0]!;
    expect(candidate.previous.findings).toBe(3);
    expect(candidate.previous.accepted).toBe(2);
    expect(candidate.previous.rejected).toBe(1);
    expect(candidate.current.findings).toBe(5);
    expect(candidate.current.accepted).toBe(3);
    expect(candidate.current.rejected).toBe(2);
    expect(candidate.findingIds).toEqual(['f-late-rej']);
  });

  it('tracks simultaneous model revisions independently by full group key', () => {
    const runs = [makeRun('run-1', 'standard')];
    const rev1 = {
      reviewRunId: 'run-1',
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      modelRevision: 'rev-1',
    };
    const rev2 = {
      reviewRunId: 'run-1',
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      modelRevision: 'rev-2',
    };
    const findings = [
      makeFinding('r1-1', 'run-1', 'dataguard', rev1),
      makeFinding('r1-2', 'run-1', 'dataguard', rev1),
      makeFinding('r1-3', 'run-1', 'dataguard', rev1),
      makeFinding('r2-1', 'run-1', 'dataguard', rev2),
      makeFinding('r2-2', 'run-1', 'dataguard', rev2),
      makeFinding('r2-3', 'run-1', 'dataguard', rev2),
    ];
    const signals = [
      // rev-1 drops: 2/2 -> 1/3
      makeSignal('r1-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('r1-2', 'run-1', 'thumbs_up', '2026-11-03T11:20:00Z'),
      makeSignal('r1-2', 'run-1', 'thumbs_down', '2026-11-03T12:10:00Z'),
      makeSignal('r1-3', 'run-1', 'thumbs_down', '2026-11-03T12:20:00Z'),
      // rev-2 stays 2/2
      makeSignal('r2-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('r2-2', 'run-1', 'thumbs_up', '2026-11-03T11:20:00Z'),
    ];
    const result = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications: [pubRun('run-1', T0)],
      findingPublications: findings.map((f) =>
        pubFinding(f.findingId, f.findingId === 'r1-3' ? T2 : T0),
      ),
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 2 },
    });

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]!.previous.modelRevision).toBe('rev-1');
    expect(result.candidates[0]!.findingIds).toEqual(['r1-2', 'r1-3']);
  });

  it('excludes findings belonging to a late-published run until the run is visible', () => {
    const runs = [makeRun('run-early', 'standard'), makeRun('run-late', 'standard')];
    const findings = [
      makeFinding('e-1', 'run-early', 'dataguard'),
      makeFinding('e-2', 'run-early', 'dataguard'),
      makeFinding('l-1', 'run-late', 'dataguard'),
      makeFinding('l-2', 'run-late', 'dataguard'),
    ];
    const signals = [
      makeSignal('e-1', 'run-early', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('e-2', 'run-early', 'thumbs_up', '2026-11-03T11:20:00Z'),
      // Findings of run-late have publishedAt=T0 and signals before T1,
      // but run-late itself is not published until T2.
      makeSignal('l-1', 'run-late', 'thumbs_down', '2026-11-03T11:30:00Z'),
      makeSignal('l-2', 'run-late', 'thumbs_down', '2026-11-03T11:40:00Z'),
    ];
    const result = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications: [pubRun('run-early', T0), pubRun('run-late', T2)],
      findingPublications: findings.map((f) => pubFinding(f.findingId, T0)),
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 2 },
    });

    expect(result.candidates).toHaveLength(1);
    const candidate = result.candidates[0]!;
    expect(candidate.previous.findings).toBe(2);
    expect(candidate.previous.precision).toBe(1);
    expect(candidate.current.findings).toBe(4);
    expect(candidate.current.precision).toBe(0.5);
    expect(candidate.findingIds).toEqual(['l-1', 'l-2']);
  });

  it('does not emit a candidate when a group has no prior observation at the first boundary', () => {
    const runs = [makeRun('run-a', 'standard'), makeRun('run-b', 'strict')];
    const findings = [
      makeFinding('a-1', 'run-a', 'dataguard'),
      makeFinding('a-2', 'run-a', 'dataguard'),
      makeFinding('b-1', 'run-b', 'dataguard'),
      makeFinding('b-2', 'run-b', 'dataguard'),
    ];
    const signals = [
      // Group A: already visible at T1, unchanged at T2 (1.0 -> 1.0)
      makeSignal('a-1', 'run-a', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('a-2', 'run-a', 'thumbs_up', '2026-11-03T11:20:00Z'),
      // Group B: absent at T1 (run-b published at T2), all rejected at T2
      makeSignal('b-1', 'run-b', 'thumbs_down', '2026-11-03T11:30:00Z'),
      makeSignal('b-2', 'run-b', 'thumbs_down', '2026-11-03T11:40:00Z'),
    ];
    const result = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications: [pubRun('run-a', T0), pubRun('run-b', T2)],
      findingPublications: findings.map((f) => pubFinding(f.findingId, T0)),
      boundaries: [T1, T2],
      options: { tolerance: 0, minimumDecisions: 1 },
    });

    expect(result.candidates).toEqual([]);
  });

  it('stays quiet on exact tolerance equality', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [
      makeFinding('f-1', 'run-1', 'dataguard'),
      makeFinding('f-2', 'run-1', 'dataguard'),
      makeFinding('f-3', 'run-1', 'dataguard'),
      makeFinding('f-4', 'run-1', 'dataguard'),
    ];
    const signals = [
      // T1: 3/4 = 0.75
      makeSignal('f-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('f-2', 'run-1', 'thumbs_up', '2026-11-03T11:20:00Z'),
      makeSignal('f-3', 'run-1', 'thumbs_up', '2026-11-03T11:30:00Z'),
      makeSignal('f-4', 'run-1', 'thumbs_down', '2026-11-03T11:40:00Z'),
      // T2: 2/4 = 0.50 (exact drop = 0.25)
      makeSignal('f-3', 'run-1', 'thumbs_down', '2026-11-03T12:10:00Z'),
    ];
    const result = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications: [pubRun('run-1', T0)],
      findingPublications: findings.map((f) => pubFinding(f.findingId, T0)),
      boundaries: [T1, T2],
      options: { tolerance: 0.25, minimumDecisions: 4 },
    });

    expect(result.candidates).toEqual([]);
  });

  it('preserves webhook redelivery deduplication and reopen verdict rules', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [
      makeFinding('f-redeliv', 'run-1', 'dataguard'),
      makeFinding('f-reopen', 'run-1', 'dataguard'),
    ];
    const signals = [
      // Redelivered webhook thumbs_up with same idempotencyKey keeps the earliest receipt
      makeSignal('f-redeliv', 'run-1', 'thumbs_up', '2026-11-03T12:10:00Z', {
        source: 'github_review_thread',
        idempotencyKey: 'dup-key',
      }),
      makeSignal('f-redeliv', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z', {
        source: 'github_review_thread',
        idempotencyKey: 'dup-key',
      }),
      // Unbacked resolve accepted at T1, then reopened at T2 -> undetermined (not in denominator at T2)
      makeSignal('f-reopen', 'run-1', 'resolve', '2026-11-03T11:15:00Z'),
      makeSignal('f-reopen', 'run-1', 'reopen', '2026-11-03T12:15:00Z'),
      // Add a third finding that is rejected at T2 so T2 meets minimumDecisions=2
      makeSignal('f-extra', 'run-1', 'thumbs_up', '2026-11-03T11:05:00Z'),
      makeSignal('f-extra', 'run-1', 'thumbs_down', '2026-11-03T12:05:00Z'),
    ];
    const allFindings = [...findings, makeFinding('f-extra', 'run-1', 'dataguard')];

    const result = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings: allFindings,
      signals,
      runs,
      runPublications: [pubRun('run-1', T0)],
      findingPublications: allFindings.map((f) => pubFinding(f.findingId, T0)),
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 2 },
    });

    expect(result.candidates).toHaveLength(1);
    const candidate = result.candidates[0]!;
    // T1: 3 accepted / 3 = 1.0
    // T2: f-redeliv accepted (1), f-extra rejected (1), f-reopen undetermined -> 1/2 = 0.5
    expect(candidate.previous.accepted).toBe(3);
    expect(candidate.current.accepted).toBe(1);
    expect(candidate.current.rejected).toBe(1);
    expect(candidate.current.undetermined).toBe(1);
    expect(candidate.findingIds).toEqual(['f-extra', 'f-reopen']);
  });

  it('produces identical results when boundaries and inputs are reversed', () => {
    const runs = [makeRun('run-1', 'standard'), makeRun('run-2', 'standard')];
    const findings = [
      makeFinding('f-1', 'run-1', 'dataguard'),
      makeFinding('f-2', 'run-1', 'dataguard'),
      makeFinding('f-3', 'run-2', 'dataguard'),
    ];
    const signals = [
      makeSignal('f-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('f-2', 'run-1', 'thumbs_up', '2026-11-03T11:20:00Z'),
      makeSignal('f-3', 'run-2', 'thumbs_down', '2026-11-03T11:30:00Z'),
    ];
    const runPublications = [pubRun('run-1', T0), pubRun('run-2', T2)];
    const findingPublications = findings.map((f) => pubFinding(f.findingId, T0));

    const forward = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications,
      findingPublications,
      boundaries: [T1, T2],
      options: { tolerance: 0.1, minimumDecisions: 2 },
    });
    const reversed = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings: [...findings].reverse(),
      signals: [...signals].reverse(),
      runs: [...runs].reverse(),
      runPublications: [...runPublications].reverse(),
      findingPublications: [...findingPublications].reverse(),
      boundaries: ['2026-11-03T15:00:00+02:00', '2026-11-03T12:00:00.000Z'],
      options: { tolerance: 0.1, minimumDecisions: 2 },
    });

    expect(reversed).toEqual(forward);
  });

  it('rejects cross-tenant findings, cross-tenant runs, and foreign signals', () => {
    const base = {
      tenantId: TENANT,
      runs: [makeRun('run-1', 'standard')],
      findings: [makeFinding('f-1', 'run-1', 'dataguard')],
      signals: [makeSignal('f-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z')],
      runPublications: [pubRun('run-1', T0)],
      findingPublications: [pubFinding('f-1', T0)],
      boundaries: [T1, T2] as [string, string],
      options: { tolerance: 0.1, minimumDecisions: 1 },
    };

    expect(() =>
      detectPublicationAwareAcceptanceDrops({
        ...base,
        findings: [makeFinding('f-1', 'run-1', 'dataguard', undefined, 'tenant-beta')],
      }),
    ).toThrow(FeedbackAlertError);

    expect(() =>
      detectPublicationAwareAcceptanceDrops({
        ...base,
        runs: [makeRun('run-1', 'standard', 'tenant-beta')],
      }),
    ).toThrow(FeedbackAlertError);

    expect(() =>
      detectPublicationAwareAcceptanceDrops({
        ...base,
        signals: [makeSignal('f-foreign', 'run-1', 'thumbs_down', '2026-11-03T11:20:00Z')],
      }),
    ).toThrow(FeedbackPrecisionError);
  });

  it('returns frozen immutable evidence and matches the fixed detector when all records were already visible', () => {
    const runs = [makeRun('run-1', 'standard')];
    const findings = [
      makeFinding('f-1', 'run-1', 'dataguard'),
      makeFinding('f-2', 'run-1', 'dataguard'),
      makeFinding('f-3', 'run-1', 'dataguard'),
    ];
    const signals = [
      makeSignal('f-1', 'run-1', 'thumbs_up', '2026-11-03T11:10:00Z'),
      makeSignal('f-2', 'run-1', 'thumbs_up', '2026-11-03T11:20:00Z'),
      makeSignal('f-3', 'run-1', 'thumbs_up', '2026-11-03T11:30:00Z'),
      makeSignal('f-2', 'run-1', 'thumbs_down', '2026-11-03T12:10:00Z'),
    ];
    const fixed = detectFeedbackAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 2 },
    });
    const pubAware = detectPublicationAwareAcceptanceDrops({
      tenantId: TENANT,
      findings,
      signals,
      runs,
      runPublications: [pubRun('run-1', T0)],
      findingPublications: findings.map((f) => pubFinding(f.findingId, T0)),
      boundaries: [T1, T2],
      options: { tolerance: 0.2, minimumDecisions: 2 },
    });

    expect(pubAware).toEqual(fixed);
    expect(Object.isFrozen(pubAware)).toBe(true);
    expect(Object.isFrozen(pubAware.candidates)).toBe(true);
    const candidate = pubAware.candidates[0]!;
    expect(Object.isFrozen(candidate)).toBe(true);
    expect(Object.isFrozen(candidate.previous)).toBe(true);
    expect(Object.isFrozen(candidate.current)).toBe(true);
    expect(Object.isFrozen(candidate.findingIds)).toBe(true);
  });
});
