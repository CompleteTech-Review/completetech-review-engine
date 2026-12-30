import { describe, expect, it, vi } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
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
const temporalRunId = '00000000-0000-4000-8000-000000000006';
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

type Body = { reference: { version: 1; id: string } };

function createQueue(now: () => number, calls: string[]) {
  const valid: Body = { reference: { version: 1, id: referenceId } };
  const rejected = {
    body: '{malformed}',
    receipt: 'rejected-receipt',
    visibleAt: 0,
    deleted: false,
  };
  const entry = { body: valid, receipt: 'receipt-1', visibleAt: 0, deleted: false };
  let turn = 0;
  let deliveredValid = false;
  const queue: QueueConsumerPort = {
    async receive(_options) {
      calls.push('receive');
      if (!entry.deleted && entry.visibleAt <= now()) {
        turn += 1;
        deliveredValid = true;
        entry.receipt = `receipt-${turn}`;
        entry.visibleAt = now() + 120_000;
        return { deliveries: [{ ...entry.body, receipt: entry.receipt }], rejected: [] };
      }
      if (deliveredValid && !rejected.deleted && rejected.visibleAt <= now()) {
        rejected.visibleAt = now() + 30_000;
        return { deliveries: [], rejected: [{ receipt: rejected.receipt }] };
      }
      return { deliveries: [], rejected: [] };
    },
    async delete(receipt) {
      calls.push(`delete:${receipt}`);
      if (receipt !== entry.receipt || entry.deleted || entry.visibleAt <= now())
        throw new Error('Receipt is stale or already acknowledged');
      if (receipt === 'receipt-1') throw new Error('Delete outcome unknown');
      entry.deleted = true;
    },
    async changeVisibility(receipt, seconds) {
      calls.push(`visibility:${receipt}:${seconds}`);
      if (receipt === rejected.receipt) rejected.visibleAt = now() + seconds * 1000;
      else if (receipt === entry.receipt) entry.visibleAt = now() + seconds * 1000;
      else throw new Error('Receipt is stale');
    },
  };
  return { queue, entry, rejected };
}

describe('queue receipt turnover through pollOnce', () => {
  it('recovers a committed start with the rotated receipt while rejecting a body independently', async () => {
    let now = Date.parse('2026-11-13T12:00:00.000Z');
    const calls: string[] = [];
    const { queue, entry, rejected } = createQueue(() => now, calls);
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
        if (value.state === 'prepared')
          handoff = { ...value, state: 'starting', attemptedAt: new Date(now).toISOString() };
        return value.state === 'prepared' ? handoff! : { ...handoff!, confirmOnly: true };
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
    const options = { tenantId, topology, queue, store, admission, temporal };

    expect(await createQueueOrchestrator(options).pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'acknowledgement_unknown',
    });
    expect(entry.deleted).toBe(false);
    expect(handoff).toMatchObject({ state: 'started', temporalRunId });
    expect(history).toBe(temporalRunId);

    expect(await createQueueOrchestrator(options).pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'invalid_delivery',
    });
    expect(rejected.visibleAt).toBe(now + 30_000);
    expect(handoff).toMatchObject({ state: 'started', temporalRunId });

    now += 120_000;
    await expect(queue.delete('receipt-1')).rejects.toThrow('stale');
    expect(entry.deleted).toBe(false);
    expect(await createQueueOrchestrator(options).pollOnce()).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: true,
    });

    expect(entry.deleted).toBe(true);
    expect(admission.admit).toHaveBeenCalledTimes(1);
    expect(store.prepare).toHaveBeenCalledTimes(1);
    expect(temporal.ensureStarted).toHaveBeenCalledTimes(1);
    expect(temporal.findStarted).toHaveBeenCalledTimes(1);
    expect(calls.filter((call) => call === 'receive')).toHaveLength(3);
    expect(calls).toEqual([
      'receive',
      'resolve',
      'find',
      'admit',
      'prepare',
      'markAttempted',
      'ensureStarted',
      'confirmStarted',
      'delete:receipt-1',
      'receive',
      'visibility:rejected-receipt:30',
      'delete:receipt-1',
      'receive',
      'resolve',
      'find',
      'markAttempted',
      'findStarted',
      'confirmStarted',
      'delete:receipt-2',
    ]);
  });
});
