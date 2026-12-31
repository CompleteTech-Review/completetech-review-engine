import { describe, expect, it } from 'vitest';
import { replayWorkflowGraph, type WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { WorkflowDocument } from '../src/workflow-document.js';
import { replayHumanWorkflowGate } from '../src/workflow-human-replay.js';
import type { HumanGateSignal, HumanGateState } from '../src/workflow-human-gate.js';

const runId = 'run-serial-1';
const contentDigest = 'b'.repeat(64);
const document = {
  schemaVersion: 1 as const,
  key: 'serial-human-gates',
  version: 1,
  nodes: [
    {
      id: 'start',
      type: 'trigger' as const,
      dependsOn: [],
      config: { event: 'pull_request' as const },
    },
    {
      id: 'gate-first',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    {
      id: 'gate-second',
      type: 'human' as const,
      dependsOn: ['gate-first'],
      config: { requiredRole: 'org_owner_admin' as const, timeoutMs: 250 },
    },
    { id: 'finish', type: 'finish' as const, dependsOn: ['gate-second'], config: {} },
  ],
};

const readyLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};

const firstSignal: HumanGateSignal = {
  runId,
  nodeId: 'gate-first',
  roleCheck: { role: 'repo_admin', allowed: true },
};
const secondSignal: HumanGateSignal = {
  runId,
  nodeId: 'gate-second',
  roleCheck: { role: 'org_owner_admin', allowed: true },
};
const wrongGateSignal: HumanGateSignal = {
  runId,
  nodeId: 'gate-first',
  roleCheck: { role: 'org_owner_admin', allowed: true },
};
const revokedSecondSignal: HumanGateSignal = {
  runId,
  nodeId: 'gate-second',
  roleCheck: { role: 'org_owner_admin', allowed: false },
};
const wrongRoleSecondSignal: HumanGateSignal = {
  runId,
  nodeId: 'gate-second',
  roleCheck: { role: 'repo_admin', allowed: true },
};

const checkpointRoundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const recordCount = (ledger: WorkflowCompletionLedger, nodeId: string) =>
  ledger.records.filter((record) => record.nodeId === nodeId).length;

const replayGate = (
  nodeId: 'gate-first' | 'gate-second',
  ledger: WorkflowCompletionLedger,
  observations: readonly { at: number; signal?: HumanGateSignal }[],
  priorState?: HumanGateState,
  targetDocument: WorkflowDocument = document,
) =>
  replayHumanWorkflowGate({
    runId,
    document: targetDocument,
    contentDigest,
    ledger,
    nodeId,
    observations,
    ...(priorState ? { priorState } : {}),
  });

const approveFirstGate = () =>
  replayGate('gate-first', readyLedger, [{ at: 1000 }, { at: 1040, signal: firstSignal }]);

describe('serial human gate resume', () => {
  it('keeps the second gate blocked until the first authorized approval releases it', () => {
    const initialGraph = replayWorkflowGraph(document, contentDigest, readyLedger);
    expect(initialGraph).toEqual({
      ready: ['gate-first'],
      completed: ['start'],
      waiting: ['finish', 'gate-second'],
      prevented: [],
    });

    const ledgerSnapshot = checkpointRoundTrip(readyLedger);
    expect(() => replayGate('gate-second', ledgerSnapshot, [{ at: 1000 }])).toThrow(
      'Human node is not ready',
    );
    expect(ledgerSnapshot).toEqual(readyLedger);

    const firstDone = approveFirstGate();
    expect(firstDone.state).toEqual({
      runId,
      nodeId: 'gate-first',
      requiredRole: 'repo_admin',
      startedAt: 1000,
      deadline: 1100,
      status: 'completed',
    });
    expect(firstDone.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'gate-first', status: 'succeeded' },
    ]);
    expect(firstDone.graph).toEqual({
      ready: ['gate-second'],
      completed: ['gate-first', 'start'],
      waiting: ['finish'],
      prevented: [],
    });

    const restoredLedger = checkpointRoundTrip(firstDone.ledger);
    expect(replayWorkflowGraph(document, contentDigest, restoredLedger)).toEqual(firstDone.graph);
  });

  it('rejects restoring a checkpointed gate state when role or timeout requirements change', () => {
    const firstDone = approveFirstGate();
    const firstStateSnapshot = checkpointRoundTrip(firstDone.state);
    const firstLedgerSnapshot = checkpointRoundTrip(firstDone.ledger);

    const alteredFirstRole = {
      ...document,
      nodes: document.nodes.map((node) =>
        node.id === 'gate-first' && node.type === 'human'
          ? { ...node, config: { ...node.config, requiredRole: 'org_owner_admin' as const } }
          : node,
      ),
    };
    const alteredFirstTimeout = {
      ...document,
      nodes: document.nodes.map((node) =>
        node.id === 'gate-first' && node.type === 'human'
          ? { ...node, config: { ...node.config, timeoutMs: 250 } }
          : node,
      ),
    };

    expect(() =>
      replayGate('gate-first', firstLedgerSnapshot, [], firstStateSnapshot, alteredFirstRole),
    ).toThrow('Restored human gate does not match run and pinned node');
    expect(() =>
      replayGate('gate-first', firstLedgerSnapshot, [], firstStateSnapshot, alteredFirstTimeout),
    ).toThrow('Restored human gate does not match run and pinned node');
    expect(firstStateSnapshot).toEqual(firstDone.state);
    expect(firstLedgerSnapshot).toEqual(firstDone.ledger);

    const secondStarted = replayGate('gate-second', firstLedgerSnapshot, [{ at: 1200 }]);
    const secondStateSnapshot = checkpointRoundTrip(secondStarted.state);
    const secondLedgerSnapshot = checkpointRoundTrip(secondStarted.ledger);

    const alteredSecondRole = {
      ...document,
      nodes: document.nodes.map((node) =>
        node.id === 'gate-second' && node.type === 'human'
          ? { ...node, config: { ...node.config, requiredRole: 'repo_admin' as const } }
          : node,
      ),
    };
    const alteredSecondTimeout = {
      ...document,
      nodes: document.nodes.map((node) =>
        node.id === 'gate-second' && node.type === 'human'
          ? { ...node, config: { ...node.config, timeoutMs: 100 } }
          : node,
      ),
    };

    expect(() =>
      replayGate('gate-second', secondLedgerSnapshot, [], secondStateSnapshot, alteredSecondRole),
    ).toThrow('Restored human gate does not match run and pinned node');
    expect(() =>
      replayGate(
        'gate-second',
        secondLedgerSnapshot,
        [],
        secondStateSnapshot,
        alteredSecondTimeout,
      ),
    ).toThrow('Restored human gate does not match run and pinned node');
    expect(secondStateSnapshot).toEqual(secondStarted.state);
    expect(secondLedgerSnapshot).toEqual(secondStarted.ledger);
  });

  it('matches uninterrupted and serialized paths when the second gate is approved immediately before its deadline', () => {
    const firstDone = approveFirstGate();
    const observations = [
      { at: 1200 },
      { at: 1250, signal: firstSignal },
      { at: 1260, signal: wrongGateSignal },
      { at: 1270, signal: revokedSecondSignal },
      { at: 1280, signal: wrongRoleSecondSignal },
      { at: 1449, signal: secondSignal },
    ];

    const uninterrupted = replayGate('gate-second', firstDone.ledger, observations);

    // Checkpointing after the first gate and replaying its duplicate signal stays idempotent.
    const restoredFirstState = checkpointRoundTrip(firstDone.state);
    let ledger = checkpointRoundTrip(firstDone.ledger);
    const duplicateFirst = replayGate(
      'gate-first',
      ledger,
      [{ at: 1250, signal: firstSignal }],
      restoredFirstState,
    );
    expect(duplicateFirst).toEqual(firstDone);
    expect(recordCount(duplicateFirst.ledger, 'gate-first')).toBe(1);

    // Resume the second gate across serialized checkpoints for each rejected signal.
    let current = replayGate('gate-second', duplicateFirst.ledger, [observations[0]!]);
    for (const observation of observations.slice(1, -1)) {
      ledger = checkpointRoundTrip(current.ledger);
      const state = checkpointRoundTrip(current.state);
      current = replayGate('gate-second', ledger, [observation], state);
      expect(current.state).toEqual({
        runId,
        nodeId: 'gate-second',
        requiredRole: 'org_owner_admin',
        startedAt: 1200,
        deadline: 1450,
        status: 'pending',
      });
      expect(recordCount(current.ledger, 'gate-second')).toBe(0);
    }

    const serialized = replayGate(
      'gate-second',
      checkpointRoundTrip(current.ledger),
      [observations.at(-1)!],
      checkpointRoundTrip(current.state),
    );

    expect(serialized).toEqual(uninterrupted);
    expect(serialized.state).toEqual({
      runId,
      nodeId: 'gate-second',
      requiredRole: 'org_owner_admin',
      startedAt: 1200,
      deadline: 1450,
      status: 'completed',
    });
    expect(recordCount(serialized.ledger, 'start')).toBe(1);
    expect(recordCount(serialized.ledger, 'gate-first')).toBe(1);
    expect(recordCount(serialized.ledger, 'gate-second')).toBe(1);
    expect(recordCount(serialized.ledger, 'finish')).toBe(0);
    expect(serialized.graph).toEqual({
      ready: ['finish'],
      completed: ['gate-first', 'gate-second', 'start'],
      waiting: [],
      prevented: [],
    });
    expect(
      replayWorkflowGraph(document, contentDigest, checkpointRoundTrip(serialized.ledger)),
    ).toEqual(serialized.graph);

    const lateDuplicate = replayGate(
      'gate-second',
      checkpointRoundTrip(serialized.ledger),
      [{ at: 1500, signal: secondSignal }],
      checkpointRoundTrip(serialized.state),
    );
    expect(lateDuplicate).toEqual(serialized);
  });

  it('matches uninterrupted and serialized paths when an authorized second signal arrives exactly at the deadline', () => {
    const firstDone = approveFirstGate();
    const observations = [
      { at: 1200 },
      { at: 1250, signal: firstSignal },
      { at: 1260, signal: wrongGateSignal },
      { at: 1270, signal: revokedSecondSignal },
      { at: 1280, signal: wrongRoleSecondSignal },
      { at: 1450, signal: secondSignal },
    ];

    const uninterrupted = replayGate('gate-second', firstDone.ledger, observations);

    let current = replayGate('gate-second', checkpointRoundTrip(firstDone.ledger), [
      observations[0]!,
    ]);
    for (const observation of observations.slice(1, -1)) {
      current = replayGate(
        'gate-second',
        checkpointRoundTrip(current.ledger),
        [observation],
        checkpointRoundTrip(current.state),
      );
      expect(current.state.status).toBe('pending');
      expect(recordCount(current.ledger, 'gate-second')).toBe(0);
    }

    const serialized = replayGate(
      'gate-second',
      checkpointRoundTrip(current.ledger),
      [observations.at(-1)!],
      checkpointRoundTrip(current.state),
    );

    expect(serialized).toEqual(uninterrupted);
    expect(serialized.state).toEqual({
      runId,
      nodeId: 'gate-second',
      requiredRole: 'org_owner_admin',
      startedAt: 1200,
      deadline: 1450,
      status: 'incomplete',
    });
    expect(serialized.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'gate-first', status: 'succeeded' },
      { nodeId: 'gate-second', status: 'failed' },
    ]);
    expect(recordCount(serialized.ledger, 'start')).toBe(1);
    expect(recordCount(serialized.ledger, 'gate-first')).toBe(1);
    expect(recordCount(serialized.ledger, 'gate-second')).toBe(1);
    expect(recordCount(serialized.ledger, 'finish')).toBe(0);
    expect(serialized.graph).toEqual({
      ready: [],
      completed: ['gate-first', 'gate-second', 'start'],
      waiting: [],
      prevented: ['finish'],
    });
    expect(
      replayWorkflowGraph(document, contentDigest, checkpointRoundTrip(serialized.ledger)),
    ).toEqual(serialized.graph);

    const afterDeadline = replayGate(
      'gate-second',
      checkpointRoundTrip(serialized.ledger),
      [{ at: 1500, signal: secondSignal }],
      checkpointRoundTrip(serialized.state),
    );
    expect(afterDeadline).toEqual(serialized);
  });

  it('prevents the second gate and downstream finish when the first gate times out', () => {
    const timedOut = replayGate('gate-first', readyLedger, [
      { at: 1000 },
      { at: 1100, signal: firstSignal },
    ]);

    expect(timedOut.state).toEqual({
      runId,
      nodeId: 'gate-first',
      requiredRole: 'repo_admin',
      startedAt: 1000,
      deadline: 1100,
      status: 'incomplete',
    });
    expect(timedOut.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'gate-first', status: 'failed' },
    ]);
    expect(recordCount(timedOut.ledger, 'gate-first')).toBe(1);
    expect(timedOut.graph).toEqual({
      ready: [],
      completed: ['gate-first', 'start'],
      waiting: [],
      prevented: ['finish', 'gate-second'],
    });

    const restoredLedger = checkpointRoundTrip(timedOut.ledger);
    const restoredState = checkpointRoundTrip(timedOut.state);
    expect(replayWorkflowGraph(document, contentDigest, restoredLedger)).toEqual(timedOut.graph);

    expect(() => replayGate('gate-second', restoredLedger, [{ at: 1150 }])).toThrow(
      'Human node is not ready',
    );
    expect(restoredLedger).toEqual(timedOut.ledger);

    const lateFirst = replayGate(
      'gate-first',
      restoredLedger,
      [{ at: 1200, signal: firstSignal }],
      restoredState,
    );
    expect(lateFirst).toEqual(timedOut);
  });
});
