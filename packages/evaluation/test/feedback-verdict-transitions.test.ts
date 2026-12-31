import { describe, expect, it } from 'vitest';
import {
  FeedbackPrecisionError,
  scoreFeedbackPrecisionSeries,
  type FeedbackFinding,
} from '../src/feedback-precision.js';
import {
  FeedbackVerdictTransitionError,
  reportFeedbackVerdictTransitions,
  type AgentFeedbackVerdictTransitions,
  type FeedbackVerdict,
} from '../src/feedback-verdict-transitions.js';

let sequence = 0;
function signal(findingId: string, reviewRunId: string, kind: string, minute: number, extra = {}) {
  sequence++;
  return {
    findingId,
    reviewRunId,
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'github:7',
    occurredAt: `2026-11-03T12:${String(minute).padStart(2, '0')}:00.000Z`,
    idempotencyKey: `k-${sequence}`,
    ...extra,
  };
}

function assertReconciles(agent: AgentFeedbackVerdictTransitions): void {
  const delta: Record<FeedbackVerdict, number> = {
    accepted: 0,
    rejected: 0,
    undetermined: 0,
  };
  for (const group of agent.transitions) {
    delta[group.from] -= group.findingIds.length;
    delta[group.to] += group.findingIds.length;
  }
  expect(agent.previous.accepted + delta.accepted).toBe(agent.current.accepted);
  expect(agent.previous.rejected + delta.rejected).toBe(agent.current.rejected);
  expect(agent.previous.undetermined + delta.undetermined).toBe(agent.current.undetermined);
  expect(agent.previous.findings).toBe(agent.current.findings);
}

const t1 = '2026-11-03T12:05:00Z';
const t2 = '2026-11-03T12:15:00Z';

describe('reportFeedbackVerdictTransitions', () => {
  it('reconciles sorted finding IDs by agent and transition against scoreFeedbackPrecisionSeries', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f-z', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f-a', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f-m', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f-b', reviewRunId: 'run-2', agentId: 'apiwarden' },
      { findingId: 'f-c', reviewRunId: 'run-2', agentId: 'apiwarden' },
    ];
    const signals = [
      // dataguard: f-a undetermined -> accepted
      signal('f-a', 'run-1', 'thumbs_up', 10, { source: 'github_reaction' }),
      // dataguard: f-z undetermined -> accepted
      signal('f-z', 'run-1', 'suggestion_applied', 11, { source: 'github_suggestion' }),
      // dataguard: f-m accepted -> undetermined (resolve then reopen)
      signal('f-m', 'run-1', 'resolve', 2, { source: 'github_review_thread' }),
      signal('f-m', 'run-1', 'reopen', 9, { source: 'github_review_thread' }),
      // apiwarden: f-b rejected -> accepted (reaction then resolve)
      signal('f-b', 'run-2', 'thumbs_down', 1, { source: 'github_reaction' }),
      signal('f-b', 'run-2', 'resolve', 8, { source: 'github_review_thread' }),
      // apiwarden: f-c undetermined -> rejected
      signal('f-c', 'run-2', 'dismiss', 15, { source: 'api' }),
    ];

    const report = reportFeedbackVerdictTransitions(findings, signals, [t2, t1]);
    const series = scoreFeedbackPrecisionSeries(findings, signals, [], [t1, t2]);

    expect(report.previousAsOf).toBe(t1);
    expect(report.currentAsOf).toBe(t2);
    expect(report.agents.map((a) => a.agentId)).toEqual(['apiwarden', 'dataguard']);

    const [apiwarden, dataguard] = report.agents;
    expect(apiwarden).toEqual({
      agentId: 'apiwarden',
      previous: {
        findings: 2,
        accepted: 0,
        rejected: 1,
        undetermined: 1,
        precision: 0,
      },
      current: {
        findings: 2,
        accepted: 1,
        rejected: 1,
        undetermined: 0,
        precision: 0.5,
      },
      transitions: [
        { from: 'rejected', to: 'accepted', findingIds: ['f-b'] },
        { from: 'undetermined', to: 'rejected', findingIds: ['f-c'] },
      ],
    });
    expect(dataguard).toEqual({
      agentId: 'dataguard',
      previous: {
        findings: 3,
        accepted: 1,
        rejected: 0,
        undetermined: 2,
        precision: 1,
      },
      current: {
        findings: 3,
        accepted: 2,
        rejected: 0,
        undetermined: 1,
        precision: 1,
      },
      transitions: [
        { from: 'accepted', to: 'undetermined', findingIds: ['f-m'] },
        { from: 'undetermined', to: 'accepted', findingIds: ['f-a', 'f-z'] },
      ],
    });

    for (const agent of report.agents) {
      assertReconciles(agent);
    }
    expect(
      series.map((p) => ({
        agentId: p.agentId,
        accepted: p.accepted,
        rejected: p.rejected,
        undetermined: p.undetermined,
      })),
    ).toEqual([
      { agentId: 'apiwarden', accepted: 0, rejected: 1, undetermined: 1 },
      { agentId: 'apiwarden', accepted: 1, rejected: 1, undetermined: 0 },
      { agentId: 'dataguard', accepted: 1, rejected: 0, undetermined: 2 },
      { agentId: 'dataguard', accepted: 2, rejected: 0, undetermined: 1 },
    ]);

    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.agents)).toBe(true);
    expect(Object.isFrozen(dataguard!.transitions)).toBe(true);
    expect(Object.isFrozen(dataguard!.transitions[1]!.findingIds)).toBe(true);
  });

  it('handles reopened discussions backed by an earlier reaction and unbacked reopens', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'backed', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'unbacked', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 're-resolved', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const signals = [
      // backed: thumbs_down -> resolve (before t1) -> reopen (between t1 and t2) => accepted -> rejected
      signal('backed', 'run-1', 'thumbs_down', 1, { source: 'github_reaction' }),
      signal('backed', 'run-1', 'resolve', 2, { source: 'github_review_thread' }),
      signal('backed', 'run-1', 'reopen', 10, { source: 'github_review_thread' }),
      // unbacked: resolve (before t1) -> reopen (between t1 and t2) => accepted -> undetermined
      signal('unbacked', 'run-1', 'resolve', 3, { source: 'github_review_thread' }),
      signal('unbacked', 'run-1', 'reopen', 11, { source: 'github_review_thread' }),
      // re-resolved: resolve (before t1) -> reopen -> resolve again (before t2) => no transition
      signal('re-resolved', 'run-1', 'resolve', 4, { source: 'github_review_thread' }),
      signal('re-resolved', 'run-1', 'reopen', 8, { source: 'github_review_thread' }),
      signal('re-resolved', 'run-1', 'resolve', 12, { source: 'github_review_thread' }),
    ];

    const report = reportFeedbackVerdictTransitions(findings, signals, [t1, t2]);
    const agent = report.agents[0]!;
    expect(agent.transitions).toEqual([
      { from: 'accepted', to: 'rejected', findingIds: ['backed'] },
      { from: 'accepted', to: 'undetermined', findingIds: ['unbacked'] },
    ]);
    assertReconciles(agent);
  });

  it('uses earliest receipt time for late webhook redeliveries and rejects late conflicts', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f2', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const firstResolve = signal('f1', 'run-1', 'resolve', 2, {
      source: 'github_review_thread',
      idempotencyKey: 'dup-thread',
    });
    const redeliveredLate = {
      ...firstResolve,
      occurredAt: '2026-11-03T12:20:00.000Z',
    };
    const midResolve = signal('f2', 'run-1', 'resolve', 8, {
      source: 'github_review_thread',
      idempotencyKey: 'dup-mid',
    });
    const midRedeliveredLate = {
      ...midResolve,
      occurredAt: '2026-11-03T12:25:00.000Z',
    };

    const report = reportFeedbackVerdictTransitions(
      findings,
      [redeliveredLate, firstResolve, midRedeliveredLate, midResolve],
      [t1, t2],
    );
    const agent = report.agents[0]!;
    expect(agent.previous).toMatchObject({ accepted: 1, undetermined: 1 });
    expect(agent.current).toMatchObject({ accepted: 2, undetermined: 0 });
    expect(agent.transitions).toEqual([
      { from: 'undetermined', to: 'accepted', findingIds: ['f2'] },
    ]);
    assertReconciles(agent);

    const apiSignal = signal('f1', 'run-1', 'thumbs_up', 2, {
      source: 'github_reaction',
      idempotencyKey: 'conflict-key',
    });
    const lateConflict = {
      ...apiSignal,
      occurredAt: '2026-11-03T12:30:00.000Z',
    };
    expect(() =>
      reportFeedbackVerdictTransitions(findings, [apiSignal, lateConflict], [t1, t2]),
    ).toThrow('idempotency_conflict');
  });

  it('breaks tied instants deterministically by idempotencyKey across timezone offsets', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const reject = signal('f1', 'run-1', 'thumbs_down', 10, {
      source: 'github_reaction',
      occurredAt: '2026-11-03T12:10:00.000Z',
      idempotencyKey: 'key-a',
    });
    const accept = signal('f1', 'run-1', 'thumbs_up', 10, {
      source: 'github_reaction',
      occurredAt: '2026-11-03T14:10:00+02:00',
      idempotencyKey: 'key-b',
    });

    const forward = reportFeedbackVerdictTransitions(findings, [reject, accept], [t1, t2]);
    const reversed = reportFeedbackVerdictTransitions(findings, [accept, reject], [t1, t2]);
    expect(forward).toEqual(reversed);
    expect(forward.agents[0]!.transitions).toEqual([
      { from: 'undetermined', to: 'accepted', findingIds: ['f1'] },
    ]);
    assertReconciles(forward.agents[0]!);
  });

  it('ignores bot activity and neutral overrides and reports empty transitions without decisive signals', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' },
      { findingId: 'f2', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];
    const signals = [
      signal('f1', 'run-1', 'thumbs_up', 2, { actorType: 'github_app' }),
      signal('f1', 'run-1', 'dismiss', 10, { actorType: 'system' }),
      signal('f2', 'run-1', 'override', 12, { source: 'github_review' }),
    ];

    const report = reportFeedbackVerdictTransitions(findings, signals, [t1, t2]);
    expect(report.agents).toEqual([
      {
        agentId: 'dataguard',
        previous: {
          findings: 2,
          accepted: 0,
          rejected: 0,
          undetermined: 2,
          precision: null,
        },
        current: {
          findings: 2,
          accepted: 0,
          rejected: 0,
          undetermined: 2,
          precision: null,
        },
        transitions: [],
      },
    ]);
  });

  it('fails closed on mismatched run identity, unknown findings, invalid boundaries, and oversized inputs', () => {
    const findings: FeedbackFinding[] = [
      { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' },
    ];

    expect(() =>
      reportFeedbackVerdictTransitions(
        findings,
        [signal('f1', 'run-other', 'resolve', 20)],
        [t1, t2],
      ),
    ).toThrow('review_run_mismatch');

    expect(() =>
      reportFeedbackVerdictTransitions(
        findings,
        [signal('missing', 'run-1', 'resolve', 10)],
        [t1, t2],
      ),
    ).toThrow('unknown_finding');

    expect(() =>
      reportFeedbackVerdictTransitions(
        findings,
        [],
        ['2026-11-03T12:05:00Z', '2026-11-03T14:05:00+02:00'],
      ),
    ).toThrow('duplicate_boundary');

    expect(() =>
      reportFeedbackVerdictTransitions(findings, [], [t1] as unknown as readonly [string, string]),
    ).toThrow(FeedbackVerdictTransitionError);

    const oversized = new Proxy(new Array(100_001), {
      get(target, key, receiver) {
        if (key !== 'length') throw new Error('read an entry');
        return Reflect.get(target, key, receiver);
      },
    });
    expect(() => reportFeedbackVerdictTransitions(oversized, [], [t1, t2])).toThrow(
      FeedbackPrecisionError,
    );
    expect(() => reportFeedbackVerdictTransitions(findings, oversized, [t1, t2])).toThrow(
      'too_many',
    );
  });

  it('returns canonical boundaries and empty agents when the cohort is empty', () => {
    const report = reportFeedbackVerdictTransitions(
      [],
      [],
      ['2026-11-03T14:15:00+02:00', '2026-11-03T07:05:00-05:00'],
    );
    expect(report).toEqual({
      previousAsOf: t1,
      currentAsOf: t2,
      agents: [],
    });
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
    const signals = [
      signal('f1', 'run-1', 'thumbs_up', 10),
      signal('f2', 'run-2', 'thumbs_down', 10),
    ];

    const report = reportFeedbackVerdictTransitions(findingsWithProvenance, signals, [t1, t2]);
    expect(report.agents).toHaveLength(1);
    expect(report.agents[0]!.agentId).toBe('dataguard');
    expect(report.agents[0]!.transitions).toEqual([
      { from: 'undetermined', to: 'accepted', findingIds: ['f1'] },
      { from: 'undetermined', to: 'rejected', findingIds: ['f2'] },
    ]);
    assertReconciles(report.agents[0]!);
  });
});
