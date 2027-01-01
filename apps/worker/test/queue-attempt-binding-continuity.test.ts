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
const otherTenantId = '00000000-0000-4000-8000-000000000011';
const repositoryId = '00000000-0000-4000-8000-000000000002';
const runId = '00000000-0000-4000-8000-000000000003';
const otherRunId = '00000000-0000-4000-8000-000000000013';
const snapshotId = '00000000-0000-4000-8000-000000000004';
const otherSnapshotId = '00000000-0000-4000-8000-000000000014';
const referenceId = '00000000-0000-4000-8000-000000000005';
const otherReferenceId = '00000000-0000-4000-8000-000000000015';
const temporalRunId = '00000000-0000-4000-8000-000000000006';
const otherTemporalRunId = '00000000-0000-4000-8000-000000000016';

const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
const headSha = 'a'.repeat(40);
const contentHash = 'b'.repeat(64);
const repository = 'owner/repository';
const pullNumber = 7;

const inputDigest = workflowHandoffDigest(
  workflowHandoffInput({
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository,
    pullNumber,
    ...topology,
  }),
);
const otherInputDigest = workflowHandoffDigest(
  workflowHandoffInput({
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash: 'c'.repeat(64),
    repository,
    pullNumber,
    ...topology,
  }),
);
const workflowId = `ctr-queued-review-v1-${runId}`;

type AttemptResult = WorkflowHandoff & { readonly confirmOnly?: true };

function basePrepared(): WorkflowHandoff {
  return {
    referenceId,
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository,
    pullNumber,
    workflowId,
    inputDigest,
    state: 'prepared',
    ...topology,
  };
}

function baseStarting(): WorkflowHandoff {
  return {
    ...basePrepared(),
    state: 'starting',
    attemptedAt: '2026-11-13T12:00:00.000Z',
  };
}

function createHarness(options?: {
  initial?: WorkflowHandoff;
  attemptFor?: (expected: WorkflowHandoff) => AttemptResult;
  foundTemporalRunId?: string;
}) {
  let now = Date.parse('2026-11-13T12:00:00.000Z');
  let persisted: WorkflowHandoff | undefined = options?.initial;
  let turn = 0;
  let attemptImpl =
    options?.attemptFor ??
    (async (expected: WorkflowHandoff): Promise<AttemptResult> =>
      expected.state === 'prepared'
        ? { ...expected, state: 'starting', attemptedAt: '2026-11-13T12:00:00.000Z' }
        : expected);
  const entry = {
    body: { reference: { version: 1 as const, id: referenceId } },
    receipt: 'receipt-1',
    visibleAt: 0,
    deleted: false,
  };
  const delivery = {
    referenceId,
    tenantId,
    app: 'review' as const,
    repositoryId,
    pullNumber,
    headSha,
  };
  const captured = {
    tenantId,
    runId,
    snapshotId,
    headSha,
    contentHash,
    repository,
    pullNumber,
    replayed: false,
  };

  const queue = {
    receive: vi.fn<QueueConsumerPort['receive']>(async () => {
      if (!entry.deleted && entry.visibleAt <= now) {
        turn += 1;
        entry.receipt = `receipt-${turn}`;
        entry.visibleAt = now + 120_000;
        return { deliveries: [{ ...entry.body, receipt: entry.receipt }], rejected: [] };
      }
      return { deliveries: [], rejected: [] };
    }),
    delete: vi.fn<QueueConsumerPort['delete']>(async (receipt) => {
      if (receipt !== entry.receipt || entry.deleted || entry.visibleAt <= now)
        throw new Error('Receipt is stale or already acknowledged');
      entry.deleted = true;
    }),
    changeVisibility: vi.fn<QueueConsumerPort['changeVisibility']>(async (receipt, seconds) => {
      if (receipt !== entry.receipt || entry.deleted) throw new Error('Receipt is stale');
      entry.visibleAt = now + seconds * 1000;
    }),
  };

  const store = {
    resolve: vi.fn<WorkflowHandoffStore['resolve']>(async () => ({ kind: 'ready', delivery })),
    find: vi.fn<WorkflowHandoffStore['find']>(async () => persisted),
    draftCancellationTargets: vi.fn<WorkflowHandoffStore['draftCancellationTargets']>(),
    findForCancellation: vi.fn<WorkflowHandoffStore['findForCancellation']>(),
    prepare: vi.fn<WorkflowHandoffStore['prepare']>(async () => {
      persisted = basePrepared();
      return persisted;
    }),
    markAttempted: vi.fn<WorkflowHandoffStore['markAttempted']>(async (expected) =>
      attemptImpl(expected),
    ),
    confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(async (expected, id) => {
      persisted = { ...expected, state: 'started', temporalRunId: id };
      return persisted;
    }),
    cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(),
  };

  const admission = {
    admit: vi.fn<QueueAdmissionPort['admit']>(async () => captured),
  };

  const temporal = {
    findStarted: vi.fn<QueueTemporalPort['findStarted']>(async () =>
      options?.foundTemporalRunId ? { temporalRunId: options.foundTemporalRunId } : undefined,
    ),
    requestCancellation: vi.fn<QueueTemporalPort['requestCancellation']>(),
    ensureStarted: vi.fn<QueueTemporalPort['ensureStarted']>(async () => ({ temporalRunId })),
  };

  const makeOrchestrator = () =>
    createQueueOrchestrator({
      tenantId,
      topology,
      queue,
      store,
      admission,
      temporal,
    });

  return {
    queue,
    store,
    admission,
    temporal,
    entry,
    makeOrchestrator,
    advanceToRedelivery: () => {
      now = entry.visibleAt;
    },
    setAttemptImpl: (next: (expected: WorkflowHandoff) => AttemptResult) => {
      attemptImpl = next;
    },
    getPersisted: () => persisted,
  };
}

const identityMismatches: Array<{
  label: string;
  mutate: (attempt: WorkflowHandoff) => WorkflowHandoff;
}> = [
  { label: 'another valid reference', mutate: (a) => ({ ...a, referenceId: otherReferenceId }) },
  { label: 'different tenant', mutate: (a) => ({ ...a, tenantId: otherTenantId }) },
  { label: 'different run', mutate: (a) => ({ ...a, runId: otherRunId }) },
  { label: 'different snapshot', mutate: (a) => ({ ...a, snapshotId: otherSnapshotId }) },
  { label: 'changed headSha', mutate: (a) => ({ ...a, headSha: 'd'.repeat(40) }) },
  { label: 'changed contentHash', mutate: (a) => ({ ...a, contentHash: 'c'.repeat(64) }) },
  { label: 'changed repository', mutate: (a) => ({ ...a, repository: 'owner/other-repo' }) },
  { label: 'changed pullNumber', mutate: (a) => ({ ...a, pullNumber: 8 }) },
  {
    label: 'changed workflowId',
    mutate: (a) => ({ ...a, workflowId: `ctr-queued-review-v1-${otherRunId}` }),
  },
  { label: 'changed inputDigest', mutate: (a) => ({ ...a, inputDigest: otherInputDigest }) },
  { label: 'switched namespace', mutate: (a) => ({ ...a, namespace: 'other-namespace' }) },
  {
    label: 'switched orchestratorQueue',
    mutate: (a) => ({ ...a, orchestratorQueue: 'other-orchestrator-v1' }),
  },
  { label: 'switched agentQueue', mutate: (a) => ({ ...a, agentQueue: 'other-agents-v1' }) },
];

describe('queue attempt binding continuity', () => {
  it.each(identityMismatches)(
    'rejects a starting attempt with $label without calling Temporal or deleting the message',
    async ({ mutate }) => {
      const h = createHarness({
        attemptFor: (expected) => mutate({ ...expected, state: 'starting' }),
      });

      expect(await h.makeOrchestrator().pollOnce()).toEqual({
        kind: 'unavailable',
        reason: 'handoff_failed',
      });
      expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
      expect(h.temporal.findStarted).not.toHaveBeenCalled();
      expect(h.store.confirmStarted).not.toHaveBeenCalled();
      expect(h.queue.delete).not.toHaveBeenCalled();
      expect(h.entry.deleted).toBe(false);
    },
  );

  it.each([
    identityMismatches[0]!, // another valid reference
    identityMismatches[9]!, // changed inputDigest
    identityMismatches[11]!, // switched orchestratorQueue
    identityMismatches[12]!, // switched agentQueue
  ])(
    'rejects a confirm-only attempt with $label without calling Temporal or deleting the message',
    async ({ mutate }) => {
      const h = createHarness({
        initial: baseStarting(),
        foundTemporalRunId: temporalRunId,
        attemptFor: (expected) => ({
          ...mutate({ ...expected, state: 'starting' }),
          confirmOnly: true,
        }),
      });

      expect(await h.makeOrchestrator().pollOnce()).toEqual({
        kind: 'unavailable',
        reason: 'handoff_failed',
      });
      expect(h.temporal.findStarted).not.toHaveBeenCalled();
      expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
      expect(h.store.confirmStarted).not.toHaveBeenCalled();
      expect(h.queue.delete).not.toHaveBeenCalled();
      expect(h.entry.deleted).toBe(false);
    },
  );

  it.each([
    {
      label: 'cancelled state',
      initial: basePrepared(),
      attempt: (e: WorkflowHandoff): AttemptResult => ({ ...e, state: 'cancelled' }),
    },
    {
      label: 'starting regressing to prepared',
      initial: baseStarting(),
      attempt: (e: WorkflowHandoff): AttemptResult => ({ ...e, state: 'prepared' }),
    },
    {
      label: 'started regressing to starting',
      initial: { ...baseStarting(), state: 'started' as const, temporalRunId },
      attempt: (e: WorkflowHandoff): AttemptResult => ({ ...e, state: 'starting' }),
    },
    {
      label: 'started without temporalRunId',
      initial: baseStarting(),
      attempt: (e: WorkflowHandoff): AttemptResult => ({
        ...e,
        state: 'started',
      }),
    },
    {
      label: 'started with changed temporalRunId',
      initial: { ...baseStarting(), state: 'started' as const, temporalRunId },
      attempt: (e: WorkflowHandoff): AttemptResult => ({
        ...e,
        state: 'started',
        temporalRunId: otherTemporalRunId,
      }),
    },
    {
      label: 'prepared with confirmOnly true',
      initial: basePrepared(),
      attempt: (e: WorkflowHandoff): AttemptResult => ({
        ...e,
        state: 'prepared',
        confirmOnly: true,
      }),
    },
    {
      label: 'started with invalid confirmOnly value',
      initial: baseStarting(),
      attempt: (e: WorkflowHandoff): AttemptResult => ({
        ...e,
        state: 'started',
        temporalRunId,
        confirmOnly: false as unknown as true,
      }),
    },
  ])(
    'rejects invalid state transition ($label) without calling Temporal or deleting',
    async ({ initial, attempt }) => {
      const h = createHarness({
        initial,
        foundTemporalRunId: temporalRunId,
        attemptFor: attempt,
      });

      expect(await h.makeOrchestrator().pollOnce()).toEqual({
        kind: 'unavailable',
        reason: 'handoff_failed',
      });
      expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
      expect(h.temporal.findStarted).not.toHaveBeenCalled();
      expect(h.store.confirmStarted).not.toHaveBeenCalled();
      expect(h.queue.delete).not.toHaveBeenCalled();
    },
  );

  it('rejects a held-draft attempt with changed snapshot, workflow or queue without deleting', async () => {
    const h = createHarness({
      initial: basePrepared(),
      attemptFor: (expected) => ({
        ...expected,
        state: 'prepared',
        agentQueue: 'other-agents-v1',
      }),
    });

    expect(await h.makeOrchestrator().pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('retains held-draft behavior when a prepared handoff stays prepared with matching binding', async () => {
    const h = createHarness({
      initial: basePrepared(),
      attemptFor: (expected) => ({ ...expected }),
    });

    expect(await h.makeOrchestrator().pollOnce()).toEqual({ kind: 'draft_held' });
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.temporal.findStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).toHaveBeenCalledWith('receipt-1', expect.any(AbortSignal));
  });

  it('allows documented prepared -> started and starting -> started transitions', async () => {
    for (const initial of [basePrepared(), baseStarting()]) {
      const h = createHarness({
        initial,
        attemptFor: (expected) => ({
          ...expected,
          state: 'started',
          temporalRunId,
        }),
      });

      expect(await h.makeOrchestrator().pollOnce()).toEqual({
        kind: 'handed_off',
        runId,
        workflowId,
        temporalRunId,
        replayed: true,
      });
      expect(h.temporal.ensureStarted).toHaveBeenCalledOnce();
      expect(h.store.confirmStarted).toHaveBeenCalledOnce();
      expect(h.queue.delete).toHaveBeenCalledWith('receipt-1', expect.any(AbortSignal));
    }
  });

  it('recovers on the starting path after recreating the orchestrator with a fresh receipt and corrected store', async () => {
    const h = createHarness({
      attemptFor: (expected) => ({
        ...expected,
        referenceId: otherReferenceId,
        inputDigest: otherInputDigest,
        agentQueue: 'other-agents-v1',
        state: 'starting',
      }),
    });

    expect(await h.makeOrchestrator().pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();

    h.advanceToRedelivery();
    h.setAttemptImpl((expected) => ({
      ...expected,
      state: 'starting',
      attemptedAt: '2026-11-13T12:00:00.000Z',
    }));

    expect(await h.makeOrchestrator().pollOnce()).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: true,
    });
    expect(h.temporal.ensureStarted).toHaveBeenCalledOnce();
    expect(h.temporal.findStarted).not.toHaveBeenCalled();
    expect(h.store.confirmStarted).toHaveBeenCalledOnce();
    expect(h.queue.delete).toHaveBeenCalledWith('receipt-2', expect.any(AbortSignal));
  });

  it('recovers on the confirm-only path after recreating the orchestrator with a fresh receipt and corrected store', async () => {
    const h = createHarness({
      initial: baseStarting(),
      foundTemporalRunId: temporalRunId,
      attemptFor: (expected) => ({
        ...expected,
        referenceId: otherReferenceId,
        orchestratorQueue: 'other-orchestrator-v1',
        state: 'starting',
        confirmOnly: true,
      }),
    });

    expect(await h.makeOrchestrator().pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.temporal.findStarted).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();

    h.advanceToRedelivery();
    h.setAttemptImpl((expected) => ({
      ...expected,
      state: 'starting',
      confirmOnly: true,
    }));

    expect(await h.makeOrchestrator().pollOnce()).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: true,
    });
    expect(h.temporal.findStarted).toHaveBeenCalledOnce();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.store.confirmStarted).toHaveBeenCalledOnce();
    expect(h.queue.delete).toHaveBeenCalledWith('receipt-2', expect.any(AbortSignal));
  });
});
