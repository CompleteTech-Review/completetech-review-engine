import { describe, expect, it, vi } from 'vitest';
import {
  OutboxDispatcher,
  QueueError,
  decodeReference,
  encodeReference,
  workflowHandoffDigest,
  workflowHandoffInput,
  type OutboxDispatchResult,
  type OutboxLease,
  type OutboxStore,
  type Reference,
  type WorkflowHandoff,
} from '@ctr/queue';
import type { WorkflowHandoffStore } from '@ctr/db';
import {
  createQueueOrchestrator,
  type QueueConsumerPort,
  type QueueOrchestrationResult,
} from '../src/queue-orchestrator.js';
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

const reference: Reference = { version: 1, id: referenceId };
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
const headSha = 'a'.repeat(40);
const contentHash = 'b'.repeat(64);
const expectedInput = workflowHandoffInput({
  tenantId,
  runId,
  snapshotId,
  headSha,
  contentHash,
  repository: 'owner/repository',
  pullNumber: 42,
  ...topology,
});
const inputDigest = workflowHandoffDigest(expectedInput);
const workflowId = `ctr-queued-review-v1-${runId}`;
const proof: TemporalExecutionProof = {
  workflowId,
  runId: temporalRunId,
  type: 'queuedReviewWorkflowV1',
  taskQueue: topology.orchestratorQueue,
  inputDigest,
  memo: { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: inputDigest },
};

type QueuedMessage = {
  id: number;
  body: string;
  visibleAt: number;
  receipt: string | undefined;
  deleted: boolean;
};

type OutboxRow = {
  reference: Reference;
  tenantId: string;
  owner: string | undefined;
  epoch: bigint;
  leaseUntil: number;
  nextAttemptAt: number;
  confirmed: boolean;
  attempt: number;
};

function createFixture() {
  let now = Date.parse('2026-11-13T12:00:00.000Z');
  let messageSeq = 0;
  let receiptSeq = 0;
  let loseNextSendReply = false;
  let outboxConfirmUnavailable = false;
  let failNextConfirmStarted = false;

  const timeline: string[] = [];
  const messages: QueuedMessage[] = [];
  const deletedReceipts: string[] = [];
  const visibilityChanges: Array<{ receipt: string; seconds: number }> = [];
  const seenDeliveries: Array<{ receipt: string; referenceId: string }> = [];
  const acceptedExecutions = new Map<string, TemporalExecutionProof>();

  const counts = {
    sendAttempts: 0,
    lostSendReplies: 0,
    receiveAttempts: 0,
    visibilityChanges: 0,
    deleteAttempts: 0,
    outboxClaims: 0,
    outboxDefers: 0,
    outboxConfirmAttempts: 0,
    outboxConfirmCommitted: 0,
    outboxConfirmErrors: 0,
    resolveCalls: 0,
    admissionCalls: 0,
    prepareCalls: 0,
    markAttemptedCalls: 0,
    confirmStartedCalls: 0,
    temporalStartCalls: 0,
    temporalDescribeCalls: 0,
  };

  const outboxRow: OutboxRow = {
    reference: { ...reference },
    tenantId,
    owner: undefined,
    epoch: 0n,
    leaseUntil: 0,
    nextAttemptAt: 0,
    confirmed: false,
    attempt: 0,
  };

  const delivery = {
    referenceId,
    tenantId,
    app: 'review' as const,
    repositoryId,
    pullNumber: 42,
    headSha,
  };

  const captured = {
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository: 'owner/repository',
    pullNumber: 42,
    replayed: false,
  };

  let handoff: WorkflowHandoff | undefined;

  const queue = {
    async send(ref: Reference): Promise<void> {
      counts.sendAttempts += 1;
      const body = encodeReference(ref);
      const id = ++messageSeq;
      messages.push({ id, body, visibleAt: now, receipt: undefined, deleted: false });
      timeline.push(`queue:send:msg-${id}`);
      if (loseNextSendReply) {
        loseNextSendReply = false;
        counts.lostSendReplies += 1;
        timeline.push(`queue:send:lost-reply:msg-${id}`);
        throw new QueueError('send', 'unknown', 'transport');
      }
    },
    async receive(options: {
      maxMessages: number;
      waitSeconds: number;
      visibilitySeconds: number;
    }): ReturnType<QueueConsumerPort['receive']> {
      counts.receiveAttempts += 1;
      const candidate = messages.find((msg) => !msg.deleted && msg.visibleAt <= now);
      if (!candidate) return { deliveries: [], rejected: [] };
      const receipt = `receipt-${++receiptSeq}`;
      candidate.receipt = receipt;
      candidate.visibleAt = now + options.visibilitySeconds * 1000;
      const decoded = decodeReference(candidate.body);
      seenDeliveries.push({ receipt, referenceId: decoded.id });
      timeline.push(`queue:receive:msg-${candidate.id}:${receipt}`);
      return { deliveries: [{ reference: decoded, receipt }], rejected: [] };
    },
    async delete(receipt: string): Promise<void> {
      counts.deleteAttempts += 1;
      const candidate = messages.find((msg) => !msg.deleted && msg.receipt === receipt);
      if (!candidate || candidate.visibleAt <= now) {
        timeline.push(`queue:delete:stale:${receipt}`);
        throw new Error('Receipt is stale');
      }
      candidate.deleted = true;
      deletedReceipts.push(receipt);
      timeline.push(`queue:delete:${receipt}`);
    },
    async changeVisibility(receipt: string, seconds: number): Promise<void> {
      counts.visibilityChanges += 1;
      const candidate = messages.find((msg) => !msg.deleted && msg.receipt === receipt);
      if (!candidate) throw new Error('Receipt is stale');
      candidate.visibleAt = now + seconds * 1000;
      visibilityChanges.push({ receipt, seconds });
      timeline.push(`queue:visibility:${receipt}:${seconds}`);
    },
  } satisfies { send(ref: Reference): Promise<void> } & QueueConsumerPort;

  const outboxStore: OutboxStore = {
    async claim({ owner, limit, leaseMs, reference: requested }): Promise<OutboxLease[]> {
      counts.outboxClaims += 1;
      if (limit < 1) return [];
      if (requested && (requested.version !== 1 || requested.id !== outboxRow.reference.id)) {
        return [];
      }
      if (outboxRow.confirmed || now < outboxRow.nextAttemptAt) return [];
      if (outboxRow.owner !== undefined && now < outboxRow.leaseUntil) return [];
      outboxRow.owner = owner;
      outboxRow.epoch += 1n;
      outboxRow.leaseUntil = now + leaseMs;
      outboxRow.attempt += 1;
      timeline.push(`outbox:claim:attempt-${outboxRow.attempt}`);
      return [
        {
          reference: { ...outboxRow.reference },
          tenantId: outboxRow.tenantId,
          owner,
          epoch: outboxRow.epoch.toString(),
          attempt: outboxRow.attempt,
        },
      ];
    },
    async confirm(lease): Promise<boolean> {
      counts.outboxConfirmAttempts += 1;
      if (outboxConfirmUnavailable) {
        counts.outboxConfirmErrors += 1;
        timeline.push(`outbox:confirm:unavailable:attempt-${lease.attempt}`);
        throw new Error('outbox confirmation unavailable');
      }
      const isCurrent =
        !outboxRow.confirmed &&
        outboxRow.owner === lease.owner &&
        outboxRow.epoch.toString() === lease.epoch &&
        now < outboxRow.leaseUntil;
      if (!isCurrent) {
        timeline.push(`outbox:confirm:stale:attempt-${lease.attempt}`);
        return false;
      }
      outboxRow.confirmed = true;
      outboxRow.owner = undefined;
      counts.outboxConfirmCommitted += 1;
      timeline.push(`outbox:confirm:ok:attempt-${lease.attempt}`);
      return true;
    },
    async defer(lease, retry): Promise<boolean> {
      counts.outboxDefers += 1;
      const isCurrent =
        !outboxRow.confirmed &&
        outboxRow.owner === lease.owner &&
        outboxRow.epoch.toString() === lease.epoch &&
        now < outboxRow.leaseUntil;
      if (!isCurrent) {
        timeline.push(`outbox:defer:stale:attempt-${lease.attempt}`);
        return false;
      }
      outboxRow.nextAttemptAt = now + retry.delayMs;
      outboxRow.owner = undefined;
      timeline.push(`outbox:defer:${retry.outcome}:${retry.delayMs}`);
      return true;
    },
  };

  const handoffStore = {
    resolve: vi.fn<WorkflowHandoffStore['resolve']>(async (id) => {
      counts.resolveCalls += 1;
      if (id !== outboxRow.reference.id || !outboxRow.confirmed) {
        timeline.push('store:resolve:not_queued');
        return { kind: 'unavailable', reason: 'not_queued' };
      }
      timeline.push('store:resolve:ready');
      return { kind: 'ready', delivery };
    }),
    find: vi.fn<WorkflowHandoffStore['find']>(async (id) => {
      return id === referenceId ? handoff : undefined;
    }),
    draftCancellationTargets: vi.fn<WorkflowHandoffStore['draftCancellationTargets']>(),
    findForCancellation: vi.fn<WorkflowHandoffStore['findForCancellation']>(),
    prepare: vi.fn<WorkflowHandoffStore['prepare']>(async () => {
      counts.prepareCalls += 1;
      handoff = {
        ...captured,
        referenceId,
        ...topology,
        workflowId,
        inputDigest,
        state: 'prepared',
      };
      timeline.push('store:prepare');
      return handoff;
    }),
    markAttempted: vi.fn<WorkflowHandoffStore['markAttempted']>(async (value) => {
      counts.markAttemptedCalls += 1;
      if (value.state === 'prepared') {
        handoff = { ...value, state: 'starting', attemptedAt: new Date(now).toISOString() };
        timeline.push('store:markAttempted:starting');
        return handoff;
      }
      if (value.state === 'started') {
        timeline.push('store:markAttempted:started');
        return { ...handoff! };
      }
      timeline.push('store:markAttempted:confirmOnly');
      return { ...handoff!, confirmOnly: true };
    }),
    confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(async (value, actualRunId) => {
      counts.confirmStartedCalls += 1;
      if (failNextConfirmStarted) {
        failNextConfirmStarted = false;
        timeline.push('store:confirmStarted:failed');
        throw new Error('handoff persistence unavailable');
      }
      handoff = { ...value, state: 'started', temporalRunId: actualRunId };
      timeline.push('store:confirmStarted:ok');
      return handoff;
    }),
    cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(),
  } satisfies WorkflowHandoffStore;

  const admission = {
    admit: vi.fn(async () => {
      counts.admissionCalls += 1;
      timeline.push('admission:admit');
      return captured;
    }),
  };

  const temporalPort: TemporalHandoffPort = {
    namespace: topology.namespace,
    retentionSeconds: vi.fn(async () => 86_400),
    describe: vi.fn(async () => {
      counts.temporalDescribeCalls += 1;
      timeline.push('temporal:describe');
      return acceptedExecutions.get(workflowId);
    }),
    start: vi.fn(async (request: TemporalStartRequest) => {
      counts.temporalStartCalls += 1;
      expect(request.input).toEqual(expectedInput);
      timeline.push('temporal:start');
      if (!acceptedExecutions.has(request.workflowId)) {
        acceptedExecutions.set(request.workflowId, proof);
      }
      return proof.runId;
    }),
    close: vi.fn(async () => {}),
  };

  const dispatcher = new OutboxDispatcher(outboxStore, queue, {
    batchSize: 2,
    concurrency: 1,
    leaseMs: 5_000,
    deadlineMs: 1_000,
    initialRetryMs: 10_000,
    maxRetryMs: 25_000,
  });

  const orchestrator = createQueueOrchestrator({
    tenantId,
    topology,
    queue,
    store: handoffStore,
    admission,
    temporal: {
      findStarted: (value, signal) =>
        createTemporalHandoffClient(temporalPort, { now: () => now }).findStarted(value, signal),
      ensureStarted: (value, signal) =>
        createTemporalHandoffClient(temporalPort, { now: () => now }).ensureStarted(value, signal),
      requestCancellation: vi.fn(),
    },
  });

  return {
    dispatcher,
    orchestrator,
    queue,
    outboxRow,
    handoffStore,
    admission,
    temporalPort,
    timeline,
    messages,
    deletedReceipts,
    visibilityChanges,
    seenDeliveries,
    acceptedExecutions,
    counts,
    get handoff() {
      return handoff;
    },
    advanceMs(ms: number) {
      now += ms;
    },
    loseNextReply() {
      loseNextSendReply = true;
    },
    setOutboxConfirmUnavailable(value: boolean) {
      outboxConfirmUnavailable = value;
    },
    failNextConfirmStarted() {
      failNextConfirmStarted = true;
    },
  };
}

function emptyDispatchResult(): OutboxDispatchResult {
  return {
    claimed: 0,
    queued: 0,
    deferred: 0,
    stale: 0,
    recoverable: 0,
    unavailable: false,
  };
}

describe('outbox dispatch to queue consumer failure window', () => {
  it('defers delivery before confirmation, starts one logical review on recovery, and acks duplicate after confirmed persistence', async () => {
    const f = createFixture();

    // 1. OutboxDispatcher sends the encoded reference; the queue accepts it, but the reply is lost.
    f.loseNextReply();
    const firstDispatch = await f.dispatcher.dispatchOnce({ reference });
    expect(firstDispatch).toEqual({
      ...emptyDispatchResult(),
      claimed: 1,
      deferred: 1,
    });
    expect(f.outboxRow.confirmed).toBe(false);
    expect(f.messages).toHaveLength(1);
    expect(decodeReference(f.messages[0]!.body)).toEqual(reference);

    // 2. Consumer receives the message before outbox confirmation is persisted.
    const prematurePoll: QueueOrchestrationResult = await f.orchestrator.pollOnce();
    expect(prematurePoll).toEqual({
      kind: 'deferred',
      reason: 'ingress_confirmation_pending',
    });
    expect(f.visibilityChanges).toEqual([{ receipt: 'receipt-1', seconds: 5 }]);
    expect(f.deletedReceipts).toEqual([]);
    expect(f.counts.admissionCalls).toBe(0);
    expect(f.counts.temporalStartCalls).toBe(0);

    // 3. After the retry deadline, OutboxDispatcher retries and enqueues a duplicate message, then confirms.
    f.advanceMs(10_000);
    const retryDispatch = await f.dispatcher.dispatchOnce({ reference });
    expect(retryDispatch).toEqual({
      ...emptyDispatchResult(),
      claimed: 1,
      queued: 1,
    });
    expect(f.outboxRow.confirmed).toBe(true);
    expect(f.messages).toHaveLength(2);
    expect(f.messages.every((msg) => msg.body === encodeReference(reference))).toBe(true);

    // 4. First message becomes visible again with a new receipt and completes handoff to the Temporal stand-in.
    const firstCompleted: QueueOrchestrationResult = await f.orchestrator.pollOnce();
    expect(firstCompleted).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: false,
    });
    expect(f.seenDeliveries[1]).toEqual({ receipt: 'receipt-2', referenceId });
    expect(f.handoff).toMatchObject({ state: 'started', temporalRunId, workflowId, inputDigest });
    expect(f.deletedReceipts).toEqual(['receipt-2']);
    expect(f.deletedReceipts).not.toContain('receipt-1');

    // Acknowledgement strictly follows confirmed persistence in the shared store.
    const confirmIndex = f.timeline.indexOf('store:confirmStarted:ok');
    const deleteFirstIndex = f.timeline.indexOf('queue:delete:receipt-2');
    expect(confirmIndex).toBeGreaterThan(-1);
    expect(deleteFirstIndex).toBeGreaterThan(confirmIndex);

    // 5. Duplicate message arrives with a different receipt and replays without re-admitting or restarting.
    const duplicatePoll: QueueOrchestrationResult = await f.orchestrator.pollOnce();
    expect(duplicatePoll).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: true,
    });
    expect(f.seenDeliveries[2]).toEqual({ receipt: 'receipt-3', referenceId });
    expect(f.deletedReceipts).toEqual(['receipt-2', 'receipt-3']);

    // Queue is now empty.
    expect(await f.orchestrator.pollOnce()).toEqual({ kind: 'idle' });

    // Observed counts distinguish transport attempts from logical review effects.
    expect(f.counts).toMatchObject({
      sendAttempts: 2,
      lostSendReplies: 1,
      receiveAttempts: 4,
      visibilityChanges: 1,
      deleteAttempts: 2,
      outboxClaims: 2,
      outboxDefers: 1,
      outboxConfirmAttempts: 1,
      outboxConfirmCommitted: 1,
      outboxConfirmErrors: 0,
      resolveCalls: 3,
      admissionCalls: 1,
      prepareCalls: 1,
      confirmStartedCalls: 2,
      temporalStartCalls: 1,
    });
    expect(f.acceptedExecutions.size).toBe(1);
    expect(f.messages.every((msg) => msg.deleted)).toBe(true);
  });

  it('keeps the outcome incomplete when outbox confirmation stays unavailable across retries', async () => {
    const f = createFixture();
    f.setOutboxConfirmUnavailable(true);

    // First send is accepted with a lost reply.
    f.loseNextReply();
    const firstDispatch = await f.dispatcher.dispatchOnce({ reference });
    expect(firstDispatch).toEqual({
      ...emptyDispatchResult(),
      claimed: 1,
      deferred: 1,
    });

    const firstPoll = await f.orchestrator.pollOnce();
    expect(firstPoll).toEqual({
      kind: 'deferred',
      reason: 'ingress_confirmation_pending',
    });

    // Retry sends a duplicate successfully, but confirmation fails.
    f.advanceMs(10_000);
    const retryDispatch = await f.dispatcher.dispatchOnce({ reference });
    expect(retryDispatch).toEqual({
      ...emptyDispatchResult(),
      claimed: 1,
      recoverable: 1,
    });
    expect(f.outboxRow.confirmed).toBe(false);

    // Both messages are seen and deferred; neither is acknowledged or admitted.
    const secondPoll = await f.orchestrator.pollOnce();
    const thirdPoll = await f.orchestrator.pollOnce();
    expect(secondPoll).toEqual({ kind: 'deferred', reason: 'ingress_confirmation_pending' });
    expect(thirdPoll).toEqual({ kind: 'deferred', reason: 'ingress_confirmation_pending' });

    expect(f.handoff).toBeUndefined();
    expect(f.deletedReceipts).toEqual([]);
    expect(f.messages.every((msg) => !msg.deleted)).toBe(true);
    expect(f.acceptedExecutions.size).toBe(0);
    expect(f.counts).toMatchObject({
      sendAttempts: 2,
      lostSendReplies: 1,
      receiveAttempts: 3,
      visibilityChanges: 3,
      deleteAttempts: 0,
      outboxClaims: 2,
      outboxDefers: 1,
      outboxConfirmAttempts: 1,
      outboxConfirmCommitted: 0,
      outboxConfirmErrors: 1,
      admissionCalls: 0,
      prepareCalls: 0,
      temporalStartCalls: 0,
    });
  });

  it('does not acknowledge when handoff persistence fails after the Temporal stand-in accepts start', async () => {
    const f = createFixture();
    await f.dispatcher.dispatchOnce({ reference });
    expect(f.outboxRow.confirmed).toBe(true);

    f.failNextConfirmStarted();
    const failedPoll = await f.orchestrator.pollOnce();
    expect(failedPoll).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(f.handoff).toMatchObject({ state: 'starting', runId, workflowId });
    expect(f.deletedReceipts).toEqual([]);
    expect(f.acceptedExecutions.size).toBe(1);
    expect(f.counts.temporalStartCalls).toBe(1);

    // After visibility expires, recovery confirms the existing execution without issuing another start.
    f.advanceMs(120_000);
    const recoveredPoll = await f.orchestrator.pollOnce();
    expect(recoveredPoll).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: true,
    });
    expect(f.handoff).toMatchObject({ state: 'started', temporalRunId });
    expect(f.deletedReceipts).toEqual(['receipt-2']);
    expect(f.counts.admissionCalls).toBe(1);
    expect(f.counts.temporalStartCalls).toBe(1);
    expect(f.acceptedExecutions.size).toBe(1);
  });
});
