import { describe, expect, it, vi } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import type { WorkflowHandoffStore } from '@ctr/db';
import {
  createQueueOrchestrator,
  type QueueAdmissionPort,
  type QueueConsumerPort,
  type QueueOrchestrationResult,
  type QueueTemporalPort,
} from '../src/queue-orchestrator.js';

const tenantId = '00000000-0000-4000-8000-000000000011';
const repositoryId = '00000000-0000-4000-8000-000000000012';
const runId = '00000000-0000-4000-8000-000000000013';
const snapshotId = '00000000-0000-4000-8000-000000000014';
const referenceId = '00000000-0000-4000-8000-000000000015';
const temporalRunId = '00000000-0000-4000-8000-000000000016';
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
const headSha = 'c'.repeat(40);
const contentHash = 'd'.repeat(64);
const rawPoisonBody = '{"secret":"raw-poison-body-canary-do-not-expose"}';
const inputDigest = workflowHandoffDigest(
  workflowHandoffInput({
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository: 'owner/repository',
    pullNumber: 12,
    ...topology,
  }),
);
const workflowId = `ctr-queued-review-v1-${runId}`;

interface PoisonEntry {
  readonly id: string;
  readonly body: string;
  receipt: string | undefined;
  readonly issuedReceipts: string[];
  receiveCount: number;
  visibleAt: number;
  deleted: boolean;
  deadLettered: boolean;
}

interface ValidEntry {
  readonly body: { reference: { version: 1; id: string } };
  receipt: string | undefined;
  readonly issuedReceipts: string[];
  receiveCount: number;
  visibleAt: number;
  deleted: boolean;
}

interface StandInOptions {
  now: () => number;
  calls: string[];
  maxReceiveCount?: number;
  includeValid?: boolean;
  deliverValidAfterPoisonReceive?: number;
  omitReceiptOnPoisonReceive?: number[];
  loseVisibilityAckOnPoisonReceive?: number[];
}

function createStandInQueue(options: StandInOptions) {
  const { now, calls } = options;
  const maxReceiveCount = options.maxReceiveCount ?? 3;
  const omitOn = new Set(options.omitReceiptOnPoisonReceive ?? []);
  const loseAckOn = new Set(options.loseVisibilityAckOnPoisonReceive ?? []);
  const deliverValidAfter = options.deliverValidAfterPoisonReceive ?? 1;

  const poison: PoisonEntry = {
    id: 'poison-1',
    body: rawPoisonBody,
    receipt: undefined,
    issuedReceipts: [],
    receiveCount: 0,
    visibleAt: 0,
    deleted: false,
    deadLettered: false,
  };
  const valid: ValidEntry | undefined =
    options.includeValid === false
      ? undefined
      : {
          body: { reference: { version: 1, id: referenceId } },
          receipt: undefined,
          issuedReceipts: [],
          receiveCount: 0,
          visibleAt: 0,
          deleted: false,
        };
  const deadLetters: Array<{ id: string; receiveCount: number; redrivenAt: number }> = [];
  const deleteAttempts: string[] = [];
  const visibilityAttempts: Array<{ receipt: string; seconds: number }> = [];

  const redriveExpired = () => {
    if (
      !poison.deleted &&
      !poison.deadLettered &&
      poison.receiveCount >= maxReceiveCount &&
      poison.visibleAt <= now()
    ) {
      poison.deadLettered = true;
      poison.receipt = undefined;
      deadLetters.push({
        id: poison.id,
        receiveCount: poison.receiveCount,
        redrivenAt: now(),
      });
    }
  };

  const queue: QueueConsumerPort = {
    async receive(receiveOptions) {
      calls.push('receive');
      redriveExpired();

      if (
        valid &&
        !valid.deleted &&
        valid.visibleAt <= now() &&
        poison.receiveCount >= deliverValidAfter
      ) {
        valid.receiveCount += 1;
        const receipt = `valid-receipt-${valid.receiveCount}`;
        valid.receipt = receipt;
        valid.issuedReceipts.push(receipt);
        valid.visibleAt = now() + receiveOptions.visibilitySeconds * 1000;
        return { deliveries: [{ ...valid.body, receipt }], rejected: [] };
      }

      if (!poison.deleted && !poison.deadLettered && poison.visibleAt <= now()) {
        poison.receiveCount += 1;
        const receipt = `poison-receipt-${poison.receiveCount}`;
        poison.receipt = receipt;
        poison.issuedReceipts.push(receipt);
        poison.visibleAt = now() + receiveOptions.visibilitySeconds * 1000;
        if (omitOn.has(poison.receiveCount)) {
          return { deliveries: [], rejected: [{}] };
        }
        return { deliveries: [], rejected: [{ receipt }] };
      }

      return { deliveries: [], rejected: [] };
    },
    async delete(receipt) {
      calls.push(`delete:${receipt}`);
      deleteAttempts.push(receipt);
      redriveExpired();

      if (poison.issuedReceipts.includes(receipt)) {
        throw new Error('Poison entry must never be deleted');
      }
      if (!valid || receipt !== valid.receipt || valid.deleted || valid.visibleAt <= now()) {
        throw new Error('Receipt is stale or already acknowledged');
      }
      valid.deleted = true;
      valid.receipt = undefined;
    },
    async changeVisibility(receipt, seconds) {
      calls.push(`visibility:${receipt}:${seconds}`);
      visibilityAttempts.push({ receipt, seconds });
      redriveExpired();

      if (
        receipt === poison.receipt &&
        !poison.deleted &&
        !poison.deadLettered &&
        poison.visibleAt > now()
      ) {
        if (loseAckOn.has(poison.receiveCount)) {
          throw new Error('Visibility acknowledgement lost');
        }
        poison.visibleAt = now() + seconds * 1000;
        return;
      }
      if (valid && receipt === valid.receipt && !valid.deleted && valid.visibleAt > now()) {
        valid.visibleAt = now() + seconds * 1000;
        return;
      }
      throw new Error('Receipt is stale');
    },
  };

  return { queue, poison, valid, deadLetters, deleteAttempts, visibilityAttempts, redriveExpired };
}

function createPorts(now: () => number, calls: string[]) {
  const delivery = {
    referenceId,
    tenantId,
    app: 'review' as const,
    repositoryId,
    pullNumber: 12,
    headSha,
  };
  const captured = {
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository: 'owner/repository',
    pullNumber: 12,
    replayed: false,
  };
  let handoff: WorkflowHandoff | undefined;
  const store = {
    resolve: vi.fn<WorkflowHandoffStore['resolve']>(async () => {
      calls.push('resolve');
      return { kind: 'ready', delivery };
    }),
    find: vi.fn<WorkflowHandoffStore['find']>(async () => {
      calls.push('find');
      return handoff;
    }),
    draftCancellationTargets: vi.fn<WorkflowHandoffStore['draftCancellationTargets']>(),
    findForCancellation: vi.fn<WorkflowHandoffStore['findForCancellation']>(),
    prepare: vi.fn<WorkflowHandoffStore['prepare']>(async () => {
      calls.push('prepare');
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
      calls.push('markAttempted');
      handoff = { ...value, state: 'starting', attemptedAt: new Date(now()).toISOString() };
      return handoff;
    }),
    confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(async (value, actualRunId) => {
      calls.push('confirmStarted');
      handoff = { ...value, state: 'started', temporalRunId: actualRunId };
      return handoff;
    }),
    cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(),
  } satisfies WorkflowHandoffStore;

  const admission = {
    admit: vi.fn<QueueAdmissionPort['admit']>(async () => {
      calls.push('admit');
      return captured;
    }),
  } satisfies QueueAdmissionPort;

  let history: string | undefined;
  const temporal = {
    findStarted: vi.fn<QueueTemporalPort['findStarted']>(async () => {
      calls.push('findStarted');
      return history ? { temporalRunId: history } : undefined;
    }),
    requestCancellation: vi.fn<QueueTemporalPort['requestCancellation']>(),
    ensureStarted: vi.fn<QueueTemporalPort['ensureStarted']>(async () => {
      calls.push('ensureStarted');
      history ??= temporalRunId;
      return { temporalRunId: history };
    }),
  } satisfies QueueTemporalPort;

  return { store, admission, temporal, getHandoff: () => handoff };
}

function assertNoRawBody(result: QueueOrchestrationResult) {
  const serialized = JSON.stringify(result);
  expect(serialized).not.toContain(rawPoisonBody);
  expect(serialized).not.toContain('raw-poison-body-canary');
}

describe('poison receipt handling across pollOnce and restarts', () => {
  it('rotates receipts, interleaves a valid reference, survives missing receipt and lost visibility ack, and redrives after restart', async () => {
    let now = Date.parse('2026-11-13T12:00:00.000Z');
    const calls: string[] = [];
    const standIn = createStandInQueue({
      now: () => now,
      calls,
      maxReceiveCount: 3,
      deliverValidAfterPoisonReceive: 1,
      loseVisibilityAckOnPoisonReceive: [2],
      omitReceiptOnPoisonReceive: [3],
    });
    const { store, admission, temporal, getHandoff } = createPorts(() => now, calls);
    const options = { tenantId, topology, queue: standIn.queue, store, admission, temporal };

    // Poll 1: first poison receive backs off for 30s without touching services.
    const first = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(first);
    expect(first).toEqual({ kind: 'unavailable', reason: 'invalid_delivery' });
    expect(standIn.poison.receiveCount).toBe(1);
    expect(standIn.poison.receipt).toBe('poison-receipt-1');
    expect(standIn.poison.visibleAt).toBe(now + 30_000);
    expect(standIn.poison.deleted).toBe(false);
    expect(standIn.poison.deadLettered).toBe(false);

    // Poll 2 (restart): interleaved valid opaque reference is handled independently.
    const second = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(second);
    expect(second).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: false,
    });
    expect(standIn.valid?.deleted).toBe(true);
    expect(getHandoff()).toMatchObject({ state: 'started', temporalRunId });

    // Advance past the 30s backoff; stale receipt cannot be acknowledged or extended.
    now += 30_000;
    const third = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(third);
    // Poll 3 (restart): rotated receipt poison-receipt-2, visibility ack is lost.
    expect(third).toEqual({ kind: 'unavailable', reason: 'handoff_failed' });
    expect(standIn.poison.receiveCount).toBe(2);
    expect(standIn.poison.receipt).toBe('poison-receipt-2');
    expect(standIn.poison.visibleAt).toBe(now + 120_000);
    expect(standIn.poison.deleted).toBe(false);

    // Previous receipt is now stale and rejected by the stand-in.
    await expect(standIn.queue.changeVisibility('poison-receipt-1', 30)).rejects.toThrow('stale');
    await expect(standIn.queue.delete('poison-receipt-1')).rejects.toThrow('never be deleted');

    // Because the visibility ack was lost, the message stays hidden for the full 120s.
    now += 30_000;
    const idleBeforeExpiry = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(idleBeforeExpiry);
    expect(idleBeforeExpiry).toEqual({ kind: 'idle' });

    // Poll 5 (restart): after 120s visibility expires, receive 3 omits the receipt.
    now += 90_000;
    const fifth = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(fifth);
    expect(fifth).toEqual({ kind: 'unavailable', reason: 'invalid_delivery' });
    expect(standIn.poison.receiveCount).toBe(3);
    expect(standIn.poison.receipt).toBe('poison-receipt-3');
    expect(standIn.poison.visibleAt).toBe(now + 120_000);
    expect(standIn.poison.deadLettered).toBe(false);

    // Previous receipts remain stale and are never reused.
    await expect(standIn.queue.changeVisibility('poison-receipt-2', 30)).rejects.toThrow('stale');

    // Poll 6 (restart): after visibility expires at maxReceiveCount, the stand-in redrives to DLQ.
    now += 120_000;
    const sixth = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(sixth);
    expect(sixth).toEqual({ kind: 'idle' });
    expect(standIn.poison.deleted).toBe(false);
    expect(standIn.poison.deadLettered).toBe(true);
    expect(standIn.deadLetters).toEqual([
      {
        id: 'poison-1',
        receiveCount: 3,
        redrivenAt: now,
      },
    ]);

    // Worker never deleted any poison receipt and never reused a stale receipt.
    const workerDeleteCalls = calls.filter((call) => call.startsWith('delete:'));
    expect(workerDeleteCalls).toEqual(['delete:valid-receipt-1', 'delete:poison-receipt-1']);
    const orchestratorVisibilityCalls = standIn.visibilityAttempts
      .map((entry) => entry.receipt)
      .filter((receipt) => receipt !== 'poison-receipt-1' && receipt !== 'poison-receipt-2');
    expect(orchestratorVisibilityCalls).toEqual([]);
    expect(standIn.poison.issuedReceipts).toEqual([
      'poison-receipt-1',
      'poison-receipt-2',
      'poison-receipt-3',
    ]);
    // No duplicate visibility calls from the worker on the missing-receipt turn.
    expect(
      standIn.visibilityAttempts.filter((entry) => entry.receipt === 'poison-receipt-3'),
    ).toEqual([]);

    // Store, admission, and workflow services were invoked only once, for the valid reference.
    expect(store.resolve).toHaveBeenCalledTimes(1);
    expect(store.find).toHaveBeenCalledTimes(1);
    expect(admission.admit).toHaveBeenCalledTimes(1);
    expect(store.prepare).toHaveBeenCalledTimes(1);
    expect(store.markAttempted).toHaveBeenCalledTimes(1);
    expect(temporal.ensureStarted).toHaveBeenCalledTimes(1);
    expect(store.confirmStarted).toHaveBeenCalledTimes(1);
    expect(temporal.findStarted).not.toHaveBeenCalled();
  });

  it('never calls changeVisibility, delete, admission, or workflow services when a rejected receipt is missing', async () => {
    let now = Date.parse('2026-11-13T12:00:00.000Z');
    const calls: string[] = [];
    const standIn = createStandInQueue({
      now: () => now,
      calls,
      maxReceiveCount: 1,
      includeValid: false,
      omitReceiptOnPoisonReceive: [1],
    });
    const { store, admission, temporal } = createPorts(() => now, calls);
    const options = { tenantId, topology, queue: standIn.queue, store, admission, temporal };

    const result = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(result);
    expect(result).toEqual({ kind: 'unavailable', reason: 'invalid_delivery' });
    expect(standIn.visibilityAttempts).toEqual([]);
    expect(standIn.deleteAttempts).toEqual([]);
    expect(standIn.poison.deleted).toBe(false);
    expect(store.resolve).not.toHaveBeenCalled();
    expect(admission.admit).not.toHaveBeenCalled();
    expect(temporal.ensureStarted).not.toHaveBeenCalled();

    // After visibility expires, the stand-in reaches its redrive threshold on restart.
    now += 120_000;
    const afterRedrive = await createQueueOrchestrator(options).pollOnce();
    assertNoRawBody(afterRedrive);
    expect(afterRedrive).toEqual({ kind: 'idle' });
    expect(standIn.poison.deadLettered).toBe(true);
    expect(standIn.deadLetters).toHaveLength(1);
    expect(standIn.deadLetters[0]?.receiveCount).toBe(1);
    expect(calls).toEqual(['receive', 'receive']);
  });
});
