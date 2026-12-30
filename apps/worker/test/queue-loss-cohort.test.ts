import { describe, expect, it, vi } from 'vitest';
import type { WorkflowHandoffStore } from '@ctr/db';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import { createQueueOrchestrator, type QueueConsumerPort } from '../src/queue-orchestrator.js';
import {
  createTemporalHandoffClient,
  type TemporalExecutionProof,
  type TemporalHandoffPort,
} from '../src/temporal-handoff.js';

const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
} as const;
const tenants = [1, 2, 3, 4].map((n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
const references = [1, 2, 3, 4].map(
  (n) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
);
const runIds = [1, 2, 3, 4].map((n) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
const temporalRunIds = [1, 2, 3, 4].map(
  (n) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
);
const at = '2026-11-13T12:00:00.000Z';

type Scenario = { starts: number; available: boolean; loseResponse: boolean; pending?: boolean };

function rehearsal() {
  let now = Date.parse(at);
  const persisted = new Map<string, WorkflowHandoff>();
  const scenarios: Scenario[] = [
    { starts: 0, available: false, loseResponse: true },
    { starts: 0, available: false, loseResponse: false },
    { starts: 0, available: false, loseResponse: true, pending: true },
    { starts: 0, available: false, loseResponse: false },
  ];
  const confirmedRuns = new Set<string>();
  const startIdentities = new Map<string, string[]>();
  const deleteAttempts = new Map<number, number>();
  const deleted = new Set<number>();
  const visibilityAt = new Map<number, number>();
  const handoffs: WorkflowHandoff[] = [];
  const queues: QueueConsumerPort[] = [];
  const clients = scenarios.map((scenario, index) => {
    const port: TemporalHandoffPort = {
      namespace: topology.namespace,
      retentionSeconds: async () => 86_400,
      describe: async (workflowId, runId) => {
        if (scenario.pending) return undefined;
        if (!scenario.available) return undefined;
        const id = runId ?? temporalRunIds[index]!;
        return {
          workflowId,
          runId: id,
          type: 'queuedReviewWorkflowV1',
          taskQueue: topology.orchestratorQueue,
          inputDigest: handoffs[index]?.inputDigest ?? '',
          memo: {
            ctr_contract_version: 'queued-mock-v1',
            ctr_input_sha256: handoffs[index]?.inputDigest ?? '',
          },
        } satisfies TemporalExecutionProof;
      },
      start: async (request) => {
        scenario.starts += 1;
        const identities = startIdentities.get(references[index]!) ?? [];
        identities.push(
          `${request.workflowId}:${request.input.persistedRunId}:${request.memo.ctr_input_sha256}`,
        );
        startIdentities.set(references[index]!, identities);
        if (scenario.loseResponse) throw new Error('start response lost');
        if (index === 1 || index === 2) scenario.available = true;
        return temporalRunIds[index]!;
      },
      close: async () => {},
    };
    return createTemporalHandoffClient(port, { now: () => now });
  });

  const store = {
    resolve: vi.fn(async (referenceId: string) => {
      const index = references.indexOf(referenceId);
      return {
        kind: 'ready' as const,
        delivery: {
          referenceId,
          tenantId: tenants[index]!,
          app: 'review' as const,
          repositoryId: `50000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
          pullNumber: index + 10,
          headSha: `${String(index + 1).repeat(40)}`,
        },
      };
    }),
    find: vi.fn(async (referenceId: string) => persisted.get(referenceId)),
    draftCancellationTargets: vi.fn(async () => ({ kind: 'current' as const, targets: [] })),
    findForCancellation: vi.fn(async () => undefined),
    prepare: vi.fn(async (delivery, captured, selectedTopology) => {
      const input = workflowHandoffInput({
        tenantId: captured.tenantId,
        runId: captured.runId,
        snapshotId: captured.snapshotId,
        headSha: captured.headSha,
        contentHash: captured.contentHash,
        repository: captured.repository,
        pullNumber: captured.pullNumber,
        namespace: selectedTopology.namespace,
        orchestratorQueue: selectedTopology.orchestratorQueue,
        agentQueue: selectedTopology.agentQueue,
      });
      const value: WorkflowHandoff = {
        ...captured,
        referenceId: delivery.referenceId,
        ...selectedTopology,
        workflowId: `ctr-queued-review-v1-${captured.runId}`,
        inputDigest: workflowHandoffDigest(input),
        state: 'prepared',
      };
      persisted.set(delivery.referenceId, value);
      handoffs[references.indexOf(delivery.referenceId)] = value;
      return value;
    }),
    markAttempted: vi.fn(async (handoff: WorkflowHandoff) => {
      const value =
        handoff.state === 'prepared'
          ? { ...handoff, state: 'starting' as const, attemptedAt: at }
          : handoff;
      persisted.set(handoff.referenceId, value);
      if (handoff.referenceId === references[2] && handoff.state === 'prepared') {
        scenarios[2]!.starts += 1;
        startIdentities.set(references[2]!, [
          `${handoff.workflowId}:${handoff.runId}:${handoff.inputDigest}`,
        ]);
      }
      return handoff.referenceId === references[2] ? { ...value, confirmOnly: true } : value;
    }),
    confirmStarted: vi.fn(async (handoff: WorkflowHandoff, actualRunId: string) => {
      const value = { ...handoff, state: 'started' as const, temporalRunId: actualRunId };
      persisted.set(handoff.referenceId, value);
      confirmedRuns.add(handoff.referenceId);
      return value;
    }),
    cancelBeforeStart: vi.fn(),
  } as unknown as WorkflowHandoffStore;

  function queueFor(index: number): QueueConsumerPort {
    const queue: QueueConsumerPort = {
      receive: vi.fn(async () => {
        if (deleted.has(index) || (visibilityAt.get(index) ?? 0) > now)
          return { deliveries: [], rejected: [] };
        const count = deleteAttempts.get(index) ?? 0;
        return {
          deliveries: [
            {
              reference: { version: 1 as const, id: references[index]! },
              receipt: `receipt-${index}-${count}`,
            },
          ],
          rejected: [],
        };
      }),
      delete: vi.fn(async () => {
        const count = (deleteAttempts.get(index) ?? 0) + 1;
        deleteAttempts.set(index, count);
        if (index === 1 && count === 1) {
          visibilityAt.set(index, now + 120_000);
          throw new Error('synthetic delete failure');
        }
        deleted.add(index);
      }),
      changeVisibility: vi.fn(async (_receipt, seconds) => {
        visibilityAt.set(index, now + seconds * 1000);
      }),
    };
    queues[index] = queue;
    return queue;
  }

  function worker(index: number) {
    const queue = queueFor(index);
    return {
      queue,
      poll: createQueueOrchestrator({
        tenantId: tenants[index]!,
        topology,
        queue,
        store,
        admission: {
          admit: async (request) => {
            return {
              tenantId: tenants[index]!,
              runId: runIds[index]!,
              snapshotId: `60000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
              headSha: String(index + 1).repeat(40),
              contentHash: `${String(index + 1).repeat(64)}`,
              repository: 'owner/repository',
              pullNumber: request.pullNumber,
              replayed: false,
            };
          },
        },
        temporal: clients[index]!,
      }),
    };
  }

  return {
    worker,
    scenarios,
    startIdentities,
    confirmedRuns,
    deleteAttempts,
    deleted,
    visibilityAt,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
    persisted,
    store,
    clients,
  };
}

describe('deterministic multi-tenant queue loss cohort', () => {
  it('replays retained references across response loss, delete failure, replacement and permanent handoff loss', async () => {
    const h = rehearsal();
    const lostResponseWorker = h.worker(0);
    expect(await lostResponseWorker.poll.pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(lostResponseWorker.queue.delete).not.toHaveBeenCalled();
    expect(h.persisted.get(references[0]!)?.state).toBe('starting');
    expect(h.scenarios[0]?.starts).toBe(1);

    h.advance(120_000);
    h.scenarios[0]!.available = true;
    expect(await h.worker(0).poll.pollOnce()).toMatchObject({ kind: 'handed_off', replayed: true });
    expect(h.scenarios[0]?.starts).toBe(1);

    const deleteLossWorker = h.worker(1);
    expect(await deleteLossWorker.poll.pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'acknowledgement_unknown',
    });
    expect(h.confirmedRuns.has(references[1]!)).toBe(true);
    expect(deleteLossWorker.queue.delete).toHaveBeenCalledOnce();
    h.advance(120_000);
    expect(await h.worker(1).poll.pollOnce()).toMatchObject({ kind: 'handed_off', replayed: true });
    expect(h.scenarios[1]?.starts).toBe(1);

    const oldWorker = h.worker(2);
    expect(await oldWorker.poll.pollOnce()).toEqual({
      kind: 'deferred',
      reason: 'start_confirmation_pending',
    });
    expect(oldWorker.queue.delete).not.toHaveBeenCalled();
    expect(h.persisted.get(references[2]!)?.state).toBe('starting');
    h.advance(5_000);
    h.scenarios[2]!.pending = false;
    h.scenarios[2]!.available = true;
    expect(await h.worker(2).poll.pollOnce()).toMatchObject({ kind: 'handed_off', replayed: true });

    const unavailable = h.worker(3);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await unavailable.poll.pollOnce()).toEqual({
        kind: 'unavailable',
        reason: 'handoff_failed',
      });
      expect(unavailable.queue.delete).not.toHaveBeenCalled();
      h.advance(120_000);
    }
    expect(h.scenarios[3]?.starts).toBe(3);
    expect(h.confirmedRuns.size).toBe(3);

    const identities = [...h.startIdentities.entries()].flatMap(([reference, values]) =>
      values.map((value) => [reference, value]),
    );
    expect(identities.filter(([reference]) => reference === references[0])).toHaveLength(1);
    expect(identities.filter(([reference]) => reference === references[1])).toHaveLength(1);
    expect(identities.filter(([reference]) => reference === references[2])).toHaveLength(1);
    expect(h.deleted).toEqual(new Set([0, 1, 2]));
    expect(h.store.prepare).toHaveBeenCalledTimes(4);
    expect(h.store.confirmStarted).toHaveBeenCalledTimes(4);
  });
});
