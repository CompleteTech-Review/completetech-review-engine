import { describe, expect, it } from 'vitest';
import {
  replayHumanWorkflowGateWithCheckpoint,
  type HumanReplayCheckpoint,
} from '../src/human-replay-checkpoint.js';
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
const emptyLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [],
};
const readyLedger: WorkflowCompletionLedger = {
  ...emptyLedger,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};
const signal = {
  runId: 'run-1',
  nodeId: 'approve',
  roleCheck: { role: 'repo_admin' as const, allowed: true },
};
const deniedSignal = {
  ...signal,
  roleCheck: { ...signal.roleCheck, allowed: false },
};

const start = (
  observations: { at: number; signal?: typeof signal }[] = [{ at: 1000 }],
  ledger: WorkflowCompletionLedger = readyLedger,
) =>
  replayHumanWorkflowGateWithCheckpoint({
    runId: 'run-1',
    document,
    contentDigest,
    nodeId: 'approve',
    ledger,
    observations,
  });

const resume = (
  checkpoint: HumanReplayCheckpoint,
  observations: { at: number; signal?: typeof signal }[],
  overrides?: Partial<{
    runId: string;
    nodeId: string;
    contentDigest: string;
    document: typeof document;
  }>,
) =>
  replayHumanWorkflowGateWithCheckpoint({
    runId: overrides?.runId ?? 'run-1',
    document: overrides?.document ?? document,
    contentDigest: overrides?.contentDigest ?? contentDigest,
    nodeId: overrides?.nodeId ?? 'approve',
    checkpoint,
    observations,
  });

describe('human replay checkpoint', () => {
  it('returns an owned checkpoint containing gate state, ledger, pinned workflow identity and last observation time', () => {
    const ledger = structuredClone(readyLedger);
    const result = start([{ at: 1000 }], ledger);

    expect(result.checkpoint).toEqual({
      state: {
        runId: 'run-1',
        nodeId: 'approve',
        requiredRole: 'repo_admin',
        startedAt: 1000,
        deadline: 1100,
        status: 'pending',
      },
      ledger: readyLedger,
      workflow: {
        key: document.key,
        version: document.version,
        contentDigest,
      },
      lastObservedAt: 1000,
    });

    // Mutating caller inputs must not affect the returned checkpoint.
    ledger.records.push({ nodeId: 'approve', status: 'succeeded' });
    expect(result.checkpoint.ledger.records).toEqual(readyLedger.records);
    expect(result.checkpoint.ledger).not.toBe(ledger);

    // Mutating the returned checkpoint must not affect a subsequent resume snapshot when cloned before passing.
    const next = resume(result.checkpoint, [{ at: 1020 }]);
    expect(next.checkpoint.state).not.toBe(result.checkpoint.state);
    expect(next.checkpoint.ledger).not.toBe(result.checkpoint.ledger);
    expect(next.checkpoint.workflow).not.toBe(result.checkpoint.workflow);
  });

  it('rejects starting when the pinned human node is not ready', () => {
    expect(() => start([{ at: 1000 }], emptyLedger)).toThrow('Human node is not ready');
  });

  it('rejects a backdated authorized signal in a later batch even when later than startedAt', () => {
    const started = start([{ at: 1000 }]);
    const afterDenied = resume(started.checkpoint, [{ at: 1050, signal: deniedSignal }]);
    expect(afterDenied.checkpoint.state.status).toBe('pending');
    expect(afterDenied.checkpoint.lastObservedAt).toBe(1050);

    const checkpointBefore = structuredClone(afterDenied.checkpoint);
    expect(() => resume(afterDenied.checkpoint, [{ at: 1049, signal }])).toThrow(
      'Observation time precedes previous observation',
    );
    expect(afterDenied.checkpoint).toEqual(checkpointBefore);
  });

  it('allows equal observation timestamps across batches and delegates signal and role checks', () => {
    const started = start([{ at: 1000 }]);
    const afterDenied = resume(started.checkpoint, [{ at: 1050, signal: deniedSignal }]);
    const checkpointBefore = structuredClone(afterDenied.checkpoint);

    const wrongRole = resume(afterDenied.checkpoint, [
      { at: 1050, signal: { ...signal, roleCheck: { role: 'viewer' as never, allowed: true } } },
    ]);
    expect(wrongRole.checkpoint.state.status).toBe('pending');
    expect(wrongRole.checkpoint.lastObservedAt).toBe(1050);

    const wrongRun = resume(wrongRole.checkpoint, [
      { at: 1050, signal: { ...signal, runId: 'run-2' } },
    ]);
    expect(wrongRun.checkpoint.state.status).toBe('pending');
    expect(wrongRun.checkpoint.lastObservedAt).toBe(1050);

    const authorized = resume(wrongRun.checkpoint, [{ at: 1050, signal }]);
    expect(authorized.checkpoint.state.status).toBe('completed');
    expect(authorized.checkpoint.lastObservedAt).toBe(1050);
    expect(authorized.checkpoint.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'succeeded' },
    ]);
    expect(authorized.graph.ready).toContain('finish');
    expect(afterDenied.checkpoint).toEqual(checkpointBefore);
  });

  it('preserves original deadline and lastObservedAt across empty batches and times out at the exact boundary', () => {
    const started = start([{ at: 1000 }]);
    const observed = resume(started.checkpoint, [{ at: 1080 }]);
    const empty1 = resume(observed.checkpoint, []);
    const empty2 = resume(empty1.checkpoint, []);

    expect(empty2.checkpoint.state).toMatchObject({
      startedAt: 1000,
      deadline: 1100,
      status: 'pending',
    });
    expect(empty2.checkpoint.lastObservedAt).toBe(1080);

    const emptyBefore = structuredClone(empty2.checkpoint);
    expect(() => resume(empty2.checkpoint, [{ at: 1079, signal }])).toThrow(
      'Observation time precedes previous observation',
    );
    expect(empty2.checkpoint).toEqual(emptyBefore);

    const timedOut = resume(empty2.checkpoint, [{ at: 1100, signal }]);
    expect(timedOut.checkpoint.state).toMatchObject({
      startedAt: 1000,
      deadline: 1100,
      status: 'incomplete',
    });
    expect(timedOut.checkpoint.lastObservedAt).toBe(1100);
    expect(timedOut.checkpoint.ledger.records).toEqual([
      ...readyLedger.records,
      { nodeId: 'approve', status: 'failed' },
    ]);
    expect(timedOut.graph.prevented).toContain('finish');
    expect(timedOut.graph.completed).not.toContain('finish');
  });

  it('keeps terminal checkpoints terminal on replay and still rejects backdated observations', () => {
    const started = start([{ at: 1000 }]);
    const completed = resume(started.checkpoint, [{ at: 1050, signal }]);
    const replayed = resume(completed.checkpoint, [{ at: 1200, signal }]);

    expect(replayed.checkpoint.state).toEqual(completed.checkpoint.state);
    expect(replayed.checkpoint.ledger).toEqual(completed.checkpoint.ledger);
    expect(replayed.checkpoint.lastObservedAt).toBe(1200);
    expect(replayed.graph).toEqual(completed.graph);

    const beforeReject = structuredClone(replayed.checkpoint);
    expect(() => resume(replayed.checkpoint, [{ at: 1199, signal }])).toThrow(
      'Observation time precedes previous observation',
    );
    expect(replayed.checkpoint).toEqual(beforeReject);

    const timedOut = resume(started.checkpoint, [{ at: 1100 }]);
    const replayedTimeout = resume(timedOut.checkpoint, [{ at: 1100, signal }]);
    expect(replayedTimeout.checkpoint.state.status).toBe('incomplete');
    expect(replayedTimeout.checkpoint.ledger).toEqual(timedOut.checkpoint.ledger);
    expect(replayedTimeout.checkpoint.lastObservedAt).toBe(1100);
  });

  it('rejects resuming for another run, another node or a different pinned workflow identity without mutating the checkpoint', () => {
    const started = start([{ at: 1000 }]);
    const before = structuredClone(started.checkpoint);

    expect(() => resume(started.checkpoint, [{ at: 1010 }], { runId: 'run-2' })).toThrow(
      'Checkpoint does not match run and pinned node',
    );
    const twoGateDocument = {
      ...document,
      nodes: [
        document.nodes[0]!,
        document.nodes[1]!,
        {
          id: 'secondary-approve',
          type: 'human' as const,
          dependsOn: ['start'],
          config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
        },
        {
          id: 'finish',
          type: 'finish' as const,
          dependsOn: ['approve', 'secondary-approve'],
          config: {},
        },
      ],
    };
    const twoGateStarted = replayHumanWorkflowGateWithCheckpoint({
      runId: 'run-1',
      document: twoGateDocument,
      contentDigest,
      nodeId: 'approve',
      ledger: readyLedger,
      observations: [{ at: 1000 }],
    });
    const twoGateBefore = structuredClone(twoGateStarted.checkpoint);

    expect(() =>
      resume(twoGateStarted.checkpoint, [{ at: 1010 }], {
        document: twoGateDocument,
        nodeId: 'secondary-approve',
      }),
    ).toThrow('Checkpoint does not match run and pinned node');
    expect(twoGateStarted.checkpoint).toEqual(twoGateBefore);
    expect(() =>
      resume(started.checkpoint, [{ at: 1010 }], { contentDigest: 'b'.repeat(64) }),
    ).toThrow('Checkpoint does not match pinned workflow');
    expect(() =>
      resume(started.checkpoint, [{ at: 1010 }], { document: { ...document, version: 2 } }),
    ).toThrow('Checkpoint does not match pinned workflow');
    expect(() =>
      resume(started.checkpoint, [{ at: 1010 }], { document: { ...document, key: 'other-key' } }),
    ).toThrow('Checkpoint does not match pinned workflow');

    expect(started.checkpoint).toEqual(before);
  });

  it('rejects a tampered checkpoint whose lastObservedAt precedes startedAt or whose ledger pin differs', () => {
    const started = start([{ at: 1000 }]);
    const badTime = { ...structuredClone(started.checkpoint), lastObservedAt: 999 };
    const badTimeBefore = structuredClone(badTime);
    expect(() => resume(badTime, [{ at: 1000 }])).toThrow(
      'Checkpoint last observation precedes gate start',
    );
    expect(badTime).toEqual(badTimeBefore);

    const badPin = {
      ...structuredClone(started.checkpoint),
      ledger: { ...structuredClone(started.checkpoint.ledger), contentDigest: 'c'.repeat(64) },
    };
    const badPinBefore = structuredClone(badPin);
    expect(() => resume(badPin, [{ at: 1000 }])).toThrow(
      'Checkpoint does not match pinned workflow',
    );
    expect(badPin).toEqual(badPinBefore);
  });

  it('rejects decreasing timestamps inside a single resumed batch without mutating the checkpoint', () => {
    const started = start([{ at: 1000 }]);
    const before = structuredClone(started.checkpoint);

    expect(() =>
      resume(started.checkpoint, [
        { at: 1060, signal: deniedSignal },
        { at: 1059, signal },
      ]),
    ).toThrow('Observation time precedes previous observation');
    expect(started.checkpoint).toEqual(before);
  });
});
