import { describe, expect, it } from 'vitest';
import {
  replayHumanWorkflowGateWithCheckpoint,
  type HumanReplayCheckpoint,
} from '../src/human-replay-checkpoint.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal } from '../src/workflow-human-gate.js';
import {
  replayHumanWorkflowGate,
  type HumanGateObservation,
} from '../src/workflow-human-replay.js';

const document = {
  schemaVersion: 1 as const,
  key: 'direct-human-replay-clock',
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

const contentDigest = 'c'.repeat(64);
const readyLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};

const allowedSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin', allowed: true },
};

const deniedSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin', allowed: false },
};

const wrongRoleSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'viewer' as never, allowed: true },
};

const wrongRunSignal: HumanGateSignal = {
  runId: 'run-2',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin', allowed: true },
};

const wrongNodeSignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'other',
  roleCheck: { role: 'repo_admin', allowed: true },
};

function runDirect(
  observations: readonly HumanGateObservation[],
  ledger: WorkflowCompletionLedger = readyLedger,
  priorState?: Parameters<typeof replayHumanWorkflowGate>[0]['priorState'],
) {
  return replayHumanWorkflowGate({
    runId: 'run-1',
    document,
    contentDigest,
    nodeId: 'approve',
    ledger,
    observations,
    ...(priorState ? { priorState } : {}),
  });
}

function runCheckpoint(
  observations: readonly HumanGateObservation[],
  ledger: WorkflowCompletionLedger = readyLedger,
) {
  return replayHumanWorkflowGateWithCheckpoint({
    runId: 'run-1',
    document,
    contentDigest,
    nodeId: 'approve',
    ledger,
    observations,
  });
}

function resumeCheckpoint(
  checkpoint: HumanReplayCheckpoint,
  observations: readonly HumanGateObservation[],
) {
  return replayHumanWorkflowGateWithCheckpoint({
    runId: 'run-1',
    document,
    contentDigest,
    nodeId: 'approve',
    checkpoint,
    observations,
  });
}

function expectParity(
  direct: ReturnType<typeof runDirect>,
  checkpointed: ReturnType<typeof runCheckpoint>,
) {
  expect(direct.state).toEqual(checkpointed.checkpoint.state);
  expect(direct.ledger).toEqual(checkpointed.checkpoint.ledger);
  expect(direct.graph).toEqual(checkpointed.graph);
  const approveRecords = direct.ledger.records.filter((record) => record.nodeId === 'approve');
  expect(approveRecords.length).toBeLessThanOrEqual(1);
}

describe('direct human replay observation capture parity', () => {
  it('reads a changing start time getter once in both direct and checkpoint replay', () => {
    const makeBatch = () => {
      let reads = 0;
      const obs: HumanGateObservation = {
        get at() {
          reads += 1;
          return reads === 1 ? 1000 : 1200;
        },
      };
      return { observations: [obs], getReads: () => reads };
    };

    const directBatch = makeBatch();
    const checkpointBatch = makeBatch();
    const directLedger = structuredClone(readyLedger);
    const checkpointLedger = structuredClone(readyLedger);

    const direct = runDirect(directBatch.observations, directLedger);
    const checkpointed = runCheckpoint(checkpointBatch.observations, checkpointLedger);

    expect(directBatch.getReads()).toBe(1);
    expect(checkpointBatch.getReads()).toBe(1);
    expect(direct.state).toMatchObject({ startedAt: 1000, deadline: 1100, status: 'pending' });
    expect(checkpointed.checkpoint.lastObservedAt).toBe(1000);
    expect(direct.ledger.records).toEqual(readyLedger.records);
    expect(direct.graph.ready).not.toContain('finish');
    expectParity(direct, checkpointed);
    expect(directLedger).toEqual(readyLedger);
    expect(checkpointLedger).toEqual(readyLedger);
  });

  it('handles denied followed by allowed signals with changing time getters identically', () => {
    const makeBatch = () => {
      let deniedReads = 0;
      let allowedReads = 0;
      let roleReads = 0;
      let allowedFlagReads = 0;
      const observations: HumanGateObservation[] = [
        { at: 1000 },
        {
          get at() {
            deniedReads += 1;
            return deniedReads === 1 ? 1040 : 1150;
          },
          signal: deniedSignal,
        },
        {
          get at() {
            allowedReads += 1;
            return allowedReads === 1 ? 1099 : 1100;
          },
          signal: {
            runId: 'run-1',
            nodeId: 'approve',
            roleCheck: {
              get role() {
                roleReads += 1;
                return roleReads === 1 ? ('repo_admin' as const) : ('viewer' as never);
              },
              get allowed() {
                allowedFlagReads += 1;
                return allowedFlagReads === 1;
              },
            },
          },
        },
      ];
      return {
        observations,
        counts: () => ({ deniedReads, allowedReads, roleReads, allowedFlagReads }),
      };
    };

    const directBatch = makeBatch();
    const checkpointBatch = makeBatch();

    const direct = runDirect(directBatch.observations);
    const checkpointed = runCheckpoint(checkpointBatch.observations);

    expect(directBatch.counts()).toEqual({
      deniedReads: 1,
      allowedReads: 1,
      roleReads: 1,
      allowedFlagReads: 1,
    });
    expect(checkpointBatch.counts()).toEqual({
      deniedReads: 1,
      allowedReads: 1,
      roleReads: 1,
      allowedFlagReads: 1,
    });
    expect(direct.state).toMatchObject({ startedAt: 1000, deadline: 1100, status: 'completed' });
    expect(direct.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);
    expect(direct.graph.ready).toContain('finish');
    expect(checkpointed.checkpoint.lastObservedAt).toBe(1099);
    expectParity(direct, checkpointed);
  });

  it('applies timeout strictly at the exact deadline even when allowed signal getter drifts', () => {
    const makeBatch = () => {
      let reads = 0;
      const observations: HumanGateObservation[] = [
        { at: 1000 },
        {
          get at() {
            reads += 1;
            return reads === 1 ? 1100 : 1099;
          },
          signal: allowedSignal,
        },
      ];
      return { observations, getReads: () => reads };
    };

    const directBatch = makeBatch();
    const checkpointBatch = makeBatch();

    const direct = runDirect(directBatch.observations);
    const checkpointed = runCheckpoint(checkpointBatch.observations);

    expect(directBatch.getReads()).toBe(1);
    expect(checkpointBatch.getReads()).toBe(1);
    expect(direct.state).toMatchObject({ startedAt: 1000, deadline: 1100, status: 'incomplete' });
    expect(direct.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'failed' },
    ]);
    expect(direct.graph.prevented).toContain('finish');
    expect(direct.graph.ready).not.toContain('finish');
    expect(checkpointed.checkpoint.lastObservedAt).toBe(1100);
    expectParity(direct, checkpointed);
  });

  it('rejects reordered observations in both direct and checkpoint replay without mutating inputs', () => {
    const directLedger = structuredClone(readyLedger);
    const checkpointLedger = structuredClone(readyLedger);
    const batch: HumanGateObservation[] = [
      { at: 1000 },
      { at: 1050, signal: deniedSignal },
      { at: 1049, signal: allowedSignal },
    ];

    expect(() => runDirect(batch, directLedger)).toThrow(
      'Observation time precedes previous observation',
    );
    expect(() => runCheckpoint(batch, checkpointLedger)).toThrow(
      'Observation time precedes previous observation',
    );
    expect(directLedger).toEqual(readyLedger);
    expect(checkpointLedger).toEqual(readyLedger);
  });

  it('preserves checkpoint cross-batch ordering checks', () => {
    const started = runCheckpoint([{ at: 1000 }, { at: 1050, signal: deniedSignal }]);
    const before = structuredClone(started.checkpoint);

    expect(() =>
      resumeCheckpoint(started.checkpoint, [{ at: 1049, signal: allowedSignal }]),
    ).toThrow('Observation time precedes previous observation');
    expect(started.checkpoint).toEqual(before);

    const completed = resumeCheckpoint(started.checkpoint, [{ at: 1050, signal: allowedSignal }]);
    expect(completed.checkpoint.state.status).toBe('completed');
    expect(completed.checkpoint.lastObservedAt).toBe(1050);
    expect(completed.checkpoint.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);
  });

  it('keeps terminal replays idempotent with a single ledger record in both modes', () => {
    const completedDirect = runDirect([{ at: 1000 }, { at: 1050, signal: allowedSignal }]);
    const completedCheckpoint = runCheckpoint([{ at: 1000 }, { at: 1050, signal: allowedSignal }]);

    const dupDirect = runDirect(
      [
        { at: 1060, signal: deniedSignal },
        { at: 1100, signal: allowedSignal },
        { at: 1200, signal: allowedSignal },
      ],
      completedDirect.ledger,
      completedDirect.state,
    );
    const dupCheckpoint = resumeCheckpoint(completedCheckpoint.checkpoint, [
      { at: 1060, signal: deniedSignal },
      { at: 1100, signal: allowedSignal },
      { at: 1200, signal: allowedSignal },
    ]);
    expect(dupDirect.state.status).toBe('completed');
    expect(dupDirect.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);
    expect(dupDirect.graph.ready).toContain('finish');
    expectParity(dupDirect, dupCheckpoint);

    const timedOutDirect = runDirect([{ at: 1000 }, { at: 1100, signal: allowedSignal }]);
    const timedOutCheckpoint = runCheckpoint([{ at: 1000 }, { at: 1100, signal: allowedSignal }]);

    const dupTimedOutDirect = runDirect(
      [{ at: 1200, signal: allowedSignal }],
      timedOutDirect.ledger,
      timedOutDirect.state,
    );
    const dupTimedOutCheckpoint = resumeCheckpoint(timedOutCheckpoint.checkpoint, [
      { at: 1200, signal: allowedSignal },
    ]);
    expect(dupTimedOutDirect.state.status).toBe('incomplete');
    expect(dupTimedOutDirect.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'failed' },
    ]);
    expect(dupTimedOutDirect.graph.prevented).toContain('finish');
    expectParity(dupTimedOutDirect, dupTimedOutCheckpoint);
  });

  it('ignores mutations performed by later getters and rejects sparse batches in direct replay', () => {
    const firstRoleCheck = { role: 'repo_admin' as const, allowed: true };
    const first: { at: number; signal: HumanGateSignal } = {
      at: 1050,
      signal: { runId: 'run-1', nodeId: 'approve', roleCheck: firstRoleCheck },
    };
    const observations: HumanGateObservation[] = [{ at: 1000 }, first];
    observations.push({
      get at() {
        first.at = 1100;
        firstRoleCheck.allowed = false;
        observations.push({ at: 1500, signal: deniedSignal });
        return 1060;
      },
    });

    const direct = runDirect(observations);
    expect(direct.state.status).toBe('completed');
    expect(direct.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);
    expect(direct.graph.ready).toContain('finish');

    const ledger = structuredClone(readyLedger);
    const sparse = new Array<HumanGateObservation>(2);
    sparse[1] = { at: 1000 };
    expect(() => runDirect(sparse, ledger)).toThrow('Observation batch must be dense');
    expect(ledger).toEqual(readyLedger);
  });

  it('preserves existing role, run and node authorization decisions', () => {
    const batch: HumanGateObservation[] = [
      { at: 1000 },
      { at: 1010, signal: wrongRoleSignal },
      { at: 1020, signal: wrongRunSignal },
      { at: 1030, signal: wrongNodeSignal },
      { at: 1040, signal: deniedSignal },
    ];

    const direct = runDirect(batch);
    const checkpointed = runCheckpoint(batch);

    expect(direct.state.status).toBe('pending');
    expect(direct.ledger.records).toEqual(readyLedger.records);
    expect(direct.graph.ready).not.toContain('finish');
    expectParity(direct, checkpointed);
  });
});
