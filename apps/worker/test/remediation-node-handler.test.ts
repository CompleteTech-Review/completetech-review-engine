import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { createRemediationNodeHandler } from '../src/remediation-node-handler.js';
import {
  executeRemediationCycles,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'remediation-handler',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'review',
      type: 're_review',
      dependsOn: ['start'],
      config: { maxIterations: 3, scope: 'changed_files', timeoutMs: 1000, maxCostMicrousd: 100 },
    },
    { id: 'finish', type: 'finish', dependsOn: ['review'], config: {} },
  ],
});
const node = document.nodes.find((candidate) => candidate.id === 'review');
if (!node || node.type !== 're_review') throw new Error('missing review fixture');
const digest = 'b'.repeat(64);
const ledger = (records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records,
});

function lockedStore(initial: CycleRecord[] = []) {
  const records = structuredClone(initial);
  let tail = Promise.resolve();
  const store: CycleStore = {
    async withLock(_key, operation) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => (release = resolve));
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
    async append(record) {
      records.push(structuredClone(record));
    },
  };
  return { store, records };
}

const dispatch = (
  records: WorkflowCompletionLedger['records'],
  handlers: NonNullable<Parameters<typeof dispatchWorkflowNode>[0]['handlers']>,
) =>
  dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: ledger(records),
    nodeId: 'review',
    event: { type: 'pull_request', admitted: true },
    outputs: { start: { admitted: true } },
    copyOutput: (value) => structuredClone(value),
    handlers,
  });

describe('re_review dispatch handler', () => {
  it('resumes partial cycle history after restart and ledger replay does not repeat it', async () => {
    const { store, records } = lockedStore();
    await executeRemediationCycles(
      { runId: 'authorized-run', node, verificationCap: 1 },
      { store, verify: async () => ({ outcome: 'unresolved', evidenceRefs: ['evidence/one'] }) },
    );
    expect(records.map((record) => record.cycle)).toEqual([1]);

    const verify = vi.fn(async (_input: { runId: string; cycle: number }) => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['proof/two'],
    }));
    const handler = createRemediationNodeHandler({
      runId: 'authorized-run',
      verificationCap: 2,
      operations: { store, verify },
    });
    const result = await dispatch([{ nodeId: 'start', status: 'succeeded' }], {
      re_review: handler,
    });
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: 'resolved', cycles: 2 },
    });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0]?.[0]).toMatchObject({ runId: 'authorized-run', cycle: 2 });
    expect(records.map((record) => record.cycle)).toEqual([1, 2]);

    if (result.kind !== 'executed') throw new Error('review did not execute');
    const replay = await dispatch([{ nodeId: 'start', status: 'succeeded' }, result.record], {
      re_review: handler,
    });
    expect(replay).toEqual({ kind: 'already_completed', nodeId: 'review' });
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('keeps successful handler execution distinct from incomplete review output', async () => {
    const { store } = lockedStore();
    const result = await dispatch([{ nodeId: 'start', status: 'succeeded' }], {
      re_review: createRemediationNodeHandler({
        runId: 'authorized-run',
        verificationCap: 1,
        operations: {
          store,
          verify: async () => ({ outcome: 'unresolved', evidenceRefs: [] }),
        },
      }),
    });
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: 'incomplete', cycles: 1 },
    });
  });

  it('does not verify blocked descendants, and stops on cancellation or mismatched history', async () => {
    const { store } = lockedStore();
    const verify = vi.fn(async () => ({ outcome: 'unresolved' as const, evidenceRefs: [] }));
    const handler = createRemediationNodeHandler({
      runId: 'authorized-run',
      operations: { store, verify },
    });
    await expect(
      dispatch([{ nodeId: 'start', status: 'failed' }], { re_review: handler }),
    ).rejects.toThrow();
    expect(verify).not.toHaveBeenCalled();

    const controller = new AbortController();
    controller.abort();
    await expect(
      dispatch([{ nodeId: 'start', status: 'succeeded' }], {
        re_review: createRemediationNodeHandler({
          runId: 'authorized-run',
          signal: controller.signal,
          operations: { store, verify },
        }),
      }),
    ).resolves.toMatchObject({ kind: 'executed', outcome: 'handler_failed' });
    expect(verify).not.toHaveBeenCalled();

    const mismatch = lockedStore([
      {
        runId: 'authorized-run',
        nodeId: 'review',
        nodeConfig: { ...node.config, maxIterations: 2 },
        dependsOn: [...node.dependsOn],
        cycle: 1,
        scope: node.config.scope,
        outcome: 'unresolved',
        evidenceRefs: [],
      },
    ]);
    await expect(
      dispatch([{ nodeId: 'start', status: 'succeeded' }], {
        re_review: createRemediationNodeHandler({
          runId: 'authorized-run',
          operations: { store: mismatch.store, verify },
        }),
      }),
    ).resolves.toMatchObject({ kind: 'executed', outcome: 'handler_failed' });
    expect(verify).not.toHaveBeenCalled();
  });
});
