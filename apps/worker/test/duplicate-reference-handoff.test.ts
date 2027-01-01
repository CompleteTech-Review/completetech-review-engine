import { describe, expect, it, vi } from 'vitest';
import {
  OutboxDispatcher,
  type OutboxLease,
  type OutboxStore,
  type Reference,
  workflowHandoffDigest,
  workflowHandoffInput,
  type WorkflowHandoff,
} from '@ctr/queue';
import type { WorkflowHandoffStore } from '@ctr/db';
import {
  createQueueOrchestrator,
  type QueueAdmissionPort,
  type QueueConsumerPort,
  type QueueTemporalPort,
} from '../src/queue-orchestrator.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const repositoryId = '00000000-0000-4000-8000-000000000002';
const runId = '00000000-0000-4000-8000-000000000003';
const snapshotId = '00000000-0000-4000-8000-000000000004';
const referenceId = '00000000-0000-4000-8000-000000000005';
const unrelatedId = '00000000-0000-4000-8000-000000000006';
const temporalRunId = '00000000-0000-4000-8000-000000000007';
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
const headSha = 'a'.repeat(40);
const contentHash = 'b'.repeat(64);
const inputDigest = workflowHandoffDigest(
  workflowHandoffInput({
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository: 'owner/repository',
    pullNumber: 7,
    ...topology,
  }),
);
const workflowId = `ctr-queued-review-v1-${runId}`;

type Message = { reference: Reference; visibleAt: number; deleted: boolean; id: string };

class StatefulOutbox implements OutboxStore {
  now = 0;
  owner: string | undefined;
  epoch = 0n;
  leaseUntil = 0;
  attempt = 0;
  confirmed = false;
  loseConfirmation = true;

  async claim({
    owner,
    leaseMs,
  }: Parameters<OutboxStore['claim']>[0]): Promise<OutboxLease[] & { unavailable?: boolean }> {
    if (this.confirmed || (this.owner && this.now < this.leaseUntil)) return [];
    this.owner = owner;
    this.epoch += 1n;
    this.leaseUntil = this.now + leaseMs;
    this.attempt += 1;
    return [
      {
        reference: { version: 1 as const, id: referenceId },
        tenantId,
        owner,
        epoch: this.epoch.toString(),
        attempt: this.attempt,
      },
    ];
  }

  async confirm(lease: OutboxLease) {
    if (this.loseConfirmation) {
      this.loseConfirmation = false;
      throw new Error('outbox confirmation reply lost');
    }
    if (
      this.confirmed ||
      lease.owner !== this.owner ||
      lease.epoch !== this.epoch.toString() ||
      this.now >= this.leaseUntil
    )
      return false;
    this.confirmed = true;
    this.owner = undefined;
    return true;
  }

  async defer(_lease: OutboxLease, _retry: Parameters<OutboxStore['defer']>[1]): Promise<boolean> {
    return false;
  }
}

function scenario(firstCopy: 'copy-1' | 'copy-2') {
  let now = 0;
  const messages: Message[] = [];
  const acknowledgements: string[] = [];
  const activeReceipts = new Map<string, Message>();
  let receiptNumber = 0;
  let pendingIngress = true;
  let pendingCopyReceived = false;
  let unrelatedHandled = false;
  const queue: QueueConsumerPort = {
    async receive() {
      const available = messages.filter((message) => !message.deleted && message.visibleAt <= now);
      const unrelated = available.find((message) => message.reference.id === unrelatedId);
      const duplicate = available.filter((message) => message.reference.id === referenceId);
      const chosen = !pendingCopyReceived
        ? duplicate.find((message) => message.id === firstCopy)
        : unrelatedHandled
          ? duplicate.find((message) => message.id === firstCopy)
          : unrelated;
      const fallback = chosen ?? (unrelatedHandled ? duplicate[0] : unrelated);
      if (!fallback) return { deliveries: [], rejected: [] };
      if (fallback.reference.id === referenceId && pendingIngress) pendingCopyReceived = true;
      const receipt = `receipt-${++receiptNumber}`;
      fallback.visibleAt = now + 120_000;
      activeReceipts.set(receipt, fallback);
      return { deliveries: [{ reference: fallback.reference, receipt }], rejected: [] };
    },
    async delete(receipt) {
      const message = activeReceipts.get(receipt);
      if (!message) throw new Error('no current receipt owner');
      message.deleted = true;
      activeReceipts.delete(receipt);
      acknowledgements.push(receipt);
      if (message.reference.id === unrelatedId) unrelatedHandled = true;
    },
    async changeVisibility(receipt, seconds) {
      const message = activeReceipts.get(receipt);
      if (!message) throw new Error('no current receipt owner');
      message.visibleAt = now + seconds * 1000;
      activeReceipts.delete(receipt);
    },
  };

  const outbox = new StatefulOutbox();
  const dispatcherOptions = { leaseMs: 1_000, deadlineMs: 100 };
  const send = async (reference: Reference) => {
    messages.push({
      reference: { ...reference },
      visibleAt: now,
      deleted: false,
      id: `copy-${messages.length + 1}`,
    });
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
  const unrelatedDelivery = { ...delivery, referenceId: unrelatedId };
  let handoff: WorkflowHandoff | undefined;
  let durableStartConfirmations = 0;
  const store = {
    resolve: vi.fn<WorkflowHandoffStore['resolve']>(async (id) => {
      if (id === unrelatedId) return { kind: 'draft', delivery: unrelatedDelivery };
      if (pendingIngress) {
        pendingIngress = false;
        return { kind: 'unavailable', reason: 'not_queued' };
      }
      return { kind: 'ready', delivery };
    }),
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
      if (value.state === 'prepared') handoff = { ...value, state: 'starting' };
      return value.state === 'prepared' ? handoff! : { ...handoff!, confirmOnly: true };
    }),
    confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(async (value, actualRunId) => {
      if (handoff?.state !== 'started') durableStartConfirmations += 1;
      handoff = { ...value, state: 'started', temporalRunId: actualRunId };
      return handoff;
    }),
    cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(),
  } satisfies WorkflowHandoffStore;
  const admission = {
    admit: vi.fn<QueueAdmissionPort['admit']>(async () => captured),
  } satisfies QueueAdmissionPort;
  let started = false;
  const temporal = {
    findStarted: vi.fn<QueueTemporalPort['findStarted']>(async () =>
      started ? { temporalRunId } : undefined,
    ),
    requestCancellation: vi.fn<QueueTemporalPort['requestCancellation']>(async () => 'requested'),
    ensureStarted: vi.fn<QueueTemporalPort['ensureStarted']>(async () => {
      started = true;
      return { temporalRunId };
    }),
  } satisfies QueueTemporalPort;
  const options = { tenantId, topology, queue, store, admission, temporal };

  return {
    options,
    messages,
    acknowledgements,
    store,
    admission,
    temporal,
    get durableStartConfirmations() {
      return durableStartConfirmations;
    },
    get handoff() {
      return handoff;
    },
    async dispatchTwice() {
      const first = new OutboxDispatcher(outbox, { send }, dispatcherOptions);
      expect((await first.dispatchOnce()).recoverable).toBe(1);
      expect(outbox.confirmed).toBe(false);
      now = outbox.leaseUntil;
      outbox.now = now;
      const replacement = new OutboxDispatcher(outbox, { send }, dispatcherOptions);
      expect((await replacement.dispatchOnce()).queued).toBe(1);
      expect(outbox.confirmed).toBe(true);
      messages.push({
        reference: { version: 1, id: unrelatedId },
        visibleAt: now,
        deleted: false,
        id: 'unrelated',
      });
    },
    advance(ms: number) {
      now += ms;
      outbox.now = now;
    },
  };
}

describe('duplicate outbox references share one durable workflow handoff', () => {
  it.each(['copy-1', 'copy-2'] as const)(
    'confirms and separately acknowledges duplicate queue receipts when %s is first',
    async (firstCopy) => {
      const h = scenario(firstCopy);
      await h.dispatchTwice();
      expect(h.messages.map((message) => message.reference.id)).toEqual([
        referenceId,
        referenceId,
        unrelatedId,
      ]);

      // The first duplicate arrives while ingress confirmation is pending.
      expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
        kind: 'deferred',
        reason: 'ingress_confirmation_pending',
      });
      expect(h.acknowledgements).toEqual([]);
      expect(h.admission.admit).not.toHaveBeenCalled();

      // A different reference remains eligible while that receipt is deferred.
      expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
        kind: 'draft_skipped',
      });
      expect(h.acknowledgements).toEqual(['receipt-2']);

      // The other retained copy can start the review before the deferred one returns.
      expect(await createQueueOrchestrator(h.options).pollOnce()).toMatchObject({
        kind: 'handed_off',
        runId,
        workflowId,
        temporalRunId,
        replayed: false,
      });
      expect(h.handoff).toMatchObject({ state: 'started', workflowId, inputDigest, temporalRunId });
      expect(h.durableStartConfirmations).toBe(1);
      expect(h.temporal.ensureStarted).toHaveBeenCalledTimes(1);
      expect(h.acknowledgements).toHaveLength(2);

      h.advance(5_000);
      expect(await createQueueOrchestrator(h.options).pollOnce()).toMatchObject({
        kind: 'handed_off',
        runId,
        workflowId,
        temporalRunId,
        replayed: true,
      });
      expect(h.store.confirmStarted).toHaveBeenCalledTimes(2);
      expect(h.durableStartConfirmations).toBe(1);
      expect(h.temporal.ensureStarted).toHaveBeenCalledTimes(1);
      expect(h.admission.admit).toHaveBeenCalledTimes(1);
      expect(h.acknowledgements).toEqual(['receipt-2', 'receipt-3', 'receipt-4']);
      expect(new Set(h.acknowledgements).size).toBe(3);
    },
  );
});
