import { describe, expect, it } from 'vitest';
import {
  replayHumanWorkflowGateWithCheckpoint,
  type HumanReplayCheckpoint,
} from '../src/human-replay-checkpoint.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal } from '../src/workflow-human-gate.js';
import type { HumanGateObservation } from '../src/workflow-human-replay.js';

const document = {
  schemaVersion: 1 as const,
  key: 'human-review-time',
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

const contentDigest = 'd'.repeat(64);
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

function start(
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

function resume(checkpoint: HumanReplayCheckpoint, observations: readonly HumanGateObservation[]) {
  return replayHumanWorkflowGateWithCheckpoint({
    runId: 'run-1',
    document,
    contentDigest,
    nodeId: 'approve',
    checkpoint,
    observations,
  });
}

describe('human replay checkpoint time consistency', () => {
  it('reads changing timestamp getters once on start and uses that time for gate state and lastObservedAt', () => {
    const ledger = structuredClone(readyLedger);
    let reads = 0;
    const observation = {
      get at() {
        reads += 1;
        // First read is 1000; subsequent reads drift past deadline or backwards.
        return reads === 1 ? 1000 : 1200;
      },
    } satisfies HumanGateObservation;

    const result = start([observation], ledger);

    expect(reads).toBe(1);
    expect(result.checkpoint.state).toMatchObject({
      startedAt: 1000,
      deadline: 1100,
      status: 'pending',
    });
    expect(result.checkpoint.lastObservedAt).toBe(1000);
    expect(ledger).toEqual(readyLedger);
  });

  it('reads changing timestamp getters once on resume so ordering, transition and lastObservedAt agree', () => {
    const started = start([{ at: 1000 }]);
    const before = structuredClone(started.checkpoint);
    let reads = 0;

    // If reread, the second read (1100) would time out or change lastObservedAt.
    const observation = {
      get at() {
        reads += 1;
        return reads === 1 ? 1050 : 1100;
      },
      signal: allowedSignal,
    } satisfies HumanGateObservation;

    const result = resume(started.checkpoint, [observation]);

    expect(reads).toBe(1);
    expect(result.checkpoint.state.status).toBe('completed');
    expect(result.checkpoint.lastObservedAt).toBe(1050);
    expect(result.checkpoint.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);
    expect(started.checkpoint).toEqual(before);
  });

  it('snapshots signal and roleCheck fields once before delegating', () => {
    const started = start([{ at: 1000 }]);
    let signalReads = 0;
    let roleCheckReads = 0;
    let allowedReads = 0;
    let roleReads = 0;

    const roleCheck = {
      get role() {
        roleReads += 1;
        return roleReads === 1 ? ('repo_admin' as const) : ('viewer' as never);
      },
      get allowed() {
        allowedReads += 1;
        return allowedReads === 1;
      },
    };

    const signal = {
      runId: 'run-1',
      nodeId: 'approve',
      get roleCheck() {
        roleCheckReads += 1;
        return roleCheck;
      },
    };

    const observation = {
      at: 1040,
      get signal() {
        signalReads += 1;
        return signal;
      },
    } satisfies HumanGateObservation;

    const result = resume(started.checkpoint, [observation]);

    expect(signalReads).toBe(1);
    expect(roleCheckReads).toBe(1);
    expect(roleReads).toBe(1);
    expect(allowedReads).toBe(1);
    expect(result.checkpoint.state.status).toBe('completed');
    expect(result.checkpoint.lastObservedAt).toBe(1040);
  });

  it('ignores mutations performed by later observation getters on earlier observations or array tail', () => {
    const started = start([{ at: 1000 }]);
    const firstRoleCheck = { role: 'repo_admin' as const, allowed: true };
    const first: { at: number; signal: HumanGateSignal } = {
      at: 1050,
      signal: {
        runId: 'run-1',
        nodeId: 'approve',
        roleCheck: firstRoleCheck,
      },
    };

    const observations: HumanGateObservation[] = [first];
    const second: HumanGateObservation = {
      get at() {
        // Attempt to mutate the earlier observation and append a later element past the deadline.
        first.at = 1099;
        firstRoleCheck.allowed = false;
        observations.push({ at: 1500, signal: deniedSignal });
        return 1060;
      },
    };
    observations.push(second);

    const result = resume(started.checkpoint, observations);

    // First observation was captured as allowed at 1050; pushed 1500 element was ignored.
    expect(result.checkpoint.state.status).toBe('completed');
    expect(result.checkpoint.lastObservedAt).toBe(1060);
    expect(result.checkpoint.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);
  });

  it('rejects sparse observation arrays without mutating the checkpoint or ledger', () => {
    const ledger = structuredClone(readyLedger);
    const sparseStart = new Array<HumanGateObservation>(2);
    sparseStart[1] = { at: 1000 };

    expect(() => start(sparseStart, ledger)).toThrow('Observation batch must be dense');
    expect(ledger).toEqual(readyLedger);

    const started = start([{ at: 1000 }]);
    const before = structuredClone(started.checkpoint);
    const sparseResume = new Array<HumanGateObservation>(2);
    sparseResume[0] = { at: 1010 };

    expect(() => resume(started.checkpoint, sparseResume)).toThrow(
      'Observation batch must be dense',
    );
    expect(started.checkpoint).toEqual(before);
  });

  it('rejects impossible restored states and leaves the supplied checkpoint and ledger intact', () => {
    const started = start([{ at: 1000 }]);

    const pendingAtDeadline: HumanReplayCheckpoint = {
      ...structuredClone(started.checkpoint),
      lastObservedAt: 1100,
    };
    const pendingAtDeadlineBefore = structuredClone(pendingAtDeadline);
    expect(() => resume(pendingAtDeadline, [])).toThrow(
      'Pending checkpoint cannot have reached its deadline',
    );
    expect(pendingAtDeadline).toEqual(pendingAtDeadlineBefore);

    const pendingPastDeadline: HumanReplayCheckpoint = {
      ...structuredClone(started.checkpoint),
      lastObservedAt: 1101,
    };
    const pendingPastDeadlineBefore = structuredClone(pendingPastDeadline);
    expect(() => resume(pendingPastDeadline, [{ at: 1105, signal: allowedSignal }])).toThrow(
      'Pending checkpoint cannot have reached its deadline',
    );
    expect(pendingPastDeadline).toEqual(pendingPastDeadlineBefore);

    const timedOut = resume(started.checkpoint, [{ at: 1100 }]);
    const timedOutBeforeDeadline: HumanReplayCheckpoint = {
      ...structuredClone(timedOut.checkpoint),
      lastObservedAt: 1099,
    };
    const timedOutBeforeDeadlineSnapshot = structuredClone(timedOutBeforeDeadline);
    expect(() => resume(timedOutBeforeDeadline, [{ at: 1100 }])).toThrow(
      'Timed-out checkpoint precedes its deadline',
    );
    expect(timedOutBeforeDeadline).toEqual(timedOutBeforeDeadlineSnapshot);
  });

  it('allows a completed checkpoint restored with lastObservedAt at or beyond the deadline', () => {
    const started = start([{ at: 1000 }]);
    const completed = resume(started.checkpoint, [{ at: 1050, signal: allowedSignal }]);
    const lateCompleted: HumanReplayCheckpoint = {
      ...structuredClone(completed.checkpoint),
      lastObservedAt: 1500,
    };

    const replayed = resume(lateCompleted, [{ at: 1500, signal: allowedSignal }]);
    expect(replayed.checkpoint.state.status).toBe('completed');
    expect(replayed.checkpoint.lastObservedAt).toBe(1500);
    expect(replayed.checkpoint.ledger).toEqual(completed.checkpoint.ledger);

    const emptyResume = resume(lateCompleted, []);
    expect(emptyResume.checkpoint.state.status).toBe('completed');
    expect(emptyResume.checkpoint.lastObservedAt).toBe(1500);
  });

  it('handles empty resumes, equal timestamps, wrong roles, exact deadline signals and terminal duplicates', () => {
    const started = start([{ at: 1000 }]);
    const empty = resume(started.checkpoint, []);
    expect(empty.checkpoint.state).toMatchObject({
      startedAt: 1000,
      deadline: 1100,
      status: 'pending',
    });
    expect(empty.checkpoint.lastObservedAt).toBe(1000);

    // Wrong role and denied signal at equal timestamp keep gate pending.
    const afterWrongRole = resume(empty.checkpoint, [
      { at: 1099, signal: wrongRoleSignal },
      { at: 1099, signal: deniedSignal },
    ]);
    expect(afterWrongRole.checkpoint.state.status).toBe('pending');
    expect(afterWrongRole.checkpoint.lastObservedAt).toBe(1099);

    // Exact deadline signal times out instead of completing.
    const timedOut = resume(afterWrongRole.checkpoint, [{ at: 1100, signal: allowedSignal }]);
    expect(timedOut.checkpoint.state.status).toBe('incomplete');
    expect(timedOut.checkpoint.lastObservedAt).toBe(1100);
    expect(timedOut.checkpoint.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'failed' },
    ]);

    // Terminal duplicate on timed-out gate stays incomplete.
    const dupTimedOut = resume(timedOut.checkpoint, [{ at: 1200, signal: allowedSignal }]);
    expect(dupTimedOut.checkpoint.state.status).toBe('incomplete');
    expect(dupTimedOut.checkpoint.lastObservedAt).toBe(1200);
    expect(dupTimedOut.checkpoint.ledger).toEqual(timedOut.checkpoint.ledger);

    // Authorized signal at deadline - 1 completes the gate.
    const completed = resume(afterWrongRole.checkpoint, [{ at: 1099, signal: allowedSignal }]);
    expect(completed.checkpoint.state.status).toBe('completed');
    expect(completed.checkpoint.lastObservedAt).toBe(1099);
    expect(completed.checkpoint.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);

    // Terminal duplicate at and beyond deadline stays completed.
    const dupCompleted = resume(completed.checkpoint, [
      { at: 1100, signal: deniedSignal },
      { at: 1250, signal: allowedSignal },
    ]);
    expect(dupCompleted.checkpoint.state.status).toBe('completed');
    expect(dupCompleted.checkpoint.lastObservedAt).toBe(1250);
    expect(dupCompleted.checkpoint.ledger).toEqual(completed.checkpoint.ledger);
  });

  it('leaves the supplied ledger intact when start rejects an invalid or out-of-order batch', () => {
    const ledger = structuredClone(readyLedger);

    expect(() => start([], ledger)).toThrow('A start observation is required');
    expect(ledger).toEqual(readyLedger);

    expect(() => start([{ at: 1050 }, { at: 1049, signal: allowedSignal }], ledger)).toThrow(
      'Observation time precedes previous observation',
    );
    expect(ledger).toEqual(readyLedger);

    expect(() => start([{ at: -1 }], ledger)).toThrow('Invalid gate time');
    expect(ledger).toEqual(readyLedger);
  });
});
