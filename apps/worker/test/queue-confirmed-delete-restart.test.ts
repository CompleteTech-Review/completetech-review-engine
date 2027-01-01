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
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
const headSha = 'a'.repeat(40);
const contentHash = 'b'.repeat(64);
const refs = ['00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000007'];
const runIds = ['00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000008'];
const temporalRunIds = [
  '00000000-0000-4000-8000-000000000006',
  '00000000-0000-4000-8000-000000000009',
];

function makeReference(index: number) {
  const referenceId = refs[index]!;
  const runId = runIds[index]!;
  const snapshotId = `00000000-0000-4000-8000-00000000000${index + 4}`;
  const captured = {
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository: 'owner/repository',
    pullNumber: index + 7,
    replayed: false,
  };
  const inputDigest = workflowHandoffDigest(
    workflowHandoffInput({
      tenantId,
      runId,
      snapshotId,
      headSha,
      contentHash,
      repository: captured.repository,
      pullNumber: captured.pullNumber,
      ...topology,
    }),
  );
  return {
    referenceId,
    runId,
    captured,
    delivery: {
      referenceId,
      tenantId,
      app: 'review' as const,
      repositoryId: '00000000-0000-4000-8000-000000000002',
      pullNumber: captured.pullNumber,
      headSha,
    },
    handoff: {
      ...captured,
      referenceId,
      ...topology,
      workflowId: `ctr-queued-review-v1-${runId}`,
      inputDigest,
      state: 'starting' as WorkflowHandoff['state'],
    } as WorkflowHandoff,
  };
}

describe('confirmed queue delete response loss across fresh orchestrators', () => {
  it('distinguishes an applied delete from redelivery and isolates a second reference', async () => {
    let now = Date.parse('2026-11-13T12:00:00.000Z');
    let enabledIndex = 0;
    const entries = [0, 1].map((index) => ({
      ...makeReference(index),
      receipt: '',
      receiptNumber: 0,
      visibleAt: 0,
      deleted: false,
    }));
    const calls: string[] = [];
    const starts = new Map<string, string>();
    const confirmations = new Map<string, string>();
    const queue: QueueConsumerPort = {
      async receive() {
        calls.push('receive');
        const entry = entries[enabledIndex];
        if (!entry || entry.deleted || entry.visibleAt > now)
          return { deliveries: [], rejected: [] };
        entry.receipt = `receipt-${enabledIndex + 1}-${++entry.receiptNumber}`;
        entry.visibleAt = now + 120_000;
        calls.push(`deliver:${entry.referenceId}:${entry.receipt}`);
        return {
          deliveries: [
            { reference: { version: 1, id: entry.referenceId }, receipt: entry.receipt },
          ],
          rejected: [],
        };
      },
      async delete(receipt) {
        calls.push(`delete:${receipt}`);
        const entry = entries.find((candidate) => candidate.receipt === receipt);
        if (!entry || entry.visibleAt <= now || entry.deleted) throw new Error('Receipt is stale');
        if (entry.referenceId === refs[0]) {
          entry.deleted = true;
          throw new Error('Delete applied; response lost');
        }
        if (entry.receiptNumber === 1) throw new Error('Delete not applied; response lost');
        entry.deleted = true;
      },
      async changeVisibility(receipt, seconds) {
        calls.push(`visibility:${receipt}:${seconds}`);
        const entry = entries.find((candidate) => candidate.receipt === receipt);
        if (!entry) throw new Error('Receipt is stale');
        entry.visibleAt = now + seconds * 1000;
      },
    };

    const store = {
      resolve: vi.fn<WorkflowHandoffStore['resolve']>(async (referenceId: string) => {
        calls.push(`resolve:${referenceId}`);
        const entry = entries.find((candidate) => candidate.referenceId === referenceId)!;
        return { kind: 'ready', delivery: entry.delivery };
      }),
      find: vi.fn<WorkflowHandoffStore['find']>(async (referenceId: string) => {
        calls.push(`find:${referenceId}`);
        return entries.find((entry) => entry.referenceId === referenceId)!.handoff;
      }),
      draftCancellationTargets: vi.fn<WorkflowHandoffStore['draftCancellationTargets']>(),
      findForCancellation: vi.fn<WorkflowHandoffStore['findForCancellation']>(),
      prepare: vi.fn<WorkflowHandoffStore['prepare']>(async () => {
        throw new Error('Existing handoff should be reused');
      }),
      markAttempted: vi.fn<WorkflowHandoffStore['markAttempted']>(async (handoff) => {
        calls.push(`markAttempted:${handoff.referenceId}`);
        return handoff.state === 'started' ? { ...handoff, confirmOnly: true } : handoff;
      }),
      confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(
        async (handoff, actualRunId) => {
          calls.push(`confirmStarted:${handoff.referenceId}:${actualRunId}`);
          confirmations.set(handoff.referenceId, actualRunId);
          const entry = entries.find((candidate) => candidate.referenceId === handoff.referenceId)!;
          entry.handoff = { ...handoff, state: 'started', temporalRunId: actualRunId };
          return entry.handoff;
        },
      ),
      cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(),
    } satisfies WorkflowHandoffStore;
    const admission = {
      admit: vi.fn<QueueAdmissionPort['admit']>(async () => {
        throw new Error('Replay must not admit again');
      }),
    } satisfies QueueAdmissionPort;
    const temporal = {
      findStarted: vi.fn<QueueTemporalPort['findStarted']>(async (handoff) => {
        calls.push(`findStarted:${handoff.referenceId}`);
        const temporalRunId = starts.get(handoff.referenceId);
        return temporalRunId ? { temporalRunId } : undefined;
      }),
      requestCancellation: vi.fn<QueueTemporalPort['requestCancellation']>(),
      ensureStarted: vi.fn<QueueTemporalPort['ensureStarted']>(async (handoff) => {
        calls.push(`ensureStarted:${handoff.referenceId}`);
        const temporalRunId = temporalRunIds[handoff.referenceId === refs[0] ? 0 : 1]!;
        starts.set(handoff.referenceId, temporalRunId);
        return { temporalRunId };
      }),
    } satisfies QueueTemporalPort;
    const options = { tenantId, topology, queue, store, admission, temporal };
    const poll = () => createQueueOrchestrator(options).pollOnce();

    expect(await poll()).toMatchObject({ kind: 'unavailable', reason: 'acknowledgement_unknown' });
    expect(entries[0]!.deleted).toBe(true);
    expect(entries[0]!.handoff).toMatchObject({
      state: 'started',
      temporalRunId: temporalRunIds[0],
    });
    expect(starts.get(refs[0]!)).toBe(temporalRunIds[0]);
    expect(confirmations.get(refs[0]!)).toBe(temporalRunIds[0]);

    now += 120_000;
    expect(await poll()).toEqual({ kind: 'idle' });
    expect(entries[0]!.receiptNumber).toBe(1);

    enabledIndex = 1;
    expect(await poll()).toMatchObject({ kind: 'unavailable', reason: 'acknowledgement_unknown' });
    expect(entries[1]!.deleted).toBe(false);
    expect(starts.get(refs[1]!)).toBe(temporalRunIds[1]);
    expect(confirmations.get(refs[1]!)).toBe(temporalRunIds[1]);

    now += 120_000;
    expect(await poll()).toMatchObject({
      kind: 'handed_off',
      runId: runIds[1],
      temporalRunId: temporalRunIds[1],
      replayed: true,
    });
    expect(entries[1]!.deleted).toBe(true);
    expect(entries[1]!.receiptNumber).toBe(2);
    expect(starts.get(refs[0]!)).toBe(temporalRunIds[0]);
    expect(starts.get(refs[1]!)).toBe(temporalRunIds[1]);
    expect(temporal.ensureStarted).toHaveBeenCalledTimes(2);
    expect(temporal.findStarted).toHaveBeenCalledTimes(1);
    expect(store.confirmStarted).toHaveBeenCalledTimes(3);
    expect(store.confirmStarted.mock.calls.map(([handoff]) => handoff.referenceId)).toEqual([
      refs[0],
      refs[1],
      refs[1],
    ]);
    expect(admission.admit).not.toHaveBeenCalled();
    expect(calls).toEqual([
      'receive',
      `deliver:${refs[0]}:receipt-1-1`,
      `resolve:${refs[0]}`,
      `find:${refs[0]}`,
      `markAttempted:${refs[0]}`,
      `ensureStarted:${refs[0]}`,
      `confirmStarted:${refs[0]}:${temporalRunIds[0]}`,
      'delete:receipt-1-1',
      'receive',
      'receive',
      `deliver:${refs[1]}:receipt-2-1`,
      `resolve:${refs[1]}`,
      `find:${refs[1]}`,
      `markAttempted:${refs[1]}`,
      `ensureStarted:${refs[1]}`,
      `confirmStarted:${refs[1]}:${temporalRunIds[1]}`,
      'delete:receipt-2-1',
      'receive',
      `deliver:${refs[1]}:receipt-2-2`,
      `resolve:${refs[1]}`,
      `find:${refs[1]}`,
      `markAttempted:${refs[1]}`,
      `findStarted:${refs[1]}`,
      `confirmStarted:${refs[1]}:${temporalRunIds[1]}`,
      'delete:receipt-2-2',
    ]);
  });
});
