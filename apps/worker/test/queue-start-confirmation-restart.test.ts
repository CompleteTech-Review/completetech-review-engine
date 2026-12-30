import { describe, expect, it, vi } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import type { WorkflowHandoffStore } from '@ctr/db';
import { createQueueOrchestrator, type QueueConsumerPort } from '../src/queue-orchestrator.js';
import {
  createTemporalHandoffClient,
  type TemporalExecutionProof,
  type TemporalHandoffPort,
  type TemporalStartRequest,
} from '../src/temporal-handoff.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const repositoryId = '00000000-0000-4000-8000-000000000002';
const runId = '00000000-0000-4000-8000-000000000003';
const snapshotId = '00000000-0000-4000-8000-000000000004';
const referenceId = '00000000-0000-4000-8000-000000000005';
const temporalRunId = '00000000-0000-4000-8000-000000000006';
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
const headSha = 'a'.repeat(40);
const contentHash = 'b'.repeat(64);
const input = workflowHandoffInput({
  tenantId,
  runId,
  snapshotId,
  headSha,
  contentHash,
  repository: 'owner/repository',
  pullNumber: 7,
  ...topology,
});
const inputDigest = workflowHandoffDigest(input);
const workflowId = `ctr-queued-review-v1-${runId}`;
const proof: TemporalExecutionProof = {
  workflowId,
  runId: temporalRunId,
  type: 'queuedReviewWorkflowV1',
  taskQueue: topology.orchestratorQueue,
  inputDigest,
  memo: { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: inputDigest },
};

function fixture() {
  let now = Date.parse('2026-11-13T12:00:00.000Z');
  let visibleAt = 0;
  let receiptNumber = 0;
  let deleted = false;
  const calls: string[] = [];
  const queue: QueueConsumerPort = {
    async receive() {
      calls.push('receive');
      if (deleted || visibleAt > now) return { deliveries: [], rejected: [] };
      const receipt = `receipt-${++receiptNumber}`;
      visibleAt = now + 120_000;
      return {
        deliveries: [{ reference: { version: 1, id: referenceId }, receipt }],
        rejected: [],
      };
    },
    async delete(receipt) {
      calls.push(`delete:${receipt}`);
      if (receipt !== `receipt-${receiptNumber}` || visibleAt <= now)
        throw new Error('Receipt is stale');
      deleted = true;
    },
    async changeVisibility(receipt, seconds) {
      calls.push(`visibility:${receipt}:${seconds}`);
      if (receipt !== `receipt-${receiptNumber}`) throw new Error('Receipt is stale');
      visibleAt = now + seconds * 1000;
    },
  };

  const delivery = {
    referenceId,
    tenantId,
    app: 'review' as const,
    repositoryId,
    pullNumber: 7,
    headSha,
  };
  const captured = {
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository: 'owner/repository',
    pullNumber: 7,
    replayed: false,
  };
  let handoff: WorkflowHandoff | undefined;
  const store = {
    resolve: vi.fn<WorkflowHandoffStore['resolve']>(async () => ({ kind: 'ready', delivery })),
    find: vi.fn<WorkflowHandoffStore['find']>(async () => handoff),
    draftCancellationTargets: vi.fn<WorkflowHandoffStore['draftCancellationTargets']>(),
    findForCancellation: vi.fn<WorkflowHandoffStore['findForCancellation']>(),
    prepare: vi.fn<WorkflowHandoffStore['prepare']>(async () => {
      handoff = {
        ...captured,
        referenceId,
        ...topology,
        workflowId,
        inputDigest,
        state: 'prepared',
      };
      return handoff;
    }),
    markAttempted: vi.fn<WorkflowHandoffStore['markAttempted']>(async (value) => {
      if (value.state === 'prepared') {
        handoff = { ...value, state: 'starting', attemptedAt: new Date(now).toISOString() };
        return handoff;
      }
      return { ...handoff!, confirmOnly: true };
    }),
    confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(async (value, actualRunId) => {
      handoff = { ...value, state: 'started', temporalRunId: actualRunId };
      return handoff;
    }),
    cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(),
  } satisfies WorkflowHandoffStore;
  const admission = {
    admit: vi.fn(async () => captured),
  };

  let history: TemporalExecutionProof | undefined;
  let hideConfirmation = false;
  let abortOnDescribe: AbortController | undefined;
  let acceptedExecutions = 0;
  const port: TemporalHandoffPort = {
    namespace: topology.namespace,
    retentionSeconds: vi.fn(async () => 86_400),
    describe: vi.fn(async () => {
      calls.push('describe');
      if (abortOnDescribe) {
        abortOnDescribe.abort();
        abortOnDescribe = undefined;
      }
      if (hideConfirmation && history) throw new Error('confirmation unavailable');
      return history;
    }),
    start: vi.fn(async (request: TemporalStartRequest) => {
      calls.push('start');
      expect(request.input).toEqual(input);
      acceptedExecutions += 1;
      history = proof;
      throw new Error('accepted start reply lost');
    }),
    close: vi.fn(async () => {}),
  };
  const options = {
    tenantId,
    topology,
    queue,
    store,
    admission,
    temporal: {
      findStarted: (value: WorkflowHandoff, signal?: AbortSignal) =>
        createTemporalHandoffClient(port, { now: () => now }).findStarted(value, signal),
      ensureStarted: (value: WorkflowHandoff, signal?: AbortSignal) =>
        createTemporalHandoffClient(port, { now: () => now }).ensureStarted(value, signal),
      requestCancellation: vi.fn(),
    },
  };

  return {
    options,
    queue,
    store,
    admission,
    port,
    calls,
    get handoff() {
      return handoff;
    },
    get acceptedExecutions() {
      return acceptedExecutions;
    },
    get deleted() {
      return deleted;
    },
    hideConfirmation(value: boolean) {
      hideConfirmation = value;
    },
    abortDuringNextDescribe(controller: AbortController) {
      abortOnDescribe = controller;
    },
    advanceVisibility() {
      now += 120_000;
    },
  };
}

describe('start confirmation restart window through pollOnce and the Temporal adapter', () => {
  it('recovers one accepted execution after confirmation outage and deletes only with the new receipt', async () => {
    const h = fixture();
    h.hideConfirmation(true);
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.handoff).toMatchObject({ state: 'starting', runId, workflowId, inputDigest });
    expect(h.acceptedExecutions).toBe(1);
    expect(h.store.confirmStarted).not.toHaveBeenCalled();
    expect(h.deleted).toBe(false);

    h.hideConfirmation(false);
    h.advanceVisibility();
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: true,
    });
    expect(h.store.confirmStarted).toHaveBeenCalledTimes(1);
    expect(h.store.confirmStarted).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'starting', runId, workflowId, inputDigest }),
      temporalRunId,
      expect.any(AbortSignal),
    );
    expect(h.handoff).toMatchObject({ state: 'started', temporalRunId });
    expect(h.admission.admit).toHaveBeenCalledTimes(1);
    expect(h.port.start).toHaveBeenCalledTimes(1);
    expect(h.acceptedExecutions).toBe(1);
    expect(h.calls).toContain('delete:receipt-2');
    expect(h.calls).not.toContain('delete:receipt-1');
    expect(h.deleted).toBe(true);
  });

  it('does not confirm or delete when recovery is cancelled during the history read', async () => {
    const h = fixture();
    h.hideConfirmation(true);
    await createQueueOrchestrator(h.options).pollOnce();
    h.hideConfirmation(false);
    h.advanceVisibility();
    const controller = new AbortController();
    h.abortDuringNextDescribe(controller);
    expect(await createQueueOrchestrator(h.options).pollOnce(controller.signal)).toEqual({
      kind: 'unavailable',
      reason: 'cancelled',
    });
    expect(h.store.confirmStarted).not.toHaveBeenCalled();
    expect(h.deleted).toBe(false);
    expect(h.acceptedExecutions).toBe(1);
  });

  it('leaves a contradictory execution history unconfirmed and unacknowledged', async () => {
    const h = fixture();
    h.hideConfirmation(true);
    await createQueueOrchestrator(h.options).pollOnce();
    h.hideConfirmation(false);
    h.advanceVisibility();
    // The protocol history survives the client outage, but its actual input does not match.
    const describe = vi.mocked(h.port.describe);
    describe.mockImplementation(async () => ({ ...proof, inputDigest: 'c'.repeat(64) }));
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.store.confirmStarted).not.toHaveBeenCalled();
    expect(h.port.start).toHaveBeenCalledTimes(1);
    expect(h.deleted).toBe(false);
  });
});
