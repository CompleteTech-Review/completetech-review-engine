import { describe, expect, it } from 'vitest';
import {
  replayHumanWorkflowGateWithCheckpoint,
  type HumanReplayCheckpoint,
} from '../src/human-replay-checkpoint.js';
import { replayWorkflowGraph, type WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal } from '../src/workflow-human-gate.js';
import type { HumanGateObservation } from '../src/workflow-human-replay.js';

const RUN_ID = 'run-handoff-1';
const CONTENT_DIGEST = 'e'.repeat(64);

const document = {
  schemaVersion: 1 as const,
  key: 'checkpoint-serial-gate-handoff',
  version: 1,
  nodes: [
    {
      id: 'start',
      type: 'trigger' as const,
      dependsOn: [],
      config: { event: 'pull_request' as const },
    },
    {
      id: 'gate-one',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    {
      id: 'independent-check',
      type: 'shared_scanner' as const,
      dependsOn: ['start'],
      config: {
        scanner: 'static-scan',
        timeoutMs: 500,
        maxCostMicrousd: 1000,
      },
    },
    {
      id: 'gate-two',
      type: 'human' as const,
      dependsOn: ['gate-one', 'independent-check'],
      config: { requiredRole: 'plan_approver' as const, timeoutMs: 150 },
    },
    {
      id: 'finish',
      type: 'finish' as const,
      dependsOn: ['gate-two'],
      config: {},
    },
  ],
};

const startLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest: CONTENT_DIGEST,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};

const gateOneAllowed: HumanGateSignal = {
  runId: RUN_ID,
  nodeId: 'gate-one',
  roleCheck: { role: 'repo_admin', allowed: true },
};

const gateTwoAllowed: HumanGateSignal = {
  runId: RUN_ID,
  nodeId: 'gate-two',
  roleCheck: { role: 'plan_approver', allowed: true },
};

const gateTwoDenied: HumanGateSignal = {
  runId: RUN_ID,
  nodeId: 'gate-two',
  roleCheck: { role: 'plan_approver', allowed: false },
};

const gateTwoWrongRole: HumanGateSignal = {
  runId: RUN_ID,
  nodeId: 'gate-two',
  roleCheck: { role: 'repo_admin', allowed: true },
};

function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function startGate(
  nodeId: 'gate-one' | 'gate-two',
  ledger: WorkflowCompletionLedger,
  observations: readonly HumanGateObservation[],
) {
  return replayHumanWorkflowGateWithCheckpoint({
    runId: RUN_ID,
    document,
    contentDigest: CONTENT_DIGEST,
    nodeId,
    ledger,
    observations,
  });
}

function resumeGate(
  nodeId: 'gate-one' | 'gate-two',
  checkpoint: HumanReplayCheckpoint,
  observations: readonly HumanGateObservation[],
) {
  return replayHumanWorkflowGateWithCheckpoint({
    runId: RUN_ID,
    document,
    contentDigest: CONTENT_DIGEST,
    nodeId,
    checkpoint,
    observations,
  });
}

function withCompletion(
  ledger: WorkflowCompletionLedger,
  nodeId: string,
  status: 'succeeded' | 'failed',
): WorkflowCompletionLedger {
  return {
    ...ledger,
    records: [...ledger.records, { nodeId, status }],
  };
}

function countByNodeId(ledger: WorkflowCompletionLedger, nodeId: string): number {
  return ledger.records.filter((record) => record.nodeId === nodeId).length;
}

describe('checkpoint serial human gate handoff', () => {
  it('holds gate-two until both gate-one and the independent fork branch succeed, and rejects cross-gate checkpoint reuse', () => {
    expect(replayWorkflowGraph(document, CONTENT_DIGEST, startLedger)).toEqual({
      ready: ['gate-one', 'independent-check'],
      completed: ['start'],
      waiting: ['finish', 'gate-two'],
      prevented: [],
    });

    // Gate-two cannot start before either prerequisite completes.
    const startLedgerSnapshot = roundTrip(startLedger);
    expect(() => startGate('gate-two', startLedger, [{ at: 1000 }])).toThrow(
      'Human node is not ready',
    );
    expect(startLedger).toEqual(startLedgerSnapshot);

    // Complete gate-one via a serialized checkpoint round-trip.
    const gateOneStarted = startGate('gate-one', startLedger, [{ at: 1000 }]);
    const gateOneEmpty = resumeGate('gate-one', roundTrip(gateOneStarted.checkpoint), []);
    const gateOneCompleted = resumeGate('gate-one', roundTrip(gateOneEmpty.checkpoint), [
      { at: 1040, signal: gateOneAllowed },
    ]);

    const restoredGateOneCheckpoint = roundTrip(gateOneCompleted.checkpoint);
    expect(restoredGateOneCheckpoint.state).toMatchObject({
      runId: RUN_ID,
      nodeId: 'gate-one',
      requiredRole: 'repo_admin',
      startedAt: 1000,
      deadline: 1100,
      status: 'completed',
    });
    expect(restoredGateOneCheckpoint.lastObservedAt).toBe(1040);

    // Carrying gate-one's terminal ledger alone still leaves gate-two waiting on independent-check.
    const graphAfterGateOne = replayWorkflowGraph(
      document,
      CONTENT_DIGEST,
      restoredGateOneCheckpoint.ledger,
    );
    expect(graphAfterGateOne).toEqual({
      ready: ['independent-check'],
      completed: ['gate-one', 'start'],
      waiting: ['finish', 'gate-two'],
      prevented: [],
    });
    expect(graphAfterGateOne).toEqual(gateOneCompleted.graph);

    const ledgerAfterGateOneSnapshot = roundTrip(restoredGateOneCheckpoint.ledger);
    expect(() => startGate('gate-two', restoredGateOneCheckpoint.ledger, [{ at: 1050 }])).toThrow(
      'Human node is not ready',
    );
    expect(restoredGateOneCheckpoint.ledger).toEqual(ledgerAfterGateOneSnapshot);

    // Attempting to resume gate-one's restored checkpoint as gate-two is rejected cleanly.
    const checkpointBeforeReuse = roundTrip(restoredGateOneCheckpoint);
    expect(() => resumeGate('gate-two', restoredGateOneCheckpoint, [{ at: 1050 }])).toThrow(
      'Checkpoint does not match run and pinned node',
    );
    expect(restoredGateOneCheckpoint).toEqual(checkpointBeforeReuse);

    // If the independent fork branch fails, gate-two and finish become prevented.
    const failedBranchLedger = withCompletion(
      restoredGateOneCheckpoint.ledger,
      'independent-check',
      'failed',
    );
    expect(replayWorkflowGraph(document, CONTENT_DIGEST, failedBranchLedger)).toEqual({
      ready: [],
      completed: ['gate-one', 'independent-check', 'start'],
      waiting: [],
      prevented: ['finish', 'gate-two'],
    });
    const failedBranchLedgerSnapshot = roundTrip(failedBranchLedger);
    expect(() => startGate('gate-two', failedBranchLedger, [{ at: 1060 }])).toThrow(
      'Human node is not ready',
    );
    expect(failedBranchLedger).toEqual(failedBranchLedgerSnapshot);

    // If the independent fork branch succeeds, gate-two becomes ready while finish stays waiting.
    const readyForGateTwoLedger = withCompletion(
      restoredGateOneCheckpoint.ledger,
      'independent-check',
      'succeeded',
    );
    expect(replayWorkflowGraph(document, CONTENT_DIGEST, readyForGateTwoLedger)).toEqual({
      ready: ['gate-two'],
      completed: ['gate-one', 'independent-check', 'start'],
      waiting: ['finish'],
      prevented: [],
    });
  });

  it('matches interrupted and uninterrupted execution at every observation boundary on the handoff completion path', () => {
    // Stage 1: gate-one batches (start, empty, denied/equal-time check, authorized completion, late signal).
    const gateOneBatches: (readonly HumanGateObservation[])[] = [
      [{ at: 1000 }],
      [],
      [{ at: 1040, signal: gateOneAllowed }],
      [],
    ];

    const uninterruptedGateOneAll = gateOneBatches.flat();
    let gateOneInterrupted = startGate('gate-one', startLedger, gateOneBatches[0]!);
    let gateOneUninterrupted = startGate(
      'gate-one',
      startLedger,
      uninterruptedGateOneAll.slice(0, 1),
    );

    // Compare after start batch.
    expect(gateOneInterrupted.checkpoint).toEqual(gateOneUninterrupted.checkpoint);
    expect(gateOneInterrupted.graph).toEqual(gateOneUninterrupted.graph);

    let consumedGateOne = gateOneBatches[0]!.length;
    for (const batch of gateOneBatches.slice(1)) {
      const restored = roundTrip(gateOneInterrupted.checkpoint);
      gateOneInterrupted = resumeGate('gate-one', restored, batch);
      consumedGateOne += batch.length;
      gateOneUninterrupted = startGate(
        'gate-one',
        startLedger,
        uninterruptedGateOneAll.slice(0, consumedGateOne),
      );
      expect(gateOneInterrupted.checkpoint).toEqual(gateOneUninterrupted.checkpoint);
      expect(gateOneInterrupted.graph).toEqual(gateOneUninterrupted.graph);
    }

    // Late signal for gate-one past its deadline (1100) leaves it terminal with one ledger record.
    const lateGateOne = resumeGate('gate-one', roundTrip(gateOneInterrupted.checkpoint), [
      { at: 1200, signal: gateOneAllowed },
    ]);
    expect(lateGateOne.checkpoint.state.status).toBe('completed');
    expect(lateGateOne.checkpoint.lastObservedAt).toBe(1200);
    expect(lateGateOne.checkpoint.ledger).toEqual(gateOneInterrupted.checkpoint.ledger);
    expect(countByNodeId(lateGateOne.checkpoint.ledger, 'gate-one')).toBe(1);

    // Carry the terminal ledger from the restored checkpoint through replayWorkflowGraph
    // after the independent fork branch succeeds.
    const handoffLedger = withCompletion(
      roundTrip(gateOneInterrupted.checkpoint.ledger),
      'independent-check',
      'succeeded',
    );
    expect(replayWorkflowGraph(document, CONTENT_DIGEST, handoffLedger)).toEqual({
      ready: ['gate-two'],
      completed: ['gate-one', 'independent-check', 'start'],
      waiting: ['finish'],
      prevented: [],
    });

    // Stage 2: gate-two batches including empty batches, late gate-one signal, denied role,
    // wrong role, and an authorized approval at deadline - 1 (1349).
    const gateTwoBatches: (readonly HumanGateObservation[])[] = [
      [{ at: 1200 }],
      [],
      [{ at: 1220, signal: gateOneAllowed }],
      [{ at: 1250, signal: gateTwoDenied }],
      [],
      [{ at: 1250, signal: gateTwoWrongRole }],
      [{ at: 1349, signal: gateTwoAllowed }],
      [],
      [{ at: 1350, signal: gateTwoDenied }],
    ];

    const uninterruptedGateTwoAll = gateTwoBatches.flat();
    let gateTwoInterrupted = startGate('gate-two', handoffLedger, gateTwoBatches[0]!);
    let consumedGateTwo = gateTwoBatches[0]!.length;
    let gateTwoUninterrupted = startGate(
      'gate-two',
      handoffLedger,
      uninterruptedGateTwoAll.slice(0, consumedGateTwo),
    );

    expect(gateTwoInterrupted.checkpoint).toEqual(gateTwoUninterrupted.checkpoint);
    expect(gateTwoInterrupted.graph).toEqual(gateTwoUninterrupted.graph);

    for (const batch of gateTwoBatches.slice(1)) {
      const restored = roundTrip(gateTwoInterrupted.checkpoint);
      gateTwoInterrupted = resumeGate('gate-two', restored, batch);
      consumedGateTwo += batch.length;
      gateTwoUninterrupted = startGate(
        'gate-two',
        handoffLedger,
        uninterruptedGateTwoAll.slice(0, consumedGateTwo),
      );
      expect(gateTwoInterrupted.checkpoint).toEqual(gateTwoUninterrupted.checkpoint);
      expect(gateTwoInterrupted.graph).toEqual(gateTwoUninterrupted.graph);
    }

    const finalRestored = roundTrip(gateTwoInterrupted.checkpoint);
    expect(finalRestored.state).toMatchObject({
      runId: RUN_ID,
      nodeId: 'gate-two',
      requiredRole: 'plan_approver',
      startedAt: 1200,
      deadline: 1350,
      status: 'completed',
    });
    expect(finalRestored.lastObservedAt).toBe(1350);

    // Every completed node appears exactly once.
    expect(finalRestored.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'gate-one', status: 'succeeded' },
      { nodeId: 'independent-check', status: 'succeeded' },
      { nodeId: 'gate-two', status: 'succeeded' },
    ]);
    for (const nodeId of ['start', 'gate-one', 'independent-check', 'gate-two']) {
      expect(countByNodeId(finalRestored.ledger, nodeId)).toBe(1);
    }
    expect(countByNodeId(finalRestored.ledger, 'finish')).toBe(0);

    // Downstream readiness agrees between restored checkpoint ledger and uninterrupted replay.
    const downstreamFromRestored = replayWorkflowGraph(
      document,
      CONTENT_DIGEST,
      finalRestored.ledger,
    );
    expect(downstreamFromRestored).toEqual({
      ready: ['finish'],
      completed: ['gate-one', 'gate-two', 'independent-check', 'start'],
      waiting: [],
      prevented: [],
    });
    expect(downstreamFromRestored).toEqual(gateTwoUninterrupted.graph);
  });

  it('times out gate-two at its exact deadline even with an authorized signal and agrees across interrupted and uninterrupted replay', () => {
    const gateOneCompleted = resumeGate(
      'gate-one',
      roundTrip(startGate('gate-one', startLedger, [{ at: 1000 }]).checkpoint),
      [{ at: 1040, signal: gateOneAllowed }],
    );
    const handoffLedger = withCompletion(
      roundTrip(gateOneCompleted.checkpoint.ledger),
      'independent-check',
      'succeeded',
    );

    const gateTwoBatches: (readonly HumanGateObservation[])[] = [
      [{ at: 1200 }],
      [],
      [{ at: 1230, signal: gateOneAllowed }],
      [{ at: 1260, signal: gateTwoDenied }],
      [],
      [{ at: 1350, signal: gateTwoAllowed }],
      [],
      [{ at: 1400, signal: gateTwoAllowed }],
    ];

    const uninterruptedAll = gateTwoBatches.flat();
    let interrupted = startGate('gate-two', handoffLedger, gateTwoBatches[0]!);
    let consumed = gateTwoBatches[0]!.length;
    let uninterrupted = startGate('gate-two', handoffLedger, uninterruptedAll.slice(0, consumed));

    expect(interrupted.checkpoint).toEqual(uninterrupted.checkpoint);
    expect(interrupted.graph).toEqual(uninterrupted.graph);

    for (const batch of gateTwoBatches.slice(1)) {
      const restored = roundTrip(interrupted.checkpoint);
      // Confirm a backdated signal across an empty batch is rejected without mutating the checkpoint.
      if (batch.length === 0) {
        const beforeBackdate = roundTrip(restored);
        expect(() =>
          resumeGate('gate-two', restored, [
            { at: restored.lastObservedAt - 1, signal: gateTwoAllowed },
          ]),
        ).toThrow('Observation time precedes previous observation');
        expect(restored).toEqual(beforeBackdate);
      }

      interrupted = resumeGate('gate-two', restored, batch);
      consumed += batch.length;
      uninterrupted = startGate('gate-two', handoffLedger, uninterruptedAll.slice(0, consumed));

      expect(interrupted.checkpoint).toEqual(uninterrupted.checkpoint);
      expect(interrupted.graph).toEqual(uninterrupted.graph);
    }

    const finalRestored = roundTrip(interrupted.checkpoint);
    expect(finalRestored.state).toMatchObject({
      runId: RUN_ID,
      nodeId: 'gate-two',
      requiredRole: 'plan_approver',
      startedAt: 1200,
      deadline: 1350,
      status: 'incomplete',
    });
    expect(finalRestored.lastObservedAt).toBe(1400);
    expect(finalRestored.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'gate-one', status: 'succeeded' },
      { nodeId: 'independent-check', status: 'succeeded' },
      { nodeId: 'gate-two', status: 'failed' },
    ]);
    for (const nodeId of ['start', 'gate-one', 'independent-check', 'gate-two']) {
      expect(countByNodeId(finalRestored.ledger, nodeId)).toBe(1);
    }
    expect(countByNodeId(finalRestored.ledger, 'finish')).toBe(0);

    const downstreamFromRestored = replayWorkflowGraph(
      document,
      CONTENT_DIGEST,
      finalRestored.ledger,
    );
    expect(downstreamFromRestored).toEqual({
      ready: [],
      completed: ['gate-one', 'gate-two', 'independent-check', 'start'],
      waiting: [],
      prevented: ['finish'],
    });
    expect(downstreamFromRestored).toEqual(uninterrupted.graph);
  });

  it('prevents gate-two from starting when gate-one times out even if the independent fork branch succeeds', () => {
    const gateOneStarted = startGate('gate-one', startLedger, [{ at: 1000 }]);
    const gateOneTimedOut = resumeGate('gate-one', roundTrip(gateOneStarted.checkpoint), [
      { at: 1100, signal: gateOneAllowed },
    ]);
    const restoredGateOne = roundTrip(gateOneTimedOut.checkpoint);

    expect(restoredGateOne.state.status).toBe('incomplete');
    expect(countByNodeId(restoredGateOne.ledger, 'gate-one')).toBe(1);

    const ledgerWithBranchSuccess = withCompletion(
      restoredGateOne.ledger,
      'independent-check',
      'succeeded',
    );
    expect(replayWorkflowGraph(document, CONTENT_DIGEST, ledgerWithBranchSuccess)).toEqual({
      ready: [],
      completed: ['gate-one', 'independent-check', 'start'],
      waiting: [],
      prevented: ['finish', 'gate-two'],
    });

    const snapshot = roundTrip(ledgerWithBranchSuccess);
    expect(() => startGate('gate-two', ledgerWithBranchSuccess, [{ at: 1150 }])).toThrow(
      'Human node is not ready',
    );
    expect(ledgerWithBranchSuccess).toEqual(snapshot);
  });
});
