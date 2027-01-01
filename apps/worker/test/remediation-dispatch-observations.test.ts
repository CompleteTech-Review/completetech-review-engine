import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowNode,
} from '@ctr/core';
import {
  executeRemediationCycles,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';
import type { WorkflowNodeDispatchInput } from '../src/workflow-node-dispatch.js';
import {
  dispatchWorkflowNodeWithObservation,
  type WorkflowStageObservation,
} from '../src/workflow-stage-observations.js';

const reReviewNode: Extract<WorkflowNode, { type: 're_review' }> = {
  id: 'rerun',
  type: 're_review',
  dependsOn: ['start'],
  config: {
    maxIterations: 3,
    scope: 'changed_files',
    timeoutMs: 1000,
    maxCostMicrousd: 100,
  },
};

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'remediation-dispatch-test',
  version: 1,
  nodes: [
    {
      id: 'start',
      type: 'trigger',
      dependsOn: [],
      config: { event: 'pull_request' },
    },
    reReviewNode,
    {
      id: 'end',
      type: 'finish',
      dependsOn: ['rerun'],
      config: {},
    },
  ],
});

const contentDigest = 'a'.repeat(64);
const run = { tenantId: 'tenant-test', runId: 'run-test' };
const event = { type: 'pull_request' as const, admitted: true as const };
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));

const ledger = (records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest,
  records,
});

const tickClock = (...times: number[]) => {
  let index = 0;
  return () => {
    const value = times[index];
    index += 1;
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};

type AppendFailure = {
  point: 'before-commit' | 'after-commit';
  message: string;
};

function createMemoryCycleStore(
  initial: readonly CycleRecord[] = [],
  initialFailure?: AppendFailure,
) {
  const records: CycleRecord[] = structuredClone([...initial]);
  let failure = initialFailure;
  let tail = Promise.resolve();
  const appendSpy = vi.fn(async (record: CycleRecord) => {
    if (failure?.point === 'before-commit') {
      const { message } = failure;
      failure = undefined;
      throw new Error(message);
    }
    records.push(structuredClone(record));
    if (failure?.point === 'after-commit') {
      const { message } = failure;
      failure = undefined;
      throw new Error(message);
    }
  });
  const store: CycleStore = {
    async withLock(_key, operation) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    async list() {
      return structuredClone(records);
    },
    append: appendSpy,
  };
  return {
    store,
    records,
    appendSpy,
    snapshot: () => structuredClone(records),
  };
}

function dispatchInput(
  records: WorkflowCompletionLedger['records'],
  store: CycleStore,
  verify: Parameters<typeof executeRemediationCycles>[1]['verify'],
): WorkflowNodeDispatchInput {
  return {
    document,
    contentDigest,
    ledger: ledger(records),
    nodeId: reReviewNode.id,
    event,
    outputs: { start: event },
    copyOutput,
    handlers: {
      re_review: ({ node }) =>
        executeRemediationCycles({ runId: run.runId, node }, { store, verify }),
    },
  };
}

function expectBoundedObservation(
  observation: WorkflowStageObservation | undefined,
  expected: {
    startedAt: number;
    finishedAt: number;
    status: 'succeeded' | 'failed';
  },
  forbiddenEvidenceRefs: readonly string[],
) {
  expect(observation).toEqual({
    run,
    workflow: { key: document.key, version: document.version, contentDigest },
    node: { id: reReviewNode.id, type: 're_review' },
    startedAt: expected.startedAt,
    finishedAt: expected.finishedAt,
    status: expected.status,
  });
  expect(Object.keys(observation ?? {}).sort()).toEqual([
    'finishedAt',
    'node',
    'run',
    'startedAt',
    'status',
    'workflow',
  ]);
  const serialized = JSON.stringify(observation);
  for (const ref of forbiddenEvidenceRefs) {
    expect(serialized).not.toContain(ref);
  }
}

describe('observed re_review remediation dispatch', () => {
  it('records one bounded observation and one cycle record on immediate resolution', async () => {
    const cycleStore = createMemoryCycleStore();
    const evidenceRef = 'evidence/cycle-1-resolved';
    const verify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: [evidenceRef],
    }));

    const observed = await dispatchWorkflowNodeWithObservation(
      dispatchInput([{ nodeId: 'start', status: 'succeeded' }], cycleStore.store, verify),
      run,
      tickClock(10, 15),
    );

    expect(observed.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'rerun', status: 'succeeded' },
      outcome: 'succeeded',
      output: { outcome: 'resolved', cycles: 1 },
    });
    expectBoundedObservation(
      observed.observation,
      { startedAt: 10, finishedAt: 15, status: 'succeeded' },
      [evidenceRef],
    );
    expect(verify).toHaveBeenCalledTimes(1);
    expect(cycleStore.records).toEqual([
      {
        runId: run.runId,
        nodeId: reReviewNode.id,
        nodeConfig: reReviewNode.config,
        dependsOn: reReviewNode.dependsOn,
        cycle: 1,
        scope: 'changed_files',
        outcome: 'resolved',
        evidenceRefs: [evidenceRef],
      },
    ]);
  });

  it('produces one bounded observation across multiple cycles when resolved on the final permitted cycle', async () => {
    const cycleStore = createMemoryCycleStore();
    const evidenceRefs = ['evidence/cycle-1', 'evidence/cycle-2', 'evidence/cycle-3-final'];
    const verify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: cycle === 3 ? ('resolved' as const) : ('unresolved' as const),
      evidenceRefs: [evidenceRefs[cycle - 1]!],
    }));

    const observed = await dispatchWorkflowNodeWithObservation(
      dispatchInput([{ nodeId: 'start', status: 'succeeded' }], cycleStore.store, verify),
      run,
      tickClock(20, 35),
    );

    expect(observed.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'rerun', status: 'succeeded' },
      outcome: 'succeeded',
      output: { outcome: 'resolved', cycles: 3 },
    });
    expectBoundedObservation(
      observed.observation,
      { startedAt: 20, finishedAt: 35, status: 'succeeded' },
      evidenceRefs,
    );
    expect(verify.mock.calls.map((args) => args[0].cycle)).toEqual([1, 2, 3]);
    expect(cycleStore.records.map((record) => record.cycle)).toEqual([1, 2, 3]);
    expect(cycleStore.records.map((record) => record.outcome)).toEqual([
      'unresolved',
      'unresolved',
      'resolved',
    ]);
    expect(cycleStore.records.map((record) => record.evidenceRefs)).toEqual(
      evidenceRefs.map((ref) => [ref]),
    );
  });

  it('returns incomplete at cap exhaustion while recording one succeeded node observation and all cycle records', async () => {
    const cycleStore = createMemoryCycleStore();
    const evidenceRefs = ['evidence/cap-1', 'evidence/cap-2', 'evidence/cap-3'];
    const verify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: 'unresolved' as const,
      evidenceRefs: [evidenceRefs[cycle - 1]!],
    }));

    const observed = await dispatchWorkflowNodeWithObservation(
      dispatchInput([{ nodeId: 'start', status: 'succeeded' }], cycleStore.store, verify),
      run,
      tickClock(40, 58),
    );

    expect(observed.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'rerun', status: 'succeeded' },
      outcome: 'succeeded',
      output: { outcome: 'incomplete', cycles: 3 },
    });
    expectBoundedObservation(
      observed.observation,
      { startedAt: 40, finishedAt: 58, status: 'succeeded' },
      evidenceRefs,
    );
    expect(verify).toHaveBeenCalledTimes(3);
    expect(cycleStore.records.map((record) => record.cycle)).toEqual([1, 2, 3]);
    expect(cycleStore.records.every((record) => record.outcome === 'unresolved')).toBe(true);
    expect(cycleStore.records.map((record) => record.evidenceRefs)).toEqual(
      evidenceRefs.map((ref) => [ref]),
    );
  });

  it('records one failed observation with no leaked error or cycle record when append fails before commit', async () => {
    const privateMessage = 'private append failure before commit';
    const evidenceRef = 'evidence/uncommitted-1';
    const cycleStore = createMemoryCycleStore([], {
      point: 'before-commit',
      message: privateMessage,
    });
    const verify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: [evidenceRef],
    }));

    const observed = await dispatchWorkflowNodeWithObservation(
      dispatchInput([{ nodeId: 'start', status: 'succeeded' }], cycleStore.store, verify),
      run,
      tickClock(60, 64),
    );

    expect(observed.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'rerun', status: 'failed' },
      outcome: 'handler_failed',
    });
    expectBoundedObservation(
      observed.observation,
      { startedAt: 60, finishedAt: 64, status: 'failed' },
      [evidenceRef],
    );
    expect(JSON.stringify(observed)).not.toContain(privateMessage);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(cycleStore.records).toEqual([]);
  });

  it('restarts from a committed cycle prefix with the same pinned ledger without repeating recorded verification', async () => {
    const privateMessage = 'private lost acknowledgement';
    const evidenceRefs = ['evidence/prefix-1', 'evidence/restart-2', 'evidence/restart-3'];
    const firstStore = createMemoryCycleStore([], {
      point: 'after-commit',
      message: privateMessage,
    });
    const firstVerify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: 'unresolved' as const,
      evidenceRefs: [evidenceRefs[cycle - 1]!],
    }));
    const pinnedRecords: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
    ];

    const failedAttempt = await dispatchWorkflowNodeWithObservation(
      dispatchInput(pinnedRecords, firstStore.store, firstVerify),
      run,
      tickClock(70, 76),
    );

    expect(failedAttempt.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'rerun', status: 'failed' },
      outcome: 'handler_failed',
    });
    expectBoundedObservation(
      failedAttempt.observation,
      { startedAt: 70, finishedAt: 76, status: 'failed' },
      [evidenceRefs[0]!],
    );
    expect(JSON.stringify(failedAttempt)).not.toContain(privateMessage);
    expect(firstStore.records).toHaveLength(1);
    expect(firstStore.records[0]?.cycle).toBe(1);

    const restartedStore = createMemoryCycleStore(firstStore.snapshot());
    const restartVerify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: cycle === 3 ? ('resolved' as const) : ('unresolved' as const),
      evidenceRefs: [evidenceRefs[cycle - 1]!],
    }));

    const restartedAttempt = await dispatchWorkflowNodeWithObservation(
      dispatchInput(pinnedRecords, restartedStore.store, restartVerify),
      run,
      tickClock(80, 92),
    );

    expect(restartedAttempt.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'rerun', status: 'succeeded' },
      outcome: 'succeeded',
      output: { outcome: 'resolved', cycles: 3 },
    });
    expectBoundedObservation(
      restartedAttempt.observation,
      { startedAt: 80, finishedAt: 92, status: 'succeeded' },
      evidenceRefs,
    );
    expect(firstVerify.mock.calls.map((args) => args[0].cycle)).toEqual([1]);
    expect(restartVerify.mock.calls.map((args) => args[0].cycle)).toEqual([2, 3]);
    expect(restartedStore.records.map((record) => record.cycle)).toEqual([1, 2, 3]);
    expect(restartedStore.records.map((record) => record.outcome)).toEqual([
      'unresolved',
      'unresolved',
      'resolved',
    ]);
    expect(restartedStore.records.map((record) => record.evidenceRefs)).toEqual(
      evidenceRefs.map((ref) => [ref]),
    );
  });

  it('produces no extra observation and repeats no verification for a completed node', async () => {
    const existingRecord: CycleRecord = {
      runId: run.runId,
      nodeId: reReviewNode.id,
      nodeConfig: reReviewNode.config,
      dependsOn: reReviewNode.dependsOn,
      cycle: 1,
      scope: 'changed_files',
      outcome: 'resolved',
      evidenceRefs: ['evidence/already-done'],
    };
    const cycleStore = createMemoryCycleStore([existingRecord]);
    const verify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['evidence/should-not-run'],
    }));

    const replayed = await dispatchWorkflowNodeWithObservation(
      dispatchInput(
        [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'rerun', status: 'succeeded' },
        ],
        cycleStore.store,
        verify,
      ),
      run,
      tickClock(100),
    );

    expect(replayed).toEqual({
      result: { kind: 'already_completed', nodeId: 'rerun' },
    });
    expect(replayed.observation).toBeUndefined();
    expect(verify).not.toHaveBeenCalled();
    expect(cycleStore.appendSpy).not.toHaveBeenCalled();
    expect(cycleStore.records).toEqual([existingRecord]);
  });
});
