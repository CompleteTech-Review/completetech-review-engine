import { describe, expect, it, vi } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import type { WorkflowHandoffStore } from '@ctr/db';
import { createQueueOrchestrator, type QueueConsumerPort } from '../src/queue-orchestrator.js';
import {
  createTemporalHandoffClient,
  type TemporalExecutionProof,
  type TemporalHandoffPort,
} from '../src/temporal-handoff.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const repositoryId = '00000000-0000-4000-8000-000000000002';
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
const deliveryId = '00000000-0000-4000-8000-000000000010';
const startedRunId = '00000000-0000-4000-8000-000000000011';
const pendingRunId = '00000000-0000-4000-8000-000000000012';
const startedTemporalRunId = '00000000-0000-4000-8000-000000000021';
const pendingTemporalRunId = '00000000-0000-4000-8000-000000000022';

function cancelled(proof: TemporalExecutionProof, runId = proof.runId): TemporalExecutionProof {
  return {
    workflowId: proof.workflowId,
    runId,
    type: proof.type,
    taskQueue: proof.taskQueue,
    inputDigest: proof.inputDigest,
    ...(proof.memo ? { memo: proof.memo } : {}),
    terminalStatus: 'CANCELLED',
  };
}

function handoff(
  runId: string,
  referenceId: string,
  headSha: string,
  state: 'starting' | 'started',
) {
  const input = workflowHandoffInput({
    tenantId,
    runId,
    snapshotId: runId,
    headSha,
    contentHash: 'b'.repeat(64),
    repository: 'owner/repository',
    pullNumber: 7,
    ...topology,
  });
  return {
    value: {
      referenceId,
      tenantId,
      runId,
      snapshotId: runId,
      headSha,
      contentHash: 'b'.repeat(64),
      repository: 'owner/repository',
      pullNumber: 7,
      namespace: topology.namespace,
      orchestratorQueue: topology.orchestratorQueue,
      agentQueue: topology.agentQueue,
      workflowId: `ctr-queued-review-v1-${runId}`,
      inputDigest: workflowHandoffDigest(input),
      state,
      ...(state === 'started' ? { temporalRunId: startedTemporalRunId } : {}),
      attemptedAt: '2026-11-13T12:00:00.000Z',
    } satisfies WorkflowHandoff,
    proof: {
      workflowId: `ctr-queued-review-v1-${runId}`,
      runId: state === 'started' ? startedTemporalRunId : pendingTemporalRunId,
      type: 'queuedReviewWorkflowV1',
      taskQueue: topology.orchestratorQueue,
      inputDigest: workflowHandoffDigest(input),
      memo: {
        ctr_contract_version: 'queued-mock-v1',
        ctr_input_sha256: workflowHandoffDigest(input),
      },
      running: true,
    } satisfies TemporalExecutionProof,
  };
}

function fixture() {
  const started = handoff(
    startedRunId,
    '00000000-0000-4000-8000-000000000031',
    'c'.repeat(40),
    'started',
  );
  const pending = handoff(
    pendingRunId,
    '00000000-0000-4000-8000-000000000032',
    'd'.repeat(40),
    'starting',
  );
  const targets = [started.value, pending.value];
  const calls: string[] = [];
  let receiptNumber = 0;
  let deletedReceipt: string | undefined;
  const queue: QueueConsumerPort = {
    async receive() {
      calls.push('receive');
      if (deletedReceipt) return { deliveries: [], rejected: [] };
      const receipt = `receipt-${++receiptNumber}`;
      return { deliveries: [{ reference: { version: 1, id: deliveryId }, receipt }], rejected: [] };
    },
    async delete(receipt) {
      calls.push(`delete:${receipt}`);
      if (receipt !== `receipt-${receiptNumber}`) throw new Error('stale receipt');
      deletedReceipt = receipt;
    },
    async changeVisibility(receipt, seconds) {
      calls.push(`visibility:${receipt}:${seconds}`);
    },
  };
  const delivery = {
    referenceId: deliveryId,
    tenantId,
    app: 'review' as const,
    repositoryId,
    pullNumber: 7,
    headSha: 'e'.repeat(40),
  };
  let histories = new Map<string, TemporalExecutionProof>([
    [started.value.workflowId, { ...started.proof, running: true }],
    [pending.value.workflowId, pending.proof],
  ]);
  const terminalOutcomes = new Set<string>();
  let unavailableWorkflowId: string | undefined;
  const store = {
    resolve: vi.fn<WorkflowHandoffStore['resolve']>(async () => ({
      kind: 'converted_to_draft',
      delivery,
    })),
    find: vi.fn<WorkflowHandoffStore['find']>(async () => undefined),
    draftCancellationTargets: vi.fn<WorkflowHandoffStore['draftCancellationTargets']>(async () => ({
      kind: 'current',
      targets,
    })),
    findForCancellation: vi.fn<WorkflowHandoffStore['findForCancellation']>(),
    prepare: vi.fn<WorkflowHandoffStore['prepare']>(),
    markAttempted: vi.fn<WorkflowHandoffStore['markAttempted']>(),
    confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(async (value, actualRunId) => ({
      ...value,
      state: 'started',
      temporalRunId: actualRunId,
      draftCancellation: terminalOutcomes.has(`${value.workflowId}:${actualRunId}`)
        ? 'terminal'
        : 'pending',
    })),
    cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(),
  } satisfies WorkflowHandoffStore;
  const admission = { admit: vi.fn() };
  const port = {
    namespace: topology.namespace,
    retentionSeconds: vi.fn(async () => 86_400),
    describe: vi.fn(async (workflowId: string) => {
      calls.push(`history:${workflowId}`);
      if (workflowId === unavailableWorkflowId) throw new Error('history unavailable');
      return histories.get(workflowId);
    }),
    start: vi.fn(),
    cancel: vi.fn(async (workflowId: string) => {
      calls.push(`cancel:${workflowId}`);
      const target = targets.find((candidate) => candidate.workflowId === workflowId);
      if (!target) throw new Error('unknown workflow');
      const runId = target.state === 'started' ? target.temporalRunId! : pendingTemporalRunId;
      histories.set(
        workflowId,
        cancelled(target === started.value ? started.proof : pending.proof, runId),
      );
      terminalOutcomes.add(`${workflowId}:${runId}`);
    }),
    close: vi.fn(async () => {}),
  } satisfies TemporalHandoffPort;
  const client = () => createTemporalHandoffClient(port);
  const options = {
    tenantId,
    topology,
    queue,
    store,
    admission,
    temporal: {
      findStarted: (value: WorkflowHandoff, signal?: AbortSignal) =>
        client().findStarted(value, signal),
      requestCancellation: (value: WorkflowHandoff, signal?: AbortSignal) =>
        client().requestCancellation(value, signal),
      ensureStarted: (value: WorkflowHandoff, signal?: AbortSignal) =>
        client().ensureStarted(value, signal),
    },
  };
  return {
    options,
    calls,
    store,
    port,
    admission,
    started,
    pending,
    setUnavailable(workflowId?: string) {
      unavailableWorkflowId = workflowId;
    },
    setHistories(value: Map<string, TemporalExecutionProof>) {
      histories = value;
    },
    get deletedReceipt() {
      return deletedReceipt;
    },
  };
}

describe('draft conversion cancellation across a worker restart', () => {
  it('resumes the second target from exact history, tolerates terminal cancellation, then deletes the fresh receipt', async () => {
    const h = fixture();
    h.setUnavailable(h.pending.value.workflowId);
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.calls).toEqual([
      'receive',
      `history:${h.started.value.workflowId}`,
      `cancel:${h.started.value.workflowId}`,
      `history:${h.pending.value.workflowId}`,
    ]);
    expect(h.deletedReceipt).toBeUndefined();
    expect(h.port.cancel).toHaveBeenCalledOnce();
    expect(h.deletedReceipt).toBeUndefined();

    // The worker and Temporal client are recreated; retained history now proves the first cancellation is terminal.
    vi.mocked(h.port.describe).mockImplementation(async (workflowId: string) => {
      h.calls.push(`history:${workflowId}`);
      if (workflowId === h.pending.value.workflowId) return h.pending.proof;
      return cancelled(h.started.proof);
    });
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'draft_conversion_handled',
    });
    expect(h.store.confirmStarted).toHaveBeenCalledWith(
      h.pending.value,
      pendingTemporalRunId,
      expect.any(AbortSignal),
    );
    expect(await h.store.confirmStarted.mock.results[0]!.value).toEqual(
      expect.objectContaining({ draftCancellation: 'pending' }),
    );
    expect(h.port.cancel).toHaveBeenCalledTimes(2);
    expect(h.port.cancel).toHaveBeenLastCalledWith(
      h.pending.value.workflowId,
      pendingTemporalRunId,
      expect.anything(),
    );
    expect(h.port.start).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.deletedReceipt).toBe('receipt-2');
    expect(h.calls).toEqual([
      'receive',
      `history:${h.started.value.workflowId}`,
      `cancel:${h.started.value.workflowId}`,
      `history:${h.pending.value.workflowId}`,
      'receive',
      `history:${h.started.value.workflowId}`,
      `history:${h.pending.value.workflowId}`,
      `history:${h.pending.value.workflowId}`,
      `cancel:${h.pending.value.workflowId}`,
      'delete:receipt-2',
    ]);
  });

  it('acknowledges a superseded conversion without reading history or cancelling', async () => {
    const h = fixture();
    h.store.draftCancellationTargets.mockResolvedValueOnce({ kind: 'superseded', targets: [] });
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'draft_conversion_handled',
    });
    expect(h.port.describe).not.toHaveBeenCalled();
    expect(h.port.cancel).not.toHaveBeenCalled();
    expect(h.deletedReceipt).toBe('receipt-1');
    expect(h.admission.admit).not.toHaveBeenCalled();
  });
});
