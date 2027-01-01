import type { Reference } from '@ctr/queue';
import type { QueuedReviewDelivery, WorkflowHandoffStore } from '@ctr/db';
import type { WorkflowHandoff } from '@ctr/queue';
import type { PlannerProcessResult } from '@ctr/planner';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function sameAttemptBinding(expected: WorkflowHandoff, attempt: WorkflowHandoff): boolean {
  return (
    attempt.referenceId === expected.referenceId &&
    attempt.tenantId === expected.tenantId &&
    attempt.runId === expected.runId &&
    attempt.snapshotId === expected.snapshotId &&
    attempt.headSha === expected.headSha &&
    attempt.contentHash === expected.contentHash &&
    attempt.repository === expected.repository &&
    attempt.pullNumber === expected.pullNumber &&
    attempt.workflowId === expected.workflowId &&
    attempt.inputDigest === expected.inputDigest &&
    attempt.namespace === expected.namespace &&
    attempt.orchestratorQueue === expected.orchestratorQueue &&
    attempt.agentQueue === expected.agentQueue
  );
}

export interface QueueConsumerPort {
  receive(
    options: { maxMessages: number; waitSeconds: number; visibilitySeconds: number },
    signal?: AbortSignal,
  ): Promise<{
    deliveries: Array<{ reference: Reference; receipt: string }>;
    rejected: Array<{ receipt?: string }>;
  }>;
  delete(receipt: string, signal?: AbortSignal): Promise<void>;
  changeVisibility(receipt: string, seconds: number, signal?: AbortSignal): Promise<void>;
}

export interface QueueAdmissionPort {
  admit(
    input: {
      app: 'review';
      repositoryId: string;
      pullNumber: number;
      expectedHeadSha: string;
    },
    signal?: AbortSignal,
  ): Promise<{
    tenantId: string;
    runId: string;
    snapshotId: string;
    headSha: string;
    contentHash: string;
    repository: string;
    pullNumber: number;
    replayed: boolean;
  }>;
}

export interface QueueTemporalPort {
  findStarted(
    handoff: WorkflowHandoff,
    signal?: AbortSignal,
  ): Promise<{ temporalRunId: string } | undefined>;
  requestCancellation(
    handoff: WorkflowHandoff,
    signal?: AbortSignal,
  ): Promise<'requested' | 'terminal'>;
  ensureStarted(handoff: WorkflowHandoff, signal?: AbortSignal): Promise<{ temporalRunId: string }>;
}

export interface QueueWorkflowTopology {
  readonly namespace: string;
  readonly orchestratorQueue: string;
  readonly agentQueue: string;
}

export type QueueOrchestrationResult =
  | { readonly kind: 'idle' }
  | { readonly kind: 'planner_handled' }
  | { readonly kind: 'draft_skipped' }
  | { readonly kind: 'draft_conversion_handled' }
  | { readonly kind: 'draft_held' }
  | { readonly kind: 'terminal_replay'; readonly runId: string; readonly workflowId: string }
  | {
      readonly kind: 'deferred';
      readonly reason:
        | 'ingress_confirmation_pending'
        | 'start_confirmation_pending'
        | 'draft_cancellation_pending';
    }
  | { readonly kind: 'cancelled_before_start'; readonly runId: string; readonly workflowId: string }
  | {
      readonly kind: 'handed_off';
      readonly runId: string;
      readonly workflowId: string;
      readonly temporalRunId: string;
      readonly replayed: boolean;
    }
  | {
      readonly kind: 'unavailable';
      readonly reason:
        | 'cancelled'
        | 'invalid_delivery'
        | 'unsupported_work'
        | 'handoff_failed'
        | 'acknowledgement_unknown';
    };

export interface QueueOrchestratorOptions {
  /** Fixed server/operator authority, never a field decoded from SQS. */
  readonly tenantId: string;
  readonly topology: QueueWorkflowTopology;
  readonly queue: QueueConsumerPort;
  readonly store: WorkflowHandoffStore;
  readonly admission: QueueAdmissionPort;
  readonly temporal: QueueTemporalPort;
  readonly timeoutMs?: number;
  /** Explicitly provisioned synthetic planner capability; absent by default. */
  readonly planner?: {
    process(referenceId: string, signal?: AbortSignal): Promise<PlannerProcessResult | undefined>;
  };
}

/**
 * Local reference consumer. Acknowledgement follows a committed review handoff,
 * a verified draft disposition, or an ackable synthetic planner result.
 */
export function createQueueOrchestrator(options: QueueOrchestratorOptions) {
  const tenantId = options.tenantId;
  const topology = Object.freeze({ ...options.topology });
  const timeoutMs = options.timeoutMs ?? 90_000;
  if (
    !UUID.test(tenantId) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 100 ||
    timeoutMs > 90_000 ||
    ![topology.namespace, topology.orchestratorQueue, topology.agentQueue].every(
      (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value),
    ) ||
    topology.orchestratorQueue === topology.agentQueue
  )
    throw new Error('Invalid local queue orchestration configuration');

  const queue = options.queue;
  const store = options.store;
  const admission = options.admission;
  const temporal = options.temporal;

  async function process(
    incoming: { reference: Reference; receipt: string },
    signal?: AbortSignal,
  ): Promise<QueueOrchestrationResult> {
    // Snapshot trusted queue-client output before the first await. A retained
    // caller object cannot retarget the receipt or reference while work runs.
    const version = incoming?.reference?.version;
    const referenceId = incoming?.reference?.id;
    const receipt = incoming?.receipt;
    if (
      version !== 1 ||
      typeof referenceId !== 'string' ||
      !UUID.test(referenceId) ||
      typeof receipt !== 'string' ||
      !receipt.length ||
      receipt.length > 2048 ||
      [...receipt].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      return { kind: 'unavailable', reason: 'invalid_delivery' };

    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    timer.unref();
    const active = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let acknowledging = false;
    const check = () => {
      if (active.aborted) throw new Error('Queue orchestration stopped');
    };

    try {
      check();
      const resolved = await store.resolve(referenceId, active);
      check();
      if (resolved.kind === 'unavailable') {
        if (resolved.reason === 'not_queued') {
          // SQS may expose an accepted send before ingress commits confirmation.
          // Keep this authoritative pending reference retryable without exiting
          // continuous consumption or treating it as completed/unsupported work.
          await queue.changeVisibility(receipt, 5, active);
          check();
          return { kind: 'deferred', reason: 'ingress_confirmation_pending' };
        }
        if (resolved.reason === 'unsupported_app' && options.planner) {
          const result = await options.planner.process(referenceId, active);
          check();
          if (result?.ackable === true && result.plannerWrites === false) {
            acknowledging = true;
            await queue.delete(receipt, active);
            check();
            return { kind: 'planner_handled' };
          }
        }
        // Unsupported planner/tenant work is deliberately not called complete.
        // One bounded backoff is followed by an unavailable health result; the
        // supported polling launcher stops instead of starving a shared queue.
        await queue.changeVisibility(receipt, 30, active);
        check();
        return { kind: 'unavailable', reason: 'unsupported_work' };
      }
      const delivery: QueuedReviewDelivery = Object.freeze({ ...resolved.delivery });
      if (
        delivery.tenantId !== tenantId ||
        delivery.referenceId !== referenceId ||
        delivery.app !== 'review'
      )
        throw new Error('Queue orchestration binding mismatch');

      if (resolved.kind === 'converted_to_draft') {
        const plan = await store.draftCancellationTargets(referenceId, topology, active);
        check();
        if (plan.kind === 'current') {
          // Prior heads of this PR can still have an in-flight workflow.
          // Check the entire selection before issuing the first request.
          const targets = plan.targets.map((target) => Object.freeze({ ...target }));
          if (
            targets.some(
              (target) =>
                target.tenantId !== tenantId ||
                target.pullNumber !== delivery.pullNumber ||
                target.namespace !== topology.namespace ||
                target.orchestratorQueue !== topology.orchestratorQueue ||
                target.agentQueue !== topology.agentQueue ||
                !(
                  target.state === 'starting' ||
                  (target.state === 'started' && target.temporalRunId)
                ),
            )
          )
            throw new Error('Draft cancellation binding mismatch');
          let pending = false;
          for (const target of targets) {
            let pinned = target;
            if (target.state === 'starting') {
              const found = await temporal.findStarted(target, active);
              check();
              if (!found) {
                pending = true;
                continue;
              }
              const confirmed = await store.confirmStarted(target, found.temporalRunId, active);
              check();
              if (
                confirmed.state !== 'started' ||
                confirmed.temporalRunId !== found.temporalRunId ||
                confirmed.workflowId !== target.workflowId ||
                confirmed.inputDigest !== target.inputDigest ||
                !confirmed.draftCancellation
              )
                throw new Error('Draft confirmation mismatch');
              if (confirmed.draftCancellation === 'terminal') continue;
              pinned = confirmed;
            }
            const result = await temporal.requestCancellation(pinned, active);
            check();
            if (result !== 'requested' && result !== 'terminal')
              throw new Error('Unknown cancellation result');
          }
          if (pending) {
            // A committed start attempt might already be running. Wait for
            // confirmation of its exact execution ID without starving polling.
            await queue.changeVisibility(receipt, 5, active);
            check();
            return { kind: 'deferred', reason: 'start_confirmation_pending' };
          }
        } else if (plan.kind !== 'superseded') throw new Error('Unknown draft disposition');
        acknowledging = true;
        await queue.delete(receipt, active);
        check();
        return { kind: 'draft_conversion_handled' };
      }

      if (resolved.kind === 'draft') {
        // Only this immutable delivery is skipped. A ready event for the same
        // head has its own reference and may still acquire a review.
        acknowledging = true;
        await queue.delete(receipt, active);
        check();
        return { kind: 'draft_skipped' };
      }

      let handoff = await store.find(referenceId, active);
      check();
      const replayed = handoff !== undefined;
      if (!handoff) {
        const acquired = await admission.admit(
          {
            app: 'review',
            repositoryId: delivery.repositoryId,
            pullNumber: delivery.pullNumber,
            expectedHeadSha: delivery.headSha,
          },
          active,
        );
        check();
        const captured = Object.freeze({
          tenantId: acquired.tenantId,
          runId: acquired.runId,
          snapshotId: acquired.snapshotId,
          headSha: acquired.headSha,
          contentHash: acquired.contentHash,
          repository: acquired.repository,
          pullNumber: acquired.pullNumber,
          replayed: acquired.replayed,
        });
        if (
          captured.tenantId !== tenantId ||
          captured.headSha !== delivery.headSha ||
          captured.pullNumber !== delivery.pullNumber
        )
          throw new Error('Queue orchestration admission mismatch');
        handoff = await store.prepare(delivery, captured, topology, active);
      }
      check();
      if (
        handoff.tenantId !== tenantId ||
        handoff.referenceId !== referenceId ||
        handoff.headSha !== delivery.headSha ||
        handoff.pullNumber !== delivery.pullNumber ||
        handoff.namespace !== topology.namespace ||
        handoff.orchestratorQueue !== topology.orchestratorQueue ||
        handoff.agentQueue !== topology.agentQueue
      )
        throw new Error('Queue orchestration handoff mismatch');
      if (handoff.state === 'cancelled') {
        // Only an explicit durable, irreversible pre-start cancellation is an
        // ackable terminal disposition. A process shutdown never creates it.
        acknowledging = true;
        await queue.delete(receipt, active);
        check();
        return {
          kind: 'cancelled_before_start',
          runId: handoff.runId,
          workflowId: handoff.workflowId,
        };
      }
      const expected = Object.freeze({ ...handoff });
      const rawAttempt = await store.markAttempted(expected, active);
      check();
      if (!rawAttempt || typeof rawAttempt !== 'object')
        throw new Error('Queue orchestration attempt mismatch');
      const attempt = Object.freeze({ ...rawAttempt });
      if (!sameAttemptBinding(expected, attempt))
        throw new Error('Queue orchestration attempt mismatch');
      if (attempt.state === 'prepared') {
        if (expected.state !== 'prepared' || attempt.confirmOnly !== undefined)
          throw new Error('Held handoff mismatch');
        acknowledging = true;
        await queue.delete(receipt, active);
        check();
        return { kind: 'draft_held' };
      }
      const validStarting =
        attempt.state === 'starting' &&
        (expected.state === 'prepared' || expected.state === 'starting') &&
        (attempt.confirmOnly === undefined || attempt.confirmOnly === true);
      const validStarted =
        attempt.state === 'started' &&
        (attempt.confirmOnly === undefined || attempt.confirmOnly === true) &&
        Boolean(attempt.temporalRunId) &&
        (expected.state !== 'started' ||
          expected.temporalRunId === undefined ||
          attempt.temporalRunId === expected.temporalRunId);
      if (!validStarting && !validStarted) throw new Error('Queue orchestration attempt mismatch');
      handoff = attempt;
      const started = attempt.confirmOnly
        ? await temporal.findStarted(handoff, active)
        : await temporal.ensureStarted(handoff, active);
      check();
      if (!started) {
        await queue.changeVisibility(receipt, 5, active);
        check();
        return { kind: 'deferred', reason: 'start_confirmation_pending' };
      }
      const confirmed = await store.confirmStarted(handoff, started.temporalRunId, active);
      check();
      if (
        confirmed.state !== 'started' ||
        confirmed.temporalRunId !== started.temporalRunId ||
        confirmed.inputDigest !== handoff.inputDigest ||
        confirmed.workflowId !== handoff.workflowId
      )
        throw new Error('Queue orchestration confirmation mismatch');
      if (confirmed.draftCancellation === 'pending') {
        await queue.changeVisibility(receipt, 5, active);
        check();
        return { kind: 'deferred', reason: 'draft_cancellation_pending' };
      }
      acknowledging = true;
      await queue.delete(receipt, active);
      check();
      if (confirmed.draftCancellation === 'terminal')
        return {
          kind: 'terminal_replay',
          runId: confirmed.runId,
          workflowId: confirmed.workflowId,
        };
      return {
        kind: 'handed_off',
        runId: confirmed.runId,
        workflowId: confirmed.workflowId,
        temporalRunId: started.temporalRunId,
        replayed,
      };
    } catch {
      // An abort after issuing DeleteMessage cannot establish whether the
      // receipt was consumed. Redelivery must use the committed disposition.
      if (acknowledging) return { kind: 'unavailable', reason: 'acknowledgement_unknown' };
      return {
        kind: 'unavailable',
        reason: active.aborted ? 'cancelled' : 'handoff_failed',
      };
    } finally {
      clearTimeout(timer);
      deadline.abort();
    }
  }

  return Object.freeze({
    process,
    async pollOnce(signal?: AbortSignal): Promise<QueueOrchestrationResult> {
      if (signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
      try {
        const received = await queue.receive(
          { maxMessages: 1, waitSeconds: 2, visibilitySeconds: 120 },
          signal,
        );
        if (signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
        if (received.rejected.length) {
          const receipt = received.rejected[0]?.receipt;
          if (receipt) await queue.changeVisibility(receipt, 30, signal);
          if (signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
          return { kind: 'unavailable', reason: 'invalid_delivery' };
        }
        if (!received.deliveries.length) return { kind: 'idle' };
        // The real client requested one. Refuse an unexpected batch instead of
        // leasing and silently losing accounting for additional messages.
        if (received.deliveries.length !== 1)
          return { kind: 'unavailable', reason: 'invalid_delivery' };
        return await process(received.deliveries[0]!, signal);
      } catch {
        return {
          kind: 'unavailable',
          reason: signal?.aborted ? 'cancelled' : 'handoff_failed',
        };
      }
    },
  });
}
