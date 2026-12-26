import { afterEach, describe, expect, it, vi } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import type { WorkflowHandoffStore } from '@ctr/db';
import { createTemporalHandoffClient, type TemporalHandoffPort } from '../src/temporal-handoff.js';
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
const otherId = '00000000-0000-4000-8000-000000000007';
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
    namespace: 'ctr-reference',
    orchestratorQueue: 'reference-orchestrator-v1',
    agentQueue: 'reference-agents-v1',
  }),
);
const workflowId = `ctr-queued-review-v1-${runId}`;
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'reference-orchestrator-v1',
  agentQueue: 'reference-agents-v1',
};
type Phase =
  | 'receive'
  | 'resolve'
  | 'find'
  | 'admit'
  | 'prepare'
  | 'markAttempted'
  | 'ensureStarted'
  | 'confirmStarted'
  | 'delete'
  | 'visibility';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function fixture(hooks: Partial<Record<Phase, () => void>> = {}) {
  const calls: Phase[] = [];
  const mark = (phase: Phase) => {
    calls.push(phase);
    hooks[phase]?.();
  };
  const message = {
    reference: { version: 1 as const, id: referenceId },
    receipt: 'receipt-original',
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
  const prepared: WorkflowHandoff = {
    ...captured,
    referenceId,
    ...topology,
    workflowId,
    inputDigest,
    state: 'prepared',
  };
  let persisted: WorkflowHandoff | undefined;
  const queue = {
    receive: vi.fn<QueueConsumerPort['receive']>(async () => {
      mark('receive');
      return { deliveries: [message], rejected: [] };
    }),
    delete: vi.fn<QueueConsumerPort['delete']>(async () => {
      mark('delete');
    }),
    changeVisibility: vi.fn<QueueConsumerPort['changeVisibility']>(async () => {
      mark('visibility');
    }),
  } satisfies QueueConsumerPort;
  const store = {
    resolve: vi.fn<WorkflowHandoffStore['resolve']>(async () => {
      mark('resolve');
      return { kind: 'ready', delivery };
    }),
    find: vi.fn<WorkflowHandoffStore['find']>(async () => {
      mark('find');
      return persisted;
    }),
    draftCancellationTargets: vi.fn<WorkflowHandoffStore['draftCancellationTargets']>(async () => ({
      kind: 'current',

      targets: [],
    })),
    findForCancellation: vi.fn<WorkflowHandoffStore['findForCancellation']>(async () => {
      throw new Error('Receipt processing must not enter the operator cancellation path');
    }),
    prepare: vi.fn<WorkflowHandoffStore['prepare']>(async () => {
      mark('prepare');
      persisted = { ...prepared };
      return persisted;
    }),
    markAttempted: vi.fn<WorkflowHandoffStore['markAttempted']>(async (handoff) => {
      mark('markAttempted');
      persisted =
        handoff.state === 'prepared'
          ? { ...handoff, state: 'starting', attemptedAt: '2026-11-13T12:00:00.000Z' }
          : handoff;
      return persisted;
    }),
    confirmStarted: vi.fn<WorkflowHandoffStore['confirmStarted']>(async (handoff, actualRunId) => {
      mark('confirmStarted');
      persisted = { ...handoff, state: 'started', temporalRunId: actualRunId };
      return persisted;
    }),
    cancelBeforeStart: vi.fn<WorkflowHandoffStore['cancelBeforeStart']>(async () => {
      throw new Error('Receipt processing must not create a business cancellation');
    }),
  } satisfies WorkflowHandoffStore;
  const admission = {
    admit: vi.fn<QueueAdmissionPort['admit']>(async () => {
      mark('admit');
      return captured;
    }),
  } satisfies QueueAdmissionPort;
  const temporal = {
    findStarted: vi.fn<QueueTemporalPort['findStarted']>(),
    requestCancellation: vi.fn<QueueTemporalPort['requestCancellation']>(async () => 'requested'),
    ensureStarted: vi.fn<QueueTemporalPort['ensureStarted']>(async () => {
      mark('ensureStarted');
      return { temporalRunId };
    }),
  } satisfies QueueTemporalPort;
  const options = { tenantId, topology: { ...topology }, queue, store, admission, temporal };
  return {
    options,
    queue,
    store,
    admission,
    temporal,
    calls,
    message,
    delivery,
    captured,
    prepared,
    seed: (handoff: WorkflowHandoff) => {
      persisted = handoff;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('durable queue-to-Temporal orchestration ordering', () => {
  it('deletes the receipt only after attempted, verified start and confirmed persistence', async () => {
    const h = fixture();
    const result = await createQueueOrchestrator(h.options).pollOnce();
    expect(result).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: false,
    });
    expect(h.calls).toEqual([
      'receive',
      'resolve',
      'find',
      'admit',
      'prepare',
      'markAttempted',
      'ensureStarted',
      'confirmStarted',
      'delete',
    ]);
    expect(h.admission.admit).toHaveBeenCalledWith(
      { app: 'review', repositoryId, pullNumber: 7, expectedHeadSha: headSha },
      expect.any(AbortSignal),
    );
    expect(h.store.prepare).toHaveBeenCalledWith(
      h.delivery,
      h.captured,
      topology,
      expect.any(AbortSignal),
    );
    expect(h.temporal.ensureStarted.mock.calls[0]?.[0].state).toBe('starting');
    expect(h.store.confirmStarted).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId, inputDigest, state: 'starting' }),
      temporalRunId,
      expect.any(AbortSignal),
    );
    expect(h.queue.delete).toHaveBeenCalledWith('receipt-original', expect.any(AbortSignal));
    expect(h.queue.receive).toHaveBeenCalledWith(
      { maxMessages: 1, waitSeconds: 2, visibilitySeconds: 120 },
      undefined,
    );
    expect(result).not.toHaveProperty('decision');
  });

  it('retains a queue receipt after an unaccepted start and retries at the normal visibility interval', async () => {
    const h = fixture();
    let now = Date.parse('2026-11-13T12:00:00.000Z');
    const port = {
      namespace: topology.namespace,
      retentionSeconds: vi.fn(async () => 86_400),
      describe: vi
        .fn<TemporalHandoffPort['describe']>()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({
          workflowId,
          runId: temporalRunId,
          type: 'queuedReviewWorkflowV1',
          taskQueue: topology.orchestratorQueue,
          inputDigest,
          memo: { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: inputDigest },
        }),
      start: vi
        .fn<TemporalHandoffPort['start']>()
        .mockRejectedValueOnce(new Error('Owned unaccepted start'))
        .mockResolvedValueOnce(temporalRunId),
      close: vi.fn(async () => {}),
    };
    const temporal = createTemporalHandoffClient(port, { now: () => now });
    try {
      const consumer = createQueueOrchestrator({ ...h.options, temporal });
      expect(await consumer.pollOnce()).toEqual({ kind: 'unavailable', reason: 'handoff_failed' });
      expect(h.queue.delete).not.toHaveBeenCalled();
      const leasedSeconds = h.queue.receive.mock.calls[0]![0].visibilitySeconds;
      expect(leasedSeconds).toBe(120);
      now += leasedSeconds * 1000;
      expect(await consumer.pollOnce()).toMatchObject({ kind: 'handed_off', replayed: true });
      expect(port.start).toHaveBeenCalledTimes(2);
      expect(h.store.markAttempted.mock.calls[1]![0].attemptedAt).toBe('2026-11-13T12:00:00.000Z');
      expect(h.queue.delete).toHaveBeenCalledOnce();
      expect(h.calls.indexOf('confirmStarted')).toBeLessThan(h.calls.indexOf('delete'));
    } finally {
      await temporal.close();
    }
  });

  it.each([
    'resolve',
    'find',
    'admit',
    'prepare',
    'markAttempted',
    'ensureStarted',
    'confirmStarted',
  ] as const)('retains the receipt and fixed failure result if %s fails', async (phase) => {
    const secret = 'SYNTHETIC_DATABASE_PASSWORD_DO_NOT_LOG';
    const h = fixture({
      [phase]: () => {
        throw new Error(secret);
      },
    });
    const result = await createQueueOrchestrator(h.options).process(h.message);
    expect(result).toEqual({ kind: 'unavailable', reason: 'handoff_failed' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(h.queue.delete).not.toHaveBeenCalled();
    expect(h.calls.at(-1)).toBe(phase);
  });

  it('does not acknowledge an unconfirmed or contradictory persistence response', async () => {
    for (const wrong of [
      { state: 'starting' as const },
      { temporalRunId: otherId },
      { inputDigest: 'd'.repeat(64) },
      { workflowId: 'another-workflow' },
    ]) {
      const h = fixture();
      h.store.confirmStarted.mockResolvedValueOnce({
        ...h.prepared,
        state: 'started',
        temporalRunId,
        ...wrong,
      });
      expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
        kind: 'unavailable',
        reason: 'handoff_failed',
      });
      expect(h.queue.delete).not.toHaveBeenCalled();
    }
  });

  it('keeps the receipt leased while the final persistence operation is still pending', async () => {
    const h = fixture();
    const entered = deferred<void>();
    const committed = deferred<WorkflowHandoff>();
    h.store.confirmStarted.mockImplementationOnce(async () => {
      entered.resolve();
      return await committed.promise;
    });
    const pending = createQueueOrchestrator(h.options).process(h.message);
    await entered.promise;
    expect(h.queue.delete).not.toHaveBeenCalled();
    committed.resolve({ ...h.prepared, state: 'started', temporalRunId });
    expect(await pending).toMatchObject({ kind: 'handed_off' });
    expect(h.queue.delete).toHaveBeenCalledTimes(1);
  });

  it('reports an unknown acknowledgement without repeating the admitted run', async () => {
    const h = fixture({
      delete: () => {
        throw new Error('SYNTHETIC_RECEIPT_SECRET');
      },
    });
    const consumer = createQueueOrchestrator(h.options);
    expect(await consumer.process(h.message)).toEqual({
      kind: 'unavailable',
      reason: 'acknowledgement_unknown',
    });
    expect(h.admission.admit).toHaveBeenCalledTimes(1);
    const started = h.store.confirmStarted.mock.results[0];
    expect(started?.type).toBe('return');
    h.queue.delete.mockResolvedValueOnce();
    expect(await consumer.process({ ...h.message, receipt: 'retry-receipt' })).toEqual({
      kind: 'handed_off',
      runId,
      workflowId,
      temporalRunId,
      replayed: true,
    });
    expect(h.admission.admit).toHaveBeenCalledTimes(1);
    expect(h.store.prepare).toHaveBeenCalledTimes(1);
    expect(h.store.resolve).toHaveBeenCalledTimes(2);
    expect(h.temporal.ensureStarted).toHaveBeenCalledTimes(2);
    expect(h.temporal.ensureStarted.mock.calls[1]?.[0]).toMatchObject({
      workflowId,
      inputDigest,
      state: 'started',
      temporalRunId,
    });
    expect(h.queue.delete.mock.calls[1]?.[0]).toBe('retry-receipt');
  });

  it.each(['rejects', 'resolves'] as const)(
    'retains acknowledgement ambiguity when deletion %s after cancellation and reconciles a redelivery',
    async (settlement) => {
      const controller = new AbortController();
      const h = fixture();
      h.queue.delete.mockImplementationOnce(async () => {
        controller.abort();
        if (settlement === 'rejects') throw new Error('Delete outcome is unknown');
      });
      const consumer = createQueueOrchestrator(h.options);
      expect(await consumer.process(h.message, controller.signal)).toEqual({
        kind: 'unavailable',
        reason: 'acknowledgement_unknown',
      });
      expect(h.store.confirmStarted).toHaveBeenCalledOnce();

      expect(
        await consumer.process({ ...h.message, receipt: 'redelivered-receipt' }),
      ).toMatchObject({
        kind: 'handed_off',
        runId,
        workflowId,
        temporalRunId,
        replayed: true,
      });
      expect(h.admission.admit).toHaveBeenCalledOnce();
      expect(h.store.prepare).toHaveBeenCalledOnce();
      expect(h.temporal.ensureStarted.mock.calls[1]?.[0]).toMatchObject({
        state: 'started',
        temporalRunId,
      });
      expect(h.queue.delete.mock.calls[1]?.[0]).toBe('redelivered-receipt');
    },
  );

  it('recovers a durably starting handoff without recapturing immutable inputs', async () => {
    const h = fixture();
    h.seed({ ...h.prepared, state: 'starting', attemptedAt: '2026-11-13T12:00:00.000Z' });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toMatchObject({
      kind: 'handed_off',
      replayed: true,
    });
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.store.prepare).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted.mock.calls[0]?.[0]).toMatchObject({
      workflowId,
      inputDigest,
      attemptedAt: '2026-11-13T12:00:00.000Z',
    });
  });

  it('acknowledges an already committed pre-start cancellation without creating or starting work', async () => {
    const h = fixture();
    h.seed({
      ...h.prepared,
      state: 'cancelled',
      cancelledAt: '2026-11-13T12:00:00.000Z',
    });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'cancelled_before_start',
      runId,
      workflowId,
    });
    expect(h.calls).toEqual(['resolve', 'find', 'delete']);
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.store.markAttempted).not.toHaveBeenCalled();
    expect(h.store.cancelBeforeStart).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).toHaveBeenCalledTimes(1);
  });

  it('revalidates current authority on replay before consulting or acknowledging an old handoff', async () => {
    const h = fixture();
    h.seed({ ...h.prepared, state: 'started', temporalRunId });
    h.store.resolve.mockResolvedValueOnce({ kind: 'unavailable', reason: 'invalid_delivery' });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'unavailable',
      reason: 'unsupported_work',
    });
    expect(h.store.find).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });
});

describe('server authority and immutable inputs', () => {
  it.each(['requested', 'terminal'] as const)(
    'cancels a prior-head handoff on draft conversion and acknowledges after %s',
    async (outcome) => {
      const h = fixture();
      const prior = {
        ...h.prepared,
        referenceId: otherId,
        headSha: 'c'.repeat(40),
        state: 'started' as const,
        temporalRunId,
      };
      const entered = deferred<void>();
      const finish = deferred<typeof outcome>();
      h.store.resolve.mockResolvedValueOnce({ kind: 'converted_to_draft', delivery: h.delivery });
      h.store.draftCancellationTargets.mockResolvedValueOnce({
        kind: 'current',

        targets: [prior],
      });
      h.temporal.requestCancellation.mockImplementationOnce(async () => {
        entered.resolve();
        return await finish.promise;
      });
      const pending = createQueueOrchestrator(h.options).process(h.message);
      await entered.promise;
      expect(h.queue.delete).not.toHaveBeenCalled();
      finish.resolve(outcome);
      expect(await pending).toEqual({ kind: 'draft_conversion_handled' });
      expect(h.store.draftCancellationTargets).toHaveBeenCalledWith(
        referenceId,
        topology,
        expect.any(AbortSignal),
      );
      expect(h.temporal.requestCancellation).toHaveBeenCalledWith(prior, expect.any(AbortSignal));
      expect(h.queue.delete).toHaveBeenCalledWith('receipt-original', expect.any(AbortSignal));
      expect(h.admission.admit).not.toHaveBeenCalled();
      expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    },
  );

  it('acknowledges a superseded conversion without cancelling or admitting work', async () => {
    const h = fixture();
    h.store.resolve.mockResolvedValueOnce({ kind: 'converted_to_draft', delivery: h.delivery });
    h.store.draftCancellationTargets.mockResolvedValueOnce({
      kind: 'superseded',

      targets: [],
    });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'draft_conversion_handled',
    });
    expect(h.queue.delete).toHaveBeenCalledOnce();
    expect(h.temporal.requestCancellation).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
  });

  it('requests available cancellations and defers while a start confirmation is pending', async () => {
    const h = fixture();
    const started = { ...h.prepared, state: 'started' as const, temporalRunId };
    h.store.resolve.mockResolvedValueOnce({ kind: 'converted_to_draft', delivery: h.delivery });
    h.store.draftCancellationTargets.mockResolvedValueOnce({
      kind: 'current',
      targets: [started, { ...h.prepared, state: 'starting' }],
    });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'deferred',
      reason: 'start_confirmation_pending',
    });
    expect(h.temporal.requestCancellation).toHaveBeenCalledWith(started, expect.any(AbortSignal));
    expect(h.queue.changeVisibility).toHaveBeenCalledWith(
      'receipt-original',
      5,
      expect.any(AbortSignal),
    );
    expect(h.queue.delete).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
  });

  it.each(['lookup', 'cancellation', 'tenant', 'pull', 'topology'] as const)(
    'retains a conversion receipt on %s failure or mismatch',
    async (failure) => {
      const h = fixture();
      h.store.resolve.mockResolvedValueOnce({ kind: 'converted_to_draft', delivery: h.delivery });
      const started = {
        ...h.prepared,
        state: 'started' as const,
        temporalRunId,
        ...(failure === 'tenant' ? { tenantId: otherId } : {}),
        ...(failure === 'pull' ? { pullNumber: 8 } : {}),
        ...(failure === 'topology' ? { namespace: 'other-namespace' } : {}),
      };
      h.store.draftCancellationTargets.mockResolvedValueOnce({
        kind: 'current',

        targets: [started],
      });
      if (failure === 'lookup')
        h.store.draftCancellationTargets
          .mockReset()
          .mockRejectedValueOnce(new Error('lookup failed'));
      if (failure === 'cancellation')
        h.temporal.requestCancellation.mockRejectedValueOnce(new Error('cancel failed'));
      expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
        kind: 'unavailable',
        reason: 'handoff_failed',
      });
      expect(h.queue.delete).not.toHaveBeenCalled();
      expect(h.admission.admit).not.toHaveBeenCalled();
      expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    },
  );

  it('pins a previously accepted start before cancelling on conversion', async () => {
    const h = fixture();
    const starting = { ...h.prepared, state: 'starting' as const };
    h.store.resolve.mockResolvedValueOnce({ kind: 'converted_to_draft', delivery: h.delivery });
    h.store.draftCancellationTargets.mockResolvedValueOnce({
      kind: 'current',
      targets: [starting],
    });
    h.store.confirmStarted.mockResolvedValueOnce({
      ...starting,
      state: 'started',
      temporalRunId,
      draftCancellation: 'pending',
    });
    h.temporal.findStarted.mockResolvedValueOnce({ temporalRunId });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'draft_conversion_handled',
    });
    expect(h.temporal.findStarted).toHaveBeenCalledWith(starting, expect.any(AbortSignal));
    expect(h.store.confirmStarted).toHaveBeenCalledWith(
      starting,
      temporalRunId,
      expect.any(AbortSignal),
    );
    expect(h.temporal.requestCancellation).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'started', temporalRunId }),
      expect.any(AbortSignal),
    );
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
  });

  it('defers same-head replay behind cancellation and reports only a reconciled terminal result', async () => {
    const h = fixture();
    const prior = { ...h.prepared, state: 'started' as const, temporalRunId };
    h.seed(prior);
    const consumer = createQueueOrchestrator(h.options);
    h.store.confirmStarted
      .mockResolvedValueOnce({ ...prior, draftCancellation: 'pending' })
      .mockResolvedValueOnce({ ...prior, draftCancellation: 'terminal' });
    expect(await consumer.process(h.message)).toEqual({
      kind: 'deferred',
      reason: 'draft_cancellation_pending',
    });
    expect(h.queue.delete).not.toHaveBeenCalled();
    expect(await consumer.process({ ...h.message, receipt: 'reconciled' })).toEqual({
      kind: 'terminal_replay',
      runId,
      workflowId,
    });
    expect(h.queue.delete).toHaveBeenCalledWith('reconciled', expect.any(AbortSignal));
    expect(h.admission.admit).not.toHaveBeenCalled();
  });

  it('never issues a new start while recovering a draft attempt', async () => {
    const h = fixture();
    const starting = { ...h.prepared, state: 'starting' as const };
    h.seed(starting);
    h.store.markAttempted.mockResolvedValueOnce({ ...starting, confirmOnly: true });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'deferred',
      reason: 'start_confirmation_pending',
    });
    expect(h.temporal.findStarted).toHaveBeenCalledOnce();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('holds and acknowledges a ready delivery if the last-moment attempt remains prepared', async () => {
    const h = fixture();
    h.store.markAttempted.mockResolvedValueOnce(h.prepared);
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'draft_held',
    });
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).toHaveBeenCalledWith('receipt-original', expect.any(AbortSignal));
  });

  it('acknowledges a draft only after deletion, then admits a ready delivery for the same head', async () => {
    const h = fixture();
    const entered = deferred<void>();
    const deleted = deferred<void>();
    h.store.resolve.mockResolvedValueOnce({ kind: 'draft', delivery: h.delivery });
    h.queue.delete.mockImplementationOnce(async () => {
      entered.resolve();
      await deleted.promise;
    });
    const consumer = createQueueOrchestrator(h.options);
    const pending = consumer.process(h.message);
    await entered.promise;
    expect(h.store.find).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.store.prepare).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    deleted.resolve();
    expect(await pending).toEqual({ kind: 'draft_skipped' });
    expect(h.queue.delete).toHaveBeenCalledWith('receipt-original', expect.any(AbortSignal));

    expect(await consumer.process({ ...h.message, receipt: 'ready-receipt' })).toMatchObject({
      kind: 'handed_off',
      replayed: false,
    });
    expect(h.admission.admit).toHaveBeenCalledOnce();
    expect(h.queue.delete.mock.calls[1]?.[0]).toBe('ready-receipt');
  });

  it.each([
    ['tenant', { tenantId: otherId }],
    ['reference', { referenceId: otherId }],
    ['app', { app: 'other' as 'review' }],
  ] as const)('does not acknowledge a draft with a different %s', async (_field, wrong) => {
    const h = fixture();
    h.store.resolve.mockResolvedValueOnce({ kind: 'draft', delivery: { ...h.delivery, ...wrong } });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.store.find).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('safely retries a draft when acknowledgement is unknown', async () => {
    const h = fixture();
    h.store.resolve.mockResolvedValue({ kind: 'draft', delivery: h.delivery });
    h.queue.delete.mockRejectedValueOnce(new Error('delete failed'));
    const consumer = createQueueOrchestrator(h.options);
    expect(await consumer.process(h.message)).toEqual({
      kind: 'unavailable',
      reason: 'acknowledgement_unknown',
    });
    expect(await consumer.process({ ...h.message, receipt: 'retry-receipt' })).toEqual({
      kind: 'draft_skipped',
    });
    expect(h.store.resolve).toHaveBeenCalledTimes(2);
    expect(h.queue.delete.mock.calls[1]?.[0]).toBe('retry-receipt');
    expect(h.store.find).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.store.prepare).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
  });

  it('defers a send-before-confirmation reference and resumes polling after confirmation', async () => {
    const h = fixture();
    h.store.resolve.mockResolvedValueOnce({ kind: 'unavailable', reason: 'not_queued' });
    const consumer = createQueueOrchestrator(h.options);
    expect(await consumer.pollOnce()).toEqual({
      kind: 'deferred',
      reason: 'ingress_confirmation_pending',
    });
    expect(h.queue.changeVisibility).toHaveBeenCalledWith(
      'receipt-original',
      5,
      expect.any(AbortSignal),
    );
    expect(h.queue.delete).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(await consumer.pollOnce()).toMatchObject({ kind: 'handed_off' });
    expect(h.queue.delete).toHaveBeenCalledOnce();
    expect(h.store.findForCancellation).not.toHaveBeenCalled();
  });

  it.each(['unsupported_app', 'unsupported_tenant', 'missing', 'unsupported_event'] as const)(
    'backs off %s once and reports unavailable without admission or deletion',
    async (reason) => {
      const h = fixture();
      h.store.resolve.mockResolvedValueOnce({ kind: 'unavailable', reason });
      expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
        kind: 'unavailable',
        reason: 'unsupported_work',
      });
      expect(h.store.resolve).toHaveBeenCalledTimes(1);
      expect(h.calls).toEqual(['visibility']);
      expect(h.queue.changeVisibility).toHaveBeenCalledTimes(1);
      expect(h.queue.changeVisibility).toHaveBeenCalledWith(
        'receipt-original',
        30,
        expect.any(AbortSignal),
      );
      expect(h.admission.admit).not.toHaveBeenCalled();
      expect(h.queue.delete).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['tenant', { tenantId: otherId }],
    ['reference', { referenceId: otherId }],
  ] as const)('rejects a routed delivery with a different %s', async (_field, wrong) => {
    const h = fixture();
    h.store.resolve.mockResolvedValueOnce({
      kind: 'ready',
      delivery: { ...h.delivery, ...wrong },
    });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.store.find).not.toHaveBeenCalled();
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['tenant', { tenantId: otherId }],
    ['head SHA', { headSha: 'd'.repeat(40) }],
    ['pull request number', { pullNumber: 8 }],
  ] as const)('rejects admission with a different %s', async (_field, wrong) => {
    const h = fixture();
    h.admission.admit.mockResolvedValueOnce({ ...h.captured, ...wrong });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.store.prepare).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['tenant', { tenantId: otherId }],
    ['reference', { referenceId: otherId }],
    ['head SHA', { headSha: 'd'.repeat(40) }],
    ['pull request number', { pullNumber: 8 }],
    ['namespace', { namespace: 'another-namespace' }],
    ['orchestrator queue', { orchestratorQueue: 'another-orchestrator' }],
    ['agent queue', { agentQueue: 'another-agent-queue' }],
  ] as const)('rejects a retained handoff with a different %s', async (_field, wrong) => {
    const h = fixture();
    h.seed({ ...h.prepared, ...wrong });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toEqual({
      kind: 'unavailable',
      reason: 'handoff_failed',
    });
    expect(h.admission.admit).not.toHaveBeenCalled();
    expect(h.store.markAttempted).not.toHaveBeenCalled();
    expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('snapshots admission fields once before the next store await', async () => {
    const h = fixture();
    let reads = 0;
    Object.defineProperty(h.captured, 'headSha', {
      get: () => (++reads === 1 ? headSha : 'd'.repeat(40)),
    });
    expect(await createQueueOrchestrator(h.options).process(h.message)).toMatchObject({
      kind: 'handed_off',
    });
    const admitted = h.store.prepare.mock.calls[0]?.[1];
    expect(admitted?.headSha).toBe(headSha);
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(reads).toBe(1);
  });

  it('snapshots the queue reference, receipt and configured topology before asynchronous work', async () => {
    const gate = deferred<void>();
    const entered = deferred<void>();
    const h = fixture();
    h.store.resolve.mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
      return { kind: 'ready', delivery: h.delivery };
    });
    const consumer = createQueueOrchestrator(h.options);
    const pending = consumer.process(h.message);
    await entered.promise;
    h.message.reference.id = otherId;
    h.message.receipt = 'changed-receipt';
    h.options.topology.orchestratorQueue = 'changed-orchestrator';
    h.options.topology.agentQueue = 'changed-agents';
    gate.resolve();
    expect(await pending).toMatchObject({ kind: 'handed_off' });
    expect(h.store.find.mock.calls[0]?.[0]).toBe(referenceId);
    expect(h.store.prepare.mock.calls[0]?.[2]).toEqual(topology);
    expect(h.queue.delete.mock.calls[0]?.[0]).toBe('receipt-original');
  });

  it('copies resolved delivery fields before admission awaits another store operation', async () => {
    const gate = deferred<void>();
    const entered = deferred<void>();
    const h = fixture();
    h.store.find.mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
      return undefined;
    });
    const pending = createQueueOrchestrator(h.options).process(h.message);
    await entered.promise;
    h.delivery.repositoryId = otherId;
    h.delivery.headSha = 'd'.repeat(40);
    h.delivery.pullNumber = 8;
    gate.resolve();
    expect(await pending).toMatchObject({ kind: 'handed_off' });
    expect(h.admission.admit.mock.calls[0]?.[0]).toEqual({
      app: 'review',
      repositoryId,
      pullNumber: 7,
      expectedHeadSha: headSha,
    });
  });
});

describe('cancellation and bounded queue work', () => {
  it('has no external effects if already cancelled', async () => {
    const h = fixture();
    const controller = new AbortController();
    controller.abort();
    expect(await createQueueOrchestrator(h.options).process(h.message, controller.signal)).toEqual({
      kind: 'unavailable',
      reason: 'cancelled',
    });
    expect(h.calls).toEqual([]);
  });

  it.each([
    'resolve',
    'find',
    'admit',
    'prepare',
    'markAttempted',
    'ensureStarted',
    'confirmStarted',
  ] as const)(
    'stops after cancellation during %s and never reports a completed handoff',
    async (phase) => {
      const controller = new AbortController();
      const h = fixture({ [phase]: () => controller.abort() });
      expect(
        await createQueueOrchestrator(h.options).process(h.message, controller.signal),
      ).toEqual({
        kind: 'unavailable',
        reason: 'cancelled',
      });
      expect(h.calls.at(-1)).toBe(phase);
      expect(h.queue.delete).not.toHaveBeenCalled();
      expect(h.store.cancelBeforeStart).not.toHaveBeenCalled();
    },
  );

  it.each(['resolve', 'reject'] as const)(
    'reports an unknown acknowledgement when review deletion %ss after cancellation and safely replays',
    async (outcome) => {
      const h = fixture();
      const controller = new AbortController();
      const entered = deferred<void>();
      const finish = deferred<void>();
      h.queue.delete.mockImplementationOnce(async () => {
        entered.resolve();
        await finish.promise;
        if (outcome === 'reject') throw new Error('delete failed');
      });
      const consumer = createQueueOrchestrator(h.options);
      const pending = consumer.pollOnce(controller.signal);
      await entered.promise;
      controller.abort();
      finish.resolve();
      expect(await pending).toEqual({ kind: 'unavailable', reason: 'acknowledgement_unknown' });
      h.queue.receive.mockResolvedValueOnce({
        deliveries: [{ ...h.message, receipt: 'retry-receipt' }],
        rejected: [],
      });
      expect(await consumer.pollOnce()).toMatchObject({ kind: 'handed_off', replayed: true });
      expect(h.admission.admit).toHaveBeenCalledOnce();
      expect(h.store.prepare).toHaveBeenCalledOnce();
      expect(h.queue.delete.mock.calls[1]?.[0]).toBe('retry-receipt');
    },
  );

  it.each(['resolve', 'reject'] as const)(
    'reports an unknown acknowledgement when deletion %ss at the fixed deadline',
    async (outcome) => {
      vi.useFakeTimers();
      const h = fixture();
      const entered = deferred<void>();
      h.queue.delete.mockImplementationOnce(async (_, signal) => {
        entered.resolve();
        await new Promise<void>((resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              if (outcome === 'reject') reject(new Error('delete aborted'));
              else resolve();
            },
            { once: true },
          );
        });
      });
      const pending = createQueueOrchestrator({ ...h.options, timeoutMs: 100 }).pollOnce();
      await entered.promise;
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toEqual({ kind: 'unavailable', reason: 'acknowledgement_unknown' });
      expect(h.queue.delete).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['planner', 'cancelled handoff'] as const)(
    'reports an unknown acknowledgement on cancellation during %s deletion',
    async (branch) => {
      const h = fixture();
      const controller = new AbortController();
      const entered = deferred<void>();
      const finish = deferred<void>();
      h.queue.delete.mockImplementationOnce(async () => {
        entered.resolve();
        await finish.promise;
      });
      const planner = {
        process: vi.fn(async () => ({
          kind: 'ignored_delivery' as const,
          ackable: true as const,
          auditId: 'audit',
          reason: 'bot' as const,
          plannerWrites: false as const,
        })),
      };
      if (branch === 'planner') {
        h.store.resolve.mockResolvedValueOnce({ kind: 'unavailable', reason: 'unsupported_app' });
      } else {
        h.seed({ ...h.prepared, state: 'cancelled', cancelledAt: '2026-11-13T12:00:00.000Z' });
      }
      const pending = createQueueOrchestrator({ ...h.options, planner }).process(
        h.message,
        controller.signal,
      );
      await entered.promise;
      controller.abort();
      finish.resolve();
      expect(await pending).toEqual({ kind: 'unavailable', reason: 'acknowledgement_unknown' });
      expect(h.queue.delete).toHaveBeenCalledOnce();
      expect(h.admission.admit).not.toHaveBeenCalled();
      expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['draft', 'resolve'],
    ['draft', 'reject'],
    ['converted_to_draft', 'resolve'],
    ['converted_to_draft', 'reject'],
    ['draft_held', 'resolve'],
    ['draft_held', 'reject'],
  ] as const)(
    'preserves acknowledgement ambiguity when cancellation interrupts %s deletion and it %ss',
    async (branch, settlement) => {
      const h = fixture();
      const controller = new AbortController();
      if (branch === 'draft_held') {
        h.store.markAttempted.mockResolvedValueOnce(h.prepared);
      } else {
        h.store.resolve.mockResolvedValueOnce({ kind: branch, delivery: h.delivery });
      }
      h.queue.delete.mockImplementationOnce(async () => {
        controller.abort();
        if (settlement === 'reject') throw new Error('Delete outcome is unknown');
      });
      expect(
        await createQueueOrchestrator(h.options).process(h.message, controller.signal),
      ).toEqual({
        kind: 'unavailable',
        reason: 'acknowledgement_unknown',
      });
      expect(h.queue.delete).toHaveBeenCalledOnce();
      expect(h.temporal.ensureStarted).not.toHaveBeenCalled();
    },
  );

  it('classifies cancellation while backing off unsupported work as cancellation', async () => {
    const controller = new AbortController();
    const h = fixture({ visibility: () => controller.abort() });
    h.store.resolve.mockResolvedValueOnce({ kind: 'unavailable', reason: 'unsupported_app' });
    expect(await createQueueOrchestrator(h.options).process(h.message, controller.signal)).toEqual({
      kind: 'unavailable',
      reason: 'cancelled',
    });
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('aborts cooperative work at the fixed processing deadline and releases its timer', async () => {
    vi.useFakeTimers();
    const h = fixture();
    h.store.resolve.mockImplementationOnce(async (_, signal) => {
      return await new Promise((resolve) => {
        signal?.addEventListener(
          'abort',
          () => resolve({ kind: 'unavailable', reason: 'not_queued' }),
          { once: true },
        );
      });
    });
    const pending = createQueueOrchestrator({ ...h.options, timeoutMs: 100 }).process(h.message);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toEqual({ kind: 'unavailable', reason: 'cancelled' });
    expect(h.queue.delete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { reference: { version: 2, id: referenceId }, receipt: 'receipt' },
    { reference: { version: 1, id: 'not-a-uuid' }, receipt: 'receipt' },
    { reference: { version: 1, id: referenceId }, receipt: '' },
    { reference: { version: 1, id: referenceId }, receipt: 'a'.repeat(2049) },
    { reference: { version: 1, id: referenceId }, receipt: 'receipt\nforged' },
  ])('rejects malformed queue output before any privileged operation: %j', async (message) => {
    const h = fixture();
    const unsafe = message as Parameters<ReturnType<typeof createQueueOrchestrator>['process']>[0];
    expect(await createQueueOrchestrator(h.options).process(unsafe)).toEqual({
      kind: 'unavailable',
      reason: 'invalid_delivery',
    });
    expect(h.calls).toEqual([]);
  });

  it('backs off a rejected queue body without reading tenant data', async () => {
    const h = fixture();
    h.queue.receive.mockResolvedValueOnce({
      deliveries: [],
      rejected: [{ receipt: 'invalid-body-receipt' }],
    });
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'invalid_delivery',
    });
    expect(h.queue.changeVisibility).toHaveBeenCalledWith('invalid-body-receipt', 30, undefined);
    expect(h.store.resolve).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('classifies cancellation during rejected-message backoff as cancellation', async () => {
    const controller = new AbortController();
    const h = fixture({ visibility: () => controller.abort() });
    h.queue.receive.mockResolvedValueOnce({
      deliveries: [],
      rejected: [{ receipt: 'invalid-body-receipt' }],
    });
    expect(await createQueueOrchestrator(h.options).pollOnce(controller.signal)).toEqual({
      kind: 'unavailable',
      reason: 'cancelled',
    });
    expect(h.store.resolve).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('rejects unexpected batches without acknowledging any work', async () => {
    const h = fixture();
    h.queue.receive.mockResolvedValueOnce({
      deliveries: [h.message, { ...h.message, receipt: 'second' }],
      rejected: [],
    });
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({
      kind: 'unavailable',
      reason: 'invalid_delivery',
    });
    expect(h.store.resolve).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it('distinguishes an empty receive from successful processing', async () => {
    const h = fixture();
    h.queue.receive.mockResolvedValueOnce({ deliveries: [], rejected: [] });
    expect(await createQueueOrchestrator(h.options).pollOnce()).toEqual({ kind: 'idle' });
    expect(h.store.resolve).not.toHaveBeenCalled();
    expect(h.queue.delete).not.toHaveBeenCalled();
  });

  it.each([
    { tenantId: 'untrusted' },
    { timeoutMs: 99 },
    { timeoutMs: 90_001 },
    { timeoutMs: Number.NaN },
    { topology: { ...topology, namespace: '../production' } },
    { topology: { ...topology, agentQueue: topology.orchestratorQueue } },
  ])('refuses invalid server configuration: %j', (wrong) => {
    const h = fixture();
    expect(() => createQueueOrchestrator({ ...h.options, ...wrong })).toThrow(
      'Invalid local queue orchestration configuration',
    );
    expect(h.calls).toEqual([]);
  });
});
