import { describe, expect, it } from 'vitest';
import { FeedbackPrecisionError, type FeedbackFinding } from '../src/feedback-precision.js';
import {
  scoreFeedbackPrecisionPublicationCohorts,
  type FeedbackFindingPublication,
  type FeedbackRunPublication,
} from '../src/feedback-publication-cohorts.js';
import {
  FeedbackVerdictTransitionError,
  type FeedbackVerdict,
} from '../src/feedback-verdict-transitions.js';
import {
  reportPublishedFeedbackTransitions,
  type AgentPublishedFeedbackTransitions,
  type PublishedFeedbackTransitionsReport,
} from '../src/published-feedback-transitions.js';

let sequence = 0;
function signal(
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
    actorId: 'github:7',
    occurredAt,
    idempotencyKey: `k-${sequence}`,
    ...extra,
  };
}

function assertReconciles(agent: AgentPublishedFeedbackTransitions): void {
  const delta: Record<FeedbackVerdict, number> = {
    accepted: 0,
    rejected: 0,
    undetermined: 0,
  };
  let addedCount = 0;
  for (const group of agent.transitions) {
    delta[group.from] -= group.findingIds.length;
    delta[group.to] += group.findingIds.length;
  }
  for (const group of agent.firstAppearances) {
    delta[group.verdict] += group.findingIds.length;
    addedCount += group.findingIds.length;
  }
  expect(agent.previous.findings + addedCount).toBe(agent.current.findings);
  expect(agent.previous.accepted + delta.accepted).toBe(agent.current.accepted);
  expect(agent.previous.rejected + delta.rejected).toBe(agent.current.rejected);
  expect(agent.previous.undetermined + delta.undetermined).toBe(agent.current.undetermined);
}

function assertReconcilesWithCohortScorer(
  report: PublishedFeedbackTransitionsReport,
  findings: readonly FeedbackFinding[],
  signals: readonly unknown[],
  runPublications: readonly FeedbackRunPublication[],
  findingPublications: readonly FeedbackFindingPublication[],
  boundaries: readonly [string, string],
): void {
  const rows = scoreFeedbackPrecisionPublicationCohorts(
    findings.map(({ findingId, reviewRunId, agentId }) => ({ findingId, reviewRunId, agentId })),
    signals,
    [],
    runPublications,
    findingPublications,
    boundaries,
  );
  const byAgent = new Map<
    string,
    { previous?: (typeof rows)[number]; current?: (typeof rows)[number] }
  >();
  for (const row of rows) {
    const entry = byAgent.get(row.agentId) ?? {};
    if (row.asOf === report.previousAsOf) entry.previous = row;
    else if (row.asOf === report.currentAsOf) entry.current = row;
    byAgent.set(row.agentId, entry);
  }
  expect(report.agents.map((agent) => agent.agentId)).toEqual([...byAgent.keys()].sort());
  for (const agent of report.agents) {
    const entry = byAgent.get(agent.agentId)!;
    const expectedPrevious = entry.previous
      ? {
          findings: entry.previous.findings,
          accepted: entry.previous.accepted,
          rejected: entry.previous.rejected,
          undetermined: entry.previous.undetermined,
          precision: entry.previous.precision,
        }
      : {
          findings: 0,
          accepted: 0,
          rejected: 0,
          undetermined: 0,
          precision: null,
        };
    const expectedCurrent = {
      findings: entry.current!.findings,
      accepted: entry.current!.accepted,
      rejected: entry.current!.rejected,
      undetermined: entry.current!.undetermined,
      precision: entry.current!.precision,
    };
    expect(agent.previous).toEqual(expectedPrevious);
    expect(agent.current).toEqual(expectedCurrent);
    assertReconciles(agent);
  }
}

const t1 = '2026-11-03T12:05:00Z';
const t2 = '2026-11-03T12:15:00Z';

describe('reportPublishedFeedbackTransitions', () => {
  it('separates delayed inline publication from verdict transitions for two agents sharing a run', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f-existing-a', reviewRunId: 'run-1', agentId: 'apiwarden' },
      { findingId: 'f-delayed-a', reviewRunId: 'run-1', agentId: 'apiwarden' },
      { findingId: 'f-existing-d', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f-delayed-d', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f-later-d', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const runPublications: FeedbackRunPublication[] = [
      { reviewRunId: 'run-1', publishedAt: '2026-11-03T12:00:00Z' },
    ];
    const findingPublications: FeedbackFindingPublication[] = [
      { findingId: 'f-existing-a', publishedAt: '2026-11-03T12:01:00Z' },
      // Delayed inline comment published after t1, before t2.
      { findingId: 'f-delayed-a', publishedAt: '2026-11-03T12:10:00Z' },
      { findingId: 'f-existing-d', publishedAt: '2026-11-03T12:02:00Z' },
      // Published exactly at t2 (inclusive).
      { findingId: 'f-delayed-d', publishedAt: '2026-11-03T12:15:00Z' },
      // Published after t2; excluded from both cutoffs.
      { findingId: 'f-later-d', publishedAt: '2026-11-03T12:20:00Z' },
    ];
    const signals = [
      signal('f-existing-a', 'run-1', 'thumbs_down', '2026-11-03T12:03:00Z', {
        source: 'github_reaction',
      }),
      signal('f-existing-a', 'run-1', 'resolve', '2026-11-03T12:12:00Z', {
        source: 'github_review_thread',
      }),
      signal('f-delayed-a', 'run-1', 'thumbs_up', '2026-11-03T12:11:00Z', {
        source: 'github_reaction',
      }),
      signal('f-existing-d', 'run-1', 'resolve', '2026-11-03T12:04:00Z', {
        source: 'github_review_thread',
      }),
      signal('f-delayed-d', 'run-1', 'dismiss', '2026-11-03T12:15:00Z', {
        source: 'api',
      }),
    ];

    const report = reportPublishedFeedbackTransitions(
      findings,
      signals,
      runPublications,
      findingPublications,
      [t2, t1],
    );

    expect(report.previousAsOf).toBe(t1);
    expect(report.currentAsOf).toBe(t2);
    expect(report.agents).toEqual([
      {
        agentId: 'apiwarden',
        previous: {
          findings: 1,
          accepted: 0,
          rejected: 1,
          undetermined: 0,
          precision: 0,
        },
        current: {
          findings: 2,
          accepted: 2,
          rejected: 0,
          undetermined: 0,
          precision: 1,
        },
        transitions: [{ from: 'rejected', to: 'accepted', findingIds: ['f-existing-a'] }],
        firstAppearances: [{ verdict: 'accepted', findingIds: ['f-delayed-a'] }],
      },
      {
        agentId: 'dataguard',
        previous: {
          findings: 1,
          accepted: 1,
          rejected: 0,
          undetermined: 0,
          precision: 1,
        },
        current: {
          findings: 2,
          accepted: 1,
          rejected: 1,
          undetermined: 0,
          precision: 0.5,
        },
        transitions: [],
        firstAppearances: [{ verdict: 'rejected', findingIds: ['f-delayed-d'] }],
      },
    ]);

    assertReconcilesWithCohortScorer(
      report,
      findings,
      signals,
      runPublications,
      findingPublications,
      [t1, t2],
    );
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.agents)).toBe(true);
    expect(Object.isFrozen(report.agents[0]!.transitions)).toBe(true);
    expect(Object.isFrozen(report.agents[0]!.firstAppearances)).toBe(true);
    expect(Object.isFrozen(report.agents[0]!.firstAppearances[0]!.findingIds)).toBe(true);
  });

  it('waits for both run and finding publication before reporting first appearances', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f1', reviewRunId: 'run-new', agentId: 'dataguard' },
    ];
    const runPublications: FeedbackRunPublication[] = [
      { reviewRunId: 'run-new', publishedAt: '2026-11-03T12:10:00Z' },
    ];
    // Finding existed before t1, but its run was not published until after t1.
    const findingPublications: FeedbackFindingPublication[] = [
      { findingId: 'f1', publishedAt: '2026-11-03T12:01:00Z' },
    ];
    const signals = [signal('f1', 'run-new', 'thumbs_up', '2026-11-03T12:12:00Z')];

    const report = reportPublishedFeedbackTransitions(
      findings,
      signals,
      runPublications,
      findingPublications,
      [t1, t2],
    );

    expect(report.agents).toEqual([
      {
        agentId: 'dataguard',
        previous: {
          findings: 0,
          accepted: 0,
          rejected: 0,
          undetermined: 0,
          precision: null,
        },
        current: {
          findings: 1,
          accepted: 1,
          rejected: 0,
          undetermined: 0,
          precision: 1,
        },
        transitions: [],
        firstAppearances: [{ verdict: 'accepted', findingIds: ['f1'] }],
      },
    ]);
    assertReconcilesWithCohortScorer(
      report,
      findings,
      signals,
      runPublications,
      findingPublications,
      [t1, t2],
    );
  });

  it('handles same-instant events deterministically across timezone offsets and fractional seconds', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f-tie', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const runPublications: FeedbackRunPublication[] = [
      { reviewRunId: 'run-1', publishedAt: '2026-11-03T14:00:00.000000+02:00' },
    ];
    const findingPublications: FeedbackFindingPublication[] = [
      { findingId: 'f-tie', publishedAt: '2026-11-03T12:05:00.0000Z' },
    ];
    const reject = signal('f-tie', 'run-1', 'thumbs_down', '2026-11-03T12:10:00.123400Z', {
      source: 'github_reaction',
      idempotencyKey: 'key-a',
    });
    const accept = signal('f-tie', 'run-1', 'thumbs_up', '2026-11-03T14:10:00.1234+02:00', {
      source: 'github_reaction',
      idempotencyKey: 'key-b',
    });

    const forward = reportPublishedFeedbackTransitions(
      findings,
      [reject, accept],
      runPublications,
      findingPublications,
      ['2026-11-03T07:05:00-05:00', '2026-11-03T12:15:00.000Z'],
    );
    const reversed = reportPublishedFeedbackTransitions(
      findings,
      [accept, reject],
      runPublications,
      findingPublications,
      [t2, t1],
    );

    expect(forward).toEqual(reversed);
    expect(forward.agents[0]!.transitions).toEqual([
      { from: 'undetermined', to: 'accepted', findingIds: ['f-tie'] },
    ]);
    expect(forward.agents[0]!.firstAppearances).toEqual([]);
    assertReconcilesWithCohortScorer(
      forward,
      findings,
      [reject, accept],
      runPublications,
      findingPublications,
      [t1, t2],
    );
  });

  it('handles reopened threads, duplicate webhook delivery, and neutral overrides', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f-reopened', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f-dup', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f-override', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const runPublications: FeedbackRunPublication[] = [
      { reviewRunId: 'run-1', publishedAt: '2026-11-03T12:00:00Z' },
    ];
    const findingPublications: FeedbackFindingPublication[] = [
      { findingId: 'f-reopened', publishedAt: '2026-11-03T12:01:00Z' },
      { findingId: 'f-dup', publishedAt: '2026-11-03T12:01:00Z' },
      { findingId: 'f-override', publishedAt: '2026-11-03T12:10:00Z' },
    ];
    const firstResolve = signal('f-dup', 'run-1', 'resolve', '2026-11-03T12:02:00Z', {
      source: 'github_review_thread',
      idempotencyKey: 'dup-thread',
    });
    const redeliveredLate = {
      ...firstResolve,
      occurredAt: '2026-11-03T12:20:00Z',
    };
    const signals = [
      signal('f-reopened', 'run-1', 'resolve', '2026-11-03T12:02:00Z', {
        source: 'github_review_thread',
      }),
      signal('f-reopened', 'run-1', 'reopen', '2026-11-03T12:12:00Z', {
        source: 'github_review_thread',
      }),
      redeliveredLate,
      firstResolve,
      signal('f-override', 'run-1', 'override', '2026-11-03T12:12:00Z', {
        source: 'github_review',
        reason: 'sensitive dismissal reason',
        actorId: 'github:secret-actor',
      }),
    ];

    const report = reportPublishedFeedbackTransitions(
      findings,
      signals,
      runPublications,
      findingPublications,
      [t1, t2],
    );

    expect(report.agents[0]).toEqual({
      agentId: 'dataguard',
      previous: {
        findings: 2,
        accepted: 2,
        rejected: 0,
        undetermined: 0,
        precision: 1,
      },
      current: {
        findings: 3,
        accepted: 1,
        rejected: 0,
        undetermined: 2,
        precision: 1,
      },
      transitions: [{ from: 'accepted', to: 'undetermined', findingIds: ['f-reopened'] }],
      firstAppearances: [{ verdict: 'undetermined', findingIds: ['f-override'] }],
    });

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('sensitive dismissal reason');
    expect(serialized).not.toContain('secret-actor');
    expect(serialized).not.toContain('actorId');
    expect(serialized).not.toContain('actorType');
    expect(serialized).not.toContain('reason');

    assertReconcilesWithCohortScorer(
      report,
      findings,
      signals,
      runPublications,
      findingPublications,
      [t1, t2],
    );
  });

  it('does not split agent groups when findings carry modelProvenance', () => {
    const findingsWithProvenance = [
      {
        findingId: 'f1',
        reviewRunId: 'run-1',
        agentId: 'dataguard',
        modelProvenance: { reviewRunId: 'run-1', provider: 'v', model: 'A', modelRevision: '1' },
      },
      {
        findingId: 'f2',
        reviewRunId: 'run-2',
        agentId: 'dataguard',
        modelProvenance: { reviewRunId: 'run-2', provider: 'v', model: 'B', modelRevision: '2' },
      },
    ];
    const runPublications: FeedbackRunPublication[] = [
      { reviewRunId: 'run-1', publishedAt: '2026-11-03T12:00:00Z' },
      { reviewRunId: 'run-2', publishedAt: '2026-11-03T12:10:00Z' },
    ];
    const findingPublications: FeedbackFindingPublication[] = [
      { findingId: 'f1', publishedAt: '2026-11-03T12:01:00Z' },
      { findingId: 'f2', publishedAt: '2026-11-03T12:10:00Z' },
    ];
    const signals = [
      signal('f1', 'run-1', 'thumbs_up', '2026-11-03T12:11:00Z'),
      signal('f2', 'run-2', 'thumbs_down', '2026-11-03T12:11:00Z'),
    ];

    const report = reportPublishedFeedbackTransitions(
      findingsWithProvenance,
      signals,
      runPublications,
      findingPublications,
      [t1, t2],
    );
    expect(report.agents).toHaveLength(1);
    expect(report.agents[0]!.transitions).toEqual([
      { from: 'undetermined', to: 'accepted', findingIds: ['f1'] },
    ]);
    expect(report.agents[0]!.firstAppearances).toEqual([
      { verdict: 'rejected', findingIds: ['f2'] },
    ]);
    assertReconcilesWithCohortScorer(
      report,
      findingsWithProvenance,
      signals,
      runPublications,
      findingPublications,
      [t1, t2],
    );
  });

  it('preserves cohort scorer invalid-input and timestamp errors', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const runPublications: FeedbackRunPublication[] = [
      { reviewRunId: 'run-1', publishedAt: '2026-11-03T12:00:00Z' },
    ];
    const findingPublications: FeedbackFindingPublication[] = [
      { findingId: 'f1', publishedAt: '2026-11-03T12:01:00Z' },
    ];

    expect(() =>
      reportPublishedFeedbackTransitions(findings, [], [], findingPublications, [t1, t2]),
    ).toThrow('missing_run_publication');
    expect(() =>
      reportPublishedFeedbackTransitions(findings, [], runPublications, [], [t1, t2]),
    ).toThrow('missing_finding_publication');
    expect(() =>
      reportPublishedFeedbackTransitions(
        findings,
        [signal('missing', 'run-1', 'resolve', '2026-11-03T12:02:00Z')],
        runPublications,
        findingPublications,
        [t1, t2],
      ),
    ).toThrow('unknown_finding');
    expect(() =>
      reportPublishedFeedbackTransitions(
        findings,
        [],
        [{ reviewRunId: 'run-1', publishedAt: 'bad' }],
        findingPublications,
        [t1, t2],
      ),
    ).toThrow('run_publication');
    expect(() =>
      reportPublishedFeedbackTransitions(
        findings,
        [],
        runPublications,
        [{ findingId: 'f1', publishedAt: 'bad' }],
        [t1, t2],
      ),
    ).toThrow('finding_publication');
    expect(() =>
      reportPublishedFeedbackTransitions(findings, [], runPublications, findingPublications, [
        '2026-11-03T12:05:00Z',
        '2026-11-03T14:05:00+02:00',
      ]),
    ).toThrow('duplicate_boundary');
    expect(() =>
      reportPublishedFeedbackTransitions(findings, [], runPublications, findingPublications, [
        t1,
      ] as unknown as readonly [string, string]),
    ).toThrow(FeedbackVerdictTransitionError);

    const oversized = new Proxy(new Array(100_001), {
      get(target, key, receiver) {
        if (key !== 'length') throw new Error('read an entry');
        return Reflect.get(target, key, receiver);
      },
    });
    expect(() =>
      reportPublishedFeedbackTransitions(oversized, [], runPublications, findingPublications, [
        t1,
        t2,
      ]),
    ).toThrow(FeedbackPrecisionError);
    expect(() =>
      reportPublishedFeedbackTransitions(findings, [], oversized, findingPublications, [t1, t2]),
    ).toThrow('too_many');
  });

  it('returns canonical boundaries and empty agents when nothing is eligible by currentAsOf', () => {
    const empty = reportPublishedFeedbackTransitions(
      [],
      [],
      [],
      [],
      ['2026-11-03T14:15:00+02:00', '2026-11-03T07:05:00-05:00'],
    );
    expect(empty).toEqual({
      previousAsOf: t1,
      currentAsOf: t2,
      agents: [],
    });

    const futureOnly = reportPublishedFeedbackTransitions(
      [{ findingId: 'f-future', reviewRunId: 'run-1', agentId: 'dataguard' }],
      [],
      [{ reviewRunId: 'run-1', publishedAt: '2026-11-03T12:20:00Z' }],
      [{ findingId: 'f-future', publishedAt: '2026-11-03T12:20:00Z' }],
      [t1, t2],
    );
    expect(futureOnly).toEqual({
      previousAsOf: t1,
      currentAsOf: t2,
      agents: [],
    });
  });
});
