import { describe, expect, it } from 'vitest';
import { replayHumanWorkflowGate } from '../src/workflow-human-replay.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';

const document = {
  schemaVersion: 1 as const,
  key: 'human-review',
  version: 1,
  nodes: [
    {
      id: 'start',
      type: 'trigger' as const,
      dependsOn: [],
      config: { event: 'pull_request' as const },
    },
    {
      id: 'approve',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    { id: 'finish', type: 'finish' as const, dependsOn: ['approve'], config: {} },
  ],
};
const contentDigest = 'a'.repeat(64);
const emptyLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [] as WorkflowCompletionLedger['records'],
};
const readyLedger = {
  ...emptyLedger,
  records: [{ nodeId: 'start', status: 'succeeded' as const }],
};
const signal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin' as const, allowed: true },
};
const replay = (
  ledger: WorkflowCompletionLedger = readyLedger,
  observations: { at: number; signal?: typeof signal }[] = [{ at: 1000 }],
  priorState?: Parameters<typeof replayHumanWorkflowGate>[0]['priorState'],
) =>
  replayHumanWorkflowGate({
    runId: 'run-1',
    document,
    contentDigest,
    ledger,
    nodeId: 'approve',
    observations,
    ...(priorState ? { priorState } : {}),
  });

describe('human workflow gate replay', () => {
  it('starts only when the pinned human node is ready', () => {
    expect(() => replay(emptyLedger)).toThrow('Human node is not ready');
    const pending = replay();
    expect(pending.state).toMatchObject({ startedAt: 1000, deadline: 1100, status: 'pending' });
    expect(pending.ledger).toEqual(readyLedger);
  });

  it('leaves revoked permission pending and accepts an authorized signal just before timeout', () => {
    const pending = replay();
    const revoked = replay(
      readyLedger,
      [
        { at: 1050, signal: { ...signal, roleCheck: { ...signal.roleCheck, allowed: false } } },
        { at: 1050 },
      ],
      pending.state,
    );
    expect(revoked.state.status).toBe('pending');
    expect(revoked.ledger.records).toEqual(readyLedger.records);

    const completed = replay(readyLedger, [{ at: 1099, signal }], pending.state);
    expect(completed.state.status).toBe('completed');
    expect(completed.ledger.records.at(-1)).toEqual({ nodeId: 'approve', status: 'succeeded' });
    expect(completed.graph.ready).toContain('finish');
  });

  it('retains the original deadline across resumed waiting and times out exactly at it', () => {
    const started = replay();
    const resumed = replay(readyLedger, [{ at: 1080 }], started.state);
    expect(resumed.state).toMatchObject({ startedAt: 1000, deadline: 1100, status: 'pending' });

    const timedOut = replay(readyLedger, [{ at: 1100, signal }], resumed.state);
    expect(timedOut.state.status).toBe('incomplete');
    expect(timedOut.ledger.records.at(-1)).toEqual({ nodeId: 'approve', status: 'failed' });
    expect(timedOut.graph.prevented).toContain('finish');
    expect(timedOut.graph.completed).not.toContain('finish');
    expect(replay(timedOut.ledger, [{ at: 1200, signal }], timedOut.state)).toEqual(timedOut);
  });

  it('rejects a restored pending gate when its pinned predecessor is still waiting', () => {
    const started = replay();
    const pendingSnapshot = structuredClone(started.state);
    const incompleteLedger = structuredClone(emptyLedger);
    const snapshotBefore = structuredClone(pendingSnapshot);
    const ledgerBefore = structuredClone(incompleteLedger);

    expect(() => replay(incompleteLedger, [], pendingSnapshot)).toThrow('Human node is not ready');
    expect(pendingSnapshot).toEqual(snapshotBefore);
    expect(incompleteLedger).toEqual(ledgerBefore);
  });

  it('rejects a restored pending gate when its pinned predecessor has failed', () => {
    const started = replay();
    const pendingSnapshot = structuredClone(started.state);
    const failedPredecessorLedger = {
      ...emptyLedger,
      records: [{ nodeId: 'start', status: 'failed' as const }],
    };
    const snapshotBefore = structuredClone(pendingSnapshot);
    const ledgerBefore = structuredClone(failedPredecessorLedger);

    expect(() => replay(failedPredecessorLedger, [], pendingSnapshot)).toThrow(
      'Human node is not ready',
    );
    expect(pendingSnapshot).toEqual(snapshotBefore);
    expect(failedPredecessorLedger).toEqual(ledgerBefore);
  });

  it('resumes a pending snapshot on its matching ready ledger with the original deadline', () => {
    const started = replay();
    const resumed = replay(readyLedger, [{ at: 1080 }], structuredClone(started.state));

    expect(resumed.state).toMatchObject({ startedAt: 1000, deadline: 1100, status: 'pending' });
    const completed = replay(readyLedger, [{ at: 1099, signal }], resumed.state);
    expect(completed.state.status).toBe('completed');
    expect(replay(completed.ledger, [{ at: 1200, signal }], completed.state)).toEqual(completed);
  });

  it('rejects restored state from another run or a changed pinned human configuration', () => {
    const state = replay().state;
    expect(() =>
      replayHumanWorkflowGate({
        runId: 'other-run',
        document,
        contentDigest,
        ledger: readyLedger,
        nodeId: 'approve',
        priorState: state,
        observations: [],
      }),
    ).toThrow('does not match run and pinned node');
    expect(() => replay(readyLedger, [], { ...state, deadline: state.deadline + 1 })).toThrow(
      'does not match run and pinned node',
    );
  });
});
