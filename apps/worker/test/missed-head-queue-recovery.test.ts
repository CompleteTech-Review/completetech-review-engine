import { describe, expect, it } from 'vitest';
import { createLedgerPosting, reconcileLedgerPostings } from '@ctr/core';
import { reviewRunProcessingKey } from '@ctr/db';
import { createOpenPrSweep, type SweepHead, type SweepInstallation } from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type ResolvedHeadSnapshot,
} from '../src/sweep-recovery-admission.js';
import {
  createQueueOrchestrator,
  type QueueAdmissionPort,
  type QueueConsumerPort,
  type QueueTemporalPort,
} from '../src/queue-orchestrator.js';
import type { WorkflowHandoffStore } from '@ctr/db';
import type { WorkflowHandoff } from '@ctr/queue';

const tenantId = '00000000-0000-4000-8000-000000000101';
const installationId = '00000000-0000-4000-8000-000000000102';
const pullRequestId = '00000000-0000-4000-8000-000000000103';
const otherPullRequestId = '00000000-0000-4000-8000-000000000104';
const snapshotId = '00000000-0000-4000-8000-000000000105';
const otherSnapshotId = '00000000-0000-4000-8000-000000000106';
const referenceId = '00000000-0000-4000-8000-000000000107';
const otherReferenceId = '00000000-0000-4000-8000-000000000108';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const topology = {
  namespace: 'ctr-chaos-test',
  orchestratorQueue: 'orchestrator',
  agentQueue: 'agents',
};

function createHarness(
  options: { loseFirstAcknowledgement?: boolean; loseStartIdentity?: boolean } = {},
) {
  const installation: SweepInstallation = { tenantId, installationId };
  const heads: SweepHead[] = [
    { repositoryId: 'repo-1', pullNumber: 41, headSha },
    { repositoryId: 'repo-1', pullNumber: 42, headSha: otherHeadSha },
  ];
  const snapshots = new Map<string, ResolvedHeadSnapshot>([
    [headSha, { tenantId, installationId, pullRequestId, headSha, commitSnapshotId: snapshotId }],
    [
      otherHeadSha,
      {
        tenantId,
        installationId,
        pullRequestId: otherPullRequestId,
        headSha: otherHeadSha,
        commitSnapshotId: otherSnapshotId,
      },
    ],
  ]);
  const admissions = new Map<string, { runId: string; snapshot: ResolvedHeadSnapshot }>();
  const admitted: Array<{ runId: string; snapshot: ResolvedHeadSnapshot }> = [];
  let admissionSequence = 0;
  const admitOnce = async (key: string, snapshot: ResolvedHeadSnapshot) => {
    const existing = admissions.get(key);
    if (existing) return { status: 'reused' as const, runId: existing.runId };
    const record = { runId: `run-${++admissionSequence}`, snapshot: { ...snapshot } };
    admissions.set(key, record);
    admitted.push(record);
    return { status: 'admitted' as const, runId: record.runId };
  };
  const enqueue = createSweepRecoveryEnqueue({
    resolvePullRequest: async (identity) => {
      const match = heads.find(
        (head) =>
          head.repositoryId === identity.repositoryId &&
          head.pullNumber === identity.pullNumber &&
          head.headSha === identity.headSha,
      );
      if (!match) return undefined;
      return {
        ...identity,
        pullRequestId: match.pullNumber === 41 ? pullRequestId : otherPullRequestId,
      };
    },
    resolveSnapshot: async (candidate) => snapshots.get(candidate.headSha),
    admitOnce,
  });
  const sweep = createOpenPrSweep({
    installationPage: async () => ({ installations: [installation], next: null }),
    repositoryPage: async (entry) => ({
      installationId: entry.installationId,
      repositories: [{ repositoryId: 'repo-1' }],
      next: null,
    }),
    openHeadPage: async (_entry, repositoryId) => ({
      repositoryId,
      heads: heads.map(({ pullNumber, headSha: sha }) => ({ pullNumber, headSha: sha })),
      next: null,
    }),
    enqueue,
  });

  const deliveries = [
    { reference: { version: 1 as const, id: referenceId }, receipt: 'receipt-original' },
    { reference: { version: 1 as const, id: otherReferenceId }, receipt: 'receipt-other' },
  ];
  const deleted: string[] = [];
  let loseAcknowledgement = options.loseFirstAcknowledgement ?? false;
  const queue: QueueConsumerPort = {
    receive: async () => ({ deliveries: [], rejected: [] }),
    delete: async (receipt) => {
      if (loseAcknowledgement) {
        loseAcknowledgement = false;
        throw new Error('synthetic acknowledgement interruption');
      }
      deleted.push(receipt);
    },
    changeVisibility: async () => {},
  };
  const handoffs = new Map<string, WorkflowHandoff>();
  const store: WorkflowHandoffStore = {
    resolve: async (id) => {
      const index = id === referenceId ? 0 : id === otherReferenceId ? 1 : -1;
      if (index < 0) return { kind: 'unavailable', reason: 'missing' };
      const record = admitted[index];
      if (!record) return { kind: 'unavailable', reason: 'not_queued' };
      return {
        kind: 'ready',
        delivery: {
          referenceId: id,
          tenantId,
          app: 'review',
          repositoryId: 'repo-1',
          pullNumber: index === 0 ? 41 : 42,
          headSha: record.snapshot.headSha,
        },
      };
    },
    find: async (id) => handoffs.get(id),
    draftCancellationTargets: async () => ({ kind: 'current', targets: [] }),
    findForCancellation: async () => undefined,
    prepare: async (delivery, captured, flowTopology) => {
      const handoff: WorkflowHandoff = {
        ...captured,
        ...delivery,
        ...flowTopology,
        workflowId: `workflow-${captured.runId}`,
        inputDigest: `digest-${captured.runId}`,
        state: 'prepared',
      };
      handoffs.set(delivery.referenceId, handoff);
      return handoff;
    },
    markAttempted: async (handoff) => {
      const current = handoffs.get(handoff.referenceId)!;
      if (current.state === 'prepared') {
        const started = {
          ...current,
          state: 'starting' as const,
          attemptedAt: '2026-12-30T00:00:00.000Z',
        };
        handoffs.set(handoff.referenceId, started);
        return started;
      }
      return { ...current, confirmOnly: true };
    },
    confirmStarted: async (handoff, actualRunId) => {
      const started = { ...handoff, state: 'started' as const, temporalRunId: actualRunId };
      handoffs.set(handoff.referenceId, started);
      return started;
    },
    cancelBeforeStart: async () => {
      throw new Error('not used');
    },
  };
  const admission: QueueAdmissionPort = {
    admit: async ({ pullNumber, expectedHeadSha }) => {
      const snapshot = snapshots.get(expectedHeadSha)!;
      const existing = admissions.get(reviewRunProcessingKey(snapshot));
      if (!existing || (pullNumber !== 41 && pullNumber !== 42))
        throw new Error('missing retained admission');
      return {
        tenantId,
        runId: existing.runId,
        snapshotId: snapshot.commitSnapshotId,
        headSha: snapshot.headSha,
        contentHash: 'c'.repeat(64),
        repository: 'owner/repo-1',
        pullNumber,
        replayed: true,
      };
    },
  };
  const reviewExecutions = new Set<string>();
  const ledger: ReturnType<typeof createLedgerPosting>[number][] = [];
  const temporalRuns = new Map<string, string>();
  const unresolvedWorkflowIds = new Set<string>();
  let loseStartIdentity = options.loseStartIdentity ?? false;
  const temporal: QueueTemporalPort = {
    findStarted: async (handoff) => {
      if (unresolvedWorkflowIds.has(handoff.workflowId)) return undefined;
      const found = temporalRuns.get(handoff.workflowId);
      return found ? { temporalRunId: found } : undefined;
    },
    requestCancellation: async () => 'terminal',
    ensureStarted: async (handoff) => {
      let temporalRunId = temporalRuns.get(handoff.workflowId);
      if (!temporalRunId) {
        temporalRunId = `temporal-${handoff.runId}`;
        temporalRuns.set(handoff.workflowId, temporalRunId);
        if (!reviewExecutions.has(handoff.runId)) {
          reviewExecutions.add(handoff.runId);
          ledger.push(
            ...createLedgerPosting({
              tenantId,
              key: `review-debit-${handoff.runId}`,
              debitAccount: 'tenant-available',
              creditAccount: 'review-usage',
              units: 10_000n,
            }),
          );
        }
      }
      if (loseStartIdentity) {
        loseStartIdentity = false;
        unresolvedWorkflowIds.add(handoff.workflowId);
        throw new Error('synthetic start identity response lost');
      }
      return { temporalRunId };
    },
  };
  const optionsForConsumer = { tenantId, topology, queue, store, admission, temporal };
  return {
    sweep,
    enqueue,
    heads,
    snapshots,
    admissions,
    admitted,
    queue,
    optionsForConsumer,
    reviewExecutions,
    ledger,
    handoffs,
    temporalRuns,
    deleted,
    deliveries,
  };
}

describe('missed head queue recovery', () => {
  it('replays the delayed webhook and interrupted queue delivery with one review and balanced debit per head', async () => {
    const h = createHarness({ loseFirstAcknowledgement: true });
    await expect(h.sweep.run()).resolves.toEqual({ admitted: 2, reused: 0, failed: 0 });
    const primaryKey = reviewRunProcessingKey(h.snapshots.get(headSha)!);
    const delayedWebhook = await h.enqueue({ tenantId, installationId }, h.heads[0]!);
    expect(delayedWebhook).toBe('reused');
    expect(h.admissions.get(primaryKey)?.runId).toBe('run-1');

    const consumer = createQueueOrchestrator(h.optionsForConsumer);
    const first = await consumer.process(h.deliveries[0]!);
    expect(first).toEqual({ kind: 'unavailable', reason: 'acknowledgement_unknown' });
    expect(h.handoffs.get(referenceId)?.state).toBe('started');

    // A replacement consumer receives the same retained reference and handoff.
    const replacement = createQueueOrchestrator(h.optionsForConsumer);
    const replay = await replacement.process({ ...h.deliveries[0]!, receipt: 'receipt-replay' });
    expect(replay).toMatchObject({ kind: 'handed_off', runId: 'run-1', replayed: true });
    expect(await replacement.process(h.deliveries[1]!)).toMatchObject({
      kind: 'handed_off',
      runId: 'run-2',
    });

    expect(h.reviewExecutions).toEqual(new Set(['run-1', 'run-2']));
    expect(h.ledger).toHaveLength(4);
    expect(reconcileLedgerPostings(h.ledger)).toEqual([]);
    expect(h.deleted).toEqual(['receipt-replay', 'receipt-other']);
    expect(h.admissions.size).toBe(2);
  });

  it('keeps a started workflow incomplete when its identity cannot be resolved', async () => {
    const h = createHarness({ loseStartIdentity: true });
    await h.sweep.run();
    const first = await createQueueOrchestrator(h.optionsForConsumer).process(h.deliveries[0]!);
    expect(first).toEqual({ kind: 'unavailable', reason: 'handoff_failed' });
    expect(h.handoffs.get(referenceId)?.state).toBe('starting');

    const replacement = createQueueOrchestrator(h.optionsForConsumer);
    const replay = await replacement.process({ ...h.deliveries[0]!, receipt: 'receipt-replay' });
    expect(replay).toEqual({ kind: 'deferred', reason: 'start_confirmation_pending' });
    expect(h.handoffs.get(referenceId)?.state).toBe('starting');
    expect(h.reviewExecutions).toEqual(new Set(['run-1']));
    expect(h.ledger).toHaveLength(2);
    expect(reconcileLedgerPostings(h.ledger)).toEqual([]);
    expect(h.deleted).toEqual([]);
  });
});
