import { describe, expect, it } from 'vitest';
import { replayHumanWorkflowGate } from '../src/workflow-human-replay.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal, HumanGateState } from '../src/workflow-human-gate.js';

const document = {
  schemaVersion: 1 as const,
  key: 'human-gate-join-replay',
  version: 3,
  nodes: [
    {
      id: 'start',
      type: 'trigger' as const,
      dependsOn: [],
      config: { event: 'pull_request' as const },
    },
    {
      id: 'security-review',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    {
      id: 'release-review',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'org_owner_admin' as const, timeoutMs: 200 },
    },
    {
      id: 'join',
      type: 'consensus' as const,
      dependsOn: ['security-review', 'release-review'],
      config: { strategy: 'all' as const },
    },
    { id: 'finish', type: 'finish' as const, dependsOn: ['join'], config: {} },
  ],
};
const contentDigest = 'c'.repeat(64);
const readyLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};
const securitySignal: HumanGateSignal = {
  runId: 'run-join',
  nodeId: 'security-review',
  roleCheck: { role: 'repo_admin', allowed: true },
};
const releaseSignal: HumanGateSignal = {
  runId: 'run-join',
  nodeId: 'release-review',
  roleCheck: { role: 'org_owner_admin', allowed: true },
};

type GateId = 'security-review' | 'release-review';
const replay = (
  nodeId: GateId,
  ledger: WorkflowCompletionLedger,
  observations: readonly { at: number; signal?: HumanGateSignal }[],
  priorState?: HumanGateState,
) =>
  replayHumanWorkflowGate({
    runId: 'run-join',
    document,
    contentDigest,
    ledger,
    nodeId,
    observations,
    ...(priorState ? { priorState } : {}),
  });

describe('human gate join replay', () => {
  it('restores interleaved pending gates from the shared ledger and ignores signals for the other gate', () => {
    const securityStarted = replay('security-review', readyLedger, [{ at: 1000 }]);
    const releaseStarted = replay('release-review', readyLedger, [{ at: 1010 }]);

    const securityStillWaiting = replay(
      'security-review',
      readyLedger,
      [{ at: 1020, signal: releaseSignal }, { at: 1030 }],
      structuredClone(securityStarted.state),
    );
    const releaseApproved = replay(
      'release-review',
      securityStillWaiting.ledger,
      [
        { at: 1025, signal: securitySignal },
        { at: 1040, signal: releaseSignal },
      ],
      structuredClone(releaseStarted.state),
    );

    expect(securityStillWaiting.state.status).toBe('pending');
    expect(securityStillWaiting.ledger).toEqual(readyLedger);
    expect(releaseApproved.state).toMatchObject({
      startedAt: 1010,
      deadline: 1210,
      status: 'completed',
    });
    expect(releaseApproved.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'release-review', status: 'succeeded' },
    ]);
    expect(releaseApproved.graph.ready).toContain('security-review');
    expect(releaseApproved.graph.prevented).not.toContain('join');
    expect(releaseApproved.graph.completed).not.toContain('finish');

    const restoredSecurity = replay(
      'security-review',
      releaseApproved.ledger,
      [{ at: 1050, signal: releaseSignal }],
      structuredClone(securityStillWaiting.state),
    );
    expect(restoredSecurity.state.status).toBe('pending');
    expect(restoredSecurity.ledger).toEqual(releaseApproved.ledger);
    expect(restoredSecurity.graph.ready).toContain('security-review');
    expect(restoredSecurity.graph.prevented).not.toContain('join');
  });

  it('matches uninterrupted replay when both gates complete in either order', () => {
    const uninterrupted = (first: GateId, second: GateId) => {
      const firstSignal = first === 'security-review' ? securitySignal : releaseSignal;
      const secondSignal = second === 'security-review' ? securitySignal : releaseSignal;
      const firstAt = first === 'security-review' ? 1099 : 1199;
      const secondAt = second === 'security-review' ? 1099 : 1199;
      const firstStartedAt = first === 'security-review' ? 1000 : 1010;
      const secondStartedAt = second === 'security-review' ? 1000 : 1010;
      const firstResult = replay(first, readyLedger, [
        { at: firstStartedAt },
        { at: firstAt, signal: firstSignal },
      ]);
      return replay(second, firstResult.ledger, [
        { at: secondStartedAt },
        { at: secondAt, signal: secondSignal },
      ]);
    };

    for (const [first, second] of [
      ['security-review', 'release-review'],
      ['release-review', 'security-review'],
    ] as const) {
      const continuous = uninterrupted(first, second);
      const startedFirst = replay(first, readyLedger, [
        { at: first === 'security-review' ? 1000 : 1010 },
      ]);
      const firstSignal = first === 'security-review' ? securitySignal : releaseSignal;
      const secondSignal = second === 'security-review' ? securitySignal : releaseSignal;
      const firstAt = first === 'security-review' ? 1099 : 1199;
      const secondAt = second === 'security-review' ? 1099 : 1199;
      const savedFirst = replay(
        first,
        readyLedger,
        [{ at: firstAt, signal: firstSignal }],
        structuredClone(startedFirst.state),
      );
      const startedSecond = replay(second, savedFirst.ledger, [
        { at: second === 'security-review' ? 1000 : 1010 },
      ]);
      const savedSecond = replay(
        second,
        savedFirst.ledger,
        [{ at: secondAt, signal: secondSignal }],
        structuredClone(startedSecond.state),
      );

      expect(savedSecond).toEqual(continuous);
      expect(savedSecond.graph.completed).toContain(first);
      expect(savedSecond.graph.completed).toContain(second);
      expect(savedSecond.graph.ready).toContain('join');
      expect(savedSecond.graph.completed).not.toContain('join');
      expect(savedSecond.graph.completed).not.toContain('finish');
      expect(savedSecond.graph.prevented).not.toContain('join');
    }
  });

  it('keeps a revoked gate pending and prevents the join and finish at its exact deadline', () => {
    const securityStarted = replay('security-review', readyLedger, [{ at: 1000 }]);
    const releaseCompleted = replay('release-review', readyLedger, [
      { at: 1010 },
      { at: 1100, signal: releaseSignal },
    ]);
    const pendingSecurity = replay(
      'security-review',
      releaseCompleted.ledger,
      [
        {
          at: 1050,
          signal: { ...securitySignal, roleCheck: { ...securitySignal.roleCheck, allowed: false } },
        },
      ],
      structuredClone(securityStarted.state),
    );
    expect(pendingSecurity.state.status).toBe('pending');
    expect(pendingSecurity.ledger).toEqual(releaseCompleted.ledger);

    const timedOut = replay(
      'security-review',
      pendingSecurity.ledger,
      [{ at: 1100, signal: securitySignal }],
      structuredClone(pendingSecurity.state),
    );
    expect(timedOut.state).toMatchObject({ startedAt: 1000, deadline: 1100, status: 'incomplete' });
    expect(timedOut.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'release-review', status: 'succeeded' },
      { nodeId: 'security-review', status: 'failed' },
    ]);
    expect(timedOut.graph.prevented).toContain('join');
    expect(timedOut.graph.prevented).toContain('finish');
    expect(timedOut.graph.completed).not.toContain('join');
    expect(timedOut.graph.completed).not.toContain('finish');
  });
});
