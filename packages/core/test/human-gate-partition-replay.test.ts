import { describe, expect, it } from 'vitest';
import {
  replayHumanWorkflowGateWithCheckpoint,
  type HumanReplayCheckpoint,
  type HumanWorkflowCheckpointReplay,
} from '../src/human-replay-checkpoint.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal } from '../src/workflow-human-gate.js';
import type { HumanGateObservation } from '../src/workflow-human-replay.js';

const START_AT = 1000;
const TIMEOUT_MS = 100;
const DEADLINE = START_AT + TIMEOUT_MS;

const document = {
  schemaVersion: 1 as const,
  key: 'human-partition-review',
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
      config: { requiredRole: 'repo_admin' as const, timeoutMs: TIMEOUT_MS },
    },
    { id: 'finish', type: 'finish' as const, dependsOn: ['approve'], config: {} },
  ],
};

const contentDigest = 'd'.repeat(64);
const readyLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};

// Synthetic supplied role checks only; authoritative role checks and revocation are out of scope.
const authorizedSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin', allowed: true },
};
const deniedAdminSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin', allowed: false },
};
const irrelevantActorSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'contributor_reviewer', allowed: true },
};
const wrongRunSignal: HumanGateSignal = {
  runId: 'run-2',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin', allowed: true },
};
const wrongNodeSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'other-gate',
  roleCheck: { role: 'repo_admin', allowed: true },
};

function serializeAndRestore(checkpoint: HumanReplayCheckpoint): HumanReplayCheckpoint {
  return JSON.parse(JSON.stringify(checkpoint)) as HumanReplayCheckpoint;
}

function replayUninterrupted(
  observations: readonly HumanGateObservation[],
): HumanWorkflowCheckpointReplay {
  return replayHumanWorkflowGateWithCheckpoint({
    runId: 'run-1',
    document,
    contentDigest,
    nodeId: 'approve',
    ledger: readyLedger,
    observations,
  });
}

function replayInBatches(
  batches: readonly (readonly HumanGateObservation[])[],
): HumanWorkflowCheckpointReplay {
  const [first, ...rest] = batches;
  if (first === undefined) throw new Error('At least one batch is required');

  let result = replayHumanWorkflowGateWithCheckpoint({
    runId: 'run-1',
    document,
    contentDigest,
    nodeId: 'approve',
    ledger: readyLedger,
    observations: first,
  });

  expect(result.checkpoint.state.startedAt).toBe(START_AT);
  expect(result.checkpoint.state.deadline).toBe(DEADLINE);

  for (const batch of rest) {
    const restored = serializeAndRestore(result.checkpoint);
    result = replayHumanWorkflowGateWithCheckpoint({
      runId: 'run-1',
      document,
      contentDigest,
      nodeId: 'approve',
      checkpoint: restored,
      observations: batch,
    });
    expect(result.checkpoint.state.startedAt).toBe(START_AT);
    expect(result.checkpoint.state.deadline).toBe(DEADLINE);
  }

  return result;
}

/** Enumerate every partition of items into non-empty contiguous batches (2^(n-1) splits). */
function enumerateAllSplits<T>(items: readonly T[]): T[][][] {
  if (items.length === 0) return [];
  const splits: T[][][] = [];
  const boundaryCount = items.length - 1;
  const totalMasks = 1 << boundaryCount;

  for (let mask = 0; mask < totalMasks; mask += 1) {
    const batches: T[][] = [];
    let start = 0;
    for (let i = 0; i < boundaryCount; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        batches.push(items.slice(start, i + 1));
        start = i + 1;
      }
    }
    batches.push(items.slice(start));
    splits.push(batches);
  }

  return splits;
}

function assertInvariants(
  actual: HumanWorkflowCheckpointReplay,
  expected: HumanWorkflowCheckpointReplay,
  expectedStatus: 'pending' | 'completed' | 'incomplete',
  expectedLastObservedAt: number,
): void {
  expect(actual).toEqual(expected);
  expect(actual.checkpoint.state.startedAt).toBe(START_AT);
  expect(actual.checkpoint.state.deadline).toBe(DEADLINE);
  expect(actual.checkpoint.state.status).toBe(expectedStatus);
  expect(actual.checkpoint.lastObservedAt).toBe(expectedLastObservedAt);

  const gateRecords = actual.checkpoint.ledger.records.filter(
    (record) => record.nodeId === 'approve',
  );
  if (expectedStatus === 'pending') {
    expect(gateRecords).toEqual([]);
    expect(actual.graph.ready).toEqual(['approve']);
    expect(actual.graph.waiting).toEqual(['finish']);
    expect(actual.graph.prevented).toEqual([]);
    expect(actual.graph.completed).toEqual(['start']);
  } else if (expectedStatus === 'completed') {
    expect(gateRecords).toEqual([{ nodeId: 'approve', status: 'succeeded' }]);
    expect(actual.graph.ready).toEqual(['finish']);
    expect(actual.graph.waiting).toEqual([]);
    expect(actual.graph.prevented).toEqual([]);
    expect(actual.graph.completed).toEqual(['approve', 'start']);
  } else {
    expect(gateRecords).toEqual([{ nodeId: 'approve', status: 'failed' }]);
    expect(actual.graph.ready).toEqual([]);
    expect(actual.graph.waiting).toEqual([]);
    expect(actual.graph.prevented).toEqual(['finish']);
    expect(actual.graph.completed).toEqual(['approve', 'start']);
  }
}

interface PartitionScenario {
  readonly name: string;
  readonly observations: readonly HumanGateObservation[];
  readonly expectedStatus: 'pending' | 'completed' | 'incomplete';
  readonly expectedLastObservedAt: number;
}

const scenarios: readonly PartitionScenario[] = [
  {
    name: 'authorized observation immediately before deadline after ignored signals',
    observations: [
      { at: 1000, signal: irrelevantActorSignal },
      { at: 1000, signal: wrongRunSignal },
      { at: 1050, signal: wrongNodeSignal },
      { at: 1050, signal: deniedAdminSignal },
      { at: 1099, signal: authorizedSignal },
    ],
    expectedStatus: 'completed',
    expectedLastObservedAt: 1099,
  },
  {
    name: 'timeout tie at exact deadline with authorized signal',
    observations: [
      { at: 1000 },
      { at: 1040, signal: irrelevantActorSignal },
      { at: 1040, signal: wrongRunSignal },
      { at: 1099, signal: wrongNodeSignal },
      { at: 1100, signal: authorizedSignal },
    ],
    expectedStatus: 'incomplete',
    expectedLastObservedAt: 1100,
  },
  {
    name: 'equal-timestamp burst before deadline ending in authorized observation',
    observations: [
      { at: 1000 },
      { at: 1099, signal: irrelevantActorSignal },
      { at: 1099, signal: deniedAdminSignal },
      { at: 1099, signal: wrongNodeSignal },
      { at: 1099, signal: authorizedSignal },
    ],
    expectedStatus: 'completed',
    expectedLastObservedAt: 1099,
  },
  {
    name: 'terminal redelivery after completion including timeout-boundary duplicate',
    observations: [
      { at: 1000, signal: wrongRunSignal },
      { at: 1099, signal: authorizedSignal },
      { at: 1099, signal: deniedAdminSignal },
      { at: 1100, signal: authorizedSignal },
      { at: 1120, signal: irrelevantActorSignal },
    ],
    expectedStatus: 'completed',
    expectedLastObservedAt: 1120,
  },
  {
    name: 'terminal redelivery after timeout including late authorized signals',
    observations: [
      { at: 1000 },
      { at: 1050, signal: deniedAdminSignal },
      { at: 1100 },
      { at: 1100, signal: authorizedSignal },
      { at: 1125, signal: authorizedSignal },
    ],
    expectedStatus: 'incomplete',
    expectedLastObservedAt: 1125,
  },
  {
    name: 'pending stream with only irrelevant actors and mismatched identities',
    observations: [
      { at: 1000, signal: irrelevantActorSignal },
      { at: 1020, signal: wrongRunSignal },
      { at: 1020, signal: wrongNodeSignal },
      { at: 1099, signal: deniedAdminSignal },
    ],
    expectedStatus: 'pending',
    expectedLastObservedAt: 1099,
  },
];

describe('human gate partition replay', () => {
  for (const scenario of scenarios) {
    const splits = enumerateAllSplits(scenario.observations);

    it(`matches uninterrupted replay across all ${splits.length} splits: ${scenario.name}`, () => {
      const uninterrupted = replayUninterrupted(scenario.observations);
      assertInvariants(
        uninterrupted,
        uninterrupted,
        scenario.expectedStatus,
        scenario.expectedLastObservedAt,
      );

      for (const batches of splits) {
        const partitioned = replayInBatches(batches);
        assertInvariants(
          partitioned,
          uninterrupted,
          scenario.expectedStatus,
          scenario.expectedLastObservedAt,
        );
      }
    });
  }

  it('preserves outcome, original deadline and lastObservedAt when empty batches are inserted', () => {
    const completedStream: readonly HumanGateObservation[] = [
      { at: 1000 },
      { at: 1050, signal: irrelevantActorSignal },
      { at: 1099, signal: authorizedSignal },
      { at: 1100, signal: authorizedSignal },
    ];
    const expectedCompleted = replayUninterrupted(completedStream);
    const withEmptyBatches = replayInBatches([
      [completedStream[0]!],
      [],
      [],
      [completedStream[1]!],
      [],
      [completedStream[2]!],
      [],
      [completedStream[3]!],
      [],
    ]);
    assertInvariants(withEmptyBatches, expectedCompleted, 'completed', 1100);

    const timeoutStream: readonly HumanGateObservation[] = [
      { at: 1000, signal: wrongNodeSignal },
      { at: 1100, signal: authorizedSignal },
    ];
    const expectedTimeout = replayUninterrupted(timeoutStream);
    const timeoutWithEmpties = replayInBatches([
      [timeoutStream[0]!],
      [],
      [timeoutStream[1]!],
      [],
      [],
    ]);
    assertInvariants(timeoutWithEmpties, expectedTimeout, 'incomplete', 1100);
  });

  it('rejects a backdated observation after checkpoint restore without mutating the checkpoint', () => {
    const started = replayInBatches([
      [{ at: 1000 }],
      [],
      [{ at: 1060, signal: deniedAdminSignal }],
    ]);
    const restoredPending = serializeAndRestore(started.checkpoint);
    const pendingBefore = structuredClone(restoredPending);

    expect(() =>
      replayHumanWorkflowGateWithCheckpoint({
        runId: 'run-1',
        document,
        contentDigest,
        nodeId: 'approve',
        checkpoint: restoredPending,
        observations: [{ at: 1059, signal: authorizedSignal }],
      }),
    ).toThrow('Observation time precedes previous observation');
    expect(restoredPending).toEqual(pendingBefore);

    const timedOut = replayInBatches([[{ at: 1000 }], [{ at: 1100, signal: authorizedSignal }]]);
    const restoredTerminal = serializeAndRestore(timedOut.checkpoint);
    const terminalBefore = structuredClone(restoredTerminal);

    expect(() =>
      replayHumanWorkflowGateWithCheckpoint({
        runId: 'run-1',
        document,
        contentDigest,
        nodeId: 'approve',
        checkpoint: restoredTerminal,
        observations: [{ at: 1099, signal: authorizedSignal }],
      }),
    ).toThrow('Observation time precedes previous observation');
    expect(restoredTerminal).toEqual(terminalBefore);
  });
});
