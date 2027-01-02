import { describe, expect, it, vi } from 'vitest';
import type { CapturedFeedbackSignal } from '@ctr/core';
import {
  recordDismissFeedback,
  type DismissEventIdentity,
  type DismissFeedbackDependencies,
  type PublishedFindingBinding,
} from '../src/dismiss-feedback-record.js';
import type { PermissionEvidence } from '../src/review-command-authorization.js';

const scope = {
  actorId: 11,
  repositoryId: 22,
  pullRequest: 33,
  head: 'a'.repeat(40),
};
const context = { verified: true as const, ...scope };
const binding: PublishedFindingBinding = {
  ...scope,
  findingId: 'finding-101',
  reviewRunId: 'run-202',
};
const event: DismissEventIdentity = {
  idempotencyKey: 'command:dismiss:comment-505:finding-101',
  occurredAt: '2026-12-30T17:00:00.000Z',
};
const reason = 'false positive private-dismiss-reason';
const input = `/review dismiss ${reason}`;

const unrelatedScope = {
  actorId: 44,
  repositoryId: 55,
  pullRequest: 66,
  head: 'd'.repeat(40),
};
const unrelatedContext = { verified: true as const, ...unrelatedScope };
const unrelatedBinding: PublishedFindingBinding = {
  ...unrelatedScope,
  findingId: 'finding-909',
  reviewRunId: 'run-808',
};
const unrelatedEvent: DismissEventIdentity = {
  idempotencyKey: 'command:dismiss:comment-909:finding-909',
  occurredAt: '2026-12-30T17:05:00.000Z',
};
const unrelatedReason = 'out of scope unrelated-private-reason';
const unrelatedInput = `/review dismiss ${unrelatedReason}`;

const expectedSignal: CapturedFeedbackSignal = {
  findingId: binding.findingId,
  reviewRunId: binding.reviewRunId,
  kind: 'dismiss',
  source: 'command',
  actorType: 'user',
  actorId: `github:${scope.actorId}`,
  reason,
  occurredAt: event.occurredAt,
  idempotencyKey: event.idempotencyKey,
};

const expectedUnrelatedSignal: CapturedFeedbackSignal = {
  findingId: unrelatedBinding.findingId,
  reviewRunId: unrelatedBinding.reviewRunId,
  kind: 'dismiss',
  source: 'command',
  actorType: 'user',
  actorId: `github:${unrelatedScope.actorId}`,
  reason: unrelatedReason,
  occurredAt: unrelatedEvent.occurredAt,
  idempotencyKey: unrelatedEvent.idempotencyKey,
};

type LookupRequest = Parameters<DismissFeedbackDependencies['lookup']>[0];
type AuditRecord = Parameters<DismissFeedbackDependencies['audit']>[0];

function permissionEvidence(
  targetScope: typeof scope,
  decision: PermissionEvidence['decision'],
): PermissionEvidence {
  return {
    ...targetScope,
    operation: 'dismiss',
    decision,
    permission: decision === 'allow' ? 'write' : 'read',
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createIdempotentRecorder() {
  const retained = new Map<string, CapturedFeedbackSignal>();
  const callHistory: CapturedFeedbackSignal[] = [];
  let newWrites = 0;
  let duplicateCalls = 0;
  let loseNextAckError: Error | null = null;

  const record = vi.fn(async (signal: CapturedFeedbackSignal) => {
    callHistory.push(signal);
    if (!retained.has(signal.idempotencyKey)) {
      retained.set(signal.idempotencyKey, { ...signal });
      newWrites += 1;
    } else {
      duplicateCalls += 1;
    }
    if (loseNextAckError) {
      const error = loseNextAckError;
      loseNextAckError = null;
      throw error;
    }
  });

  return {
    record,
    retained,
    callHistory,
    get newWrites() {
      return newWrites;
    },
    get duplicateCalls() {
      return duplicateCalls;
    },
    loseNextAck(error: Error) {
      loseNextAckError = error;
    },
  };
}

function expectNoReason(value: unknown, secretReason = reason) {
  expect(JSON.stringify(value)).not.toContain(secretReason);
}

describe('recordDismissFeedback commit, lost ack, retry and permission changes', () => {
  it('rechecks permission on retry after commit with lost ack, skips writes during denial, and keeps one original signal', async () => {
    const recorder = createIdempotentRecorder();
    const auditLog: AuditRecord[] = [];
    const lookupLog: Array<typeof scope & { operation: string }> = [];
    let currentDecision: PermissionEvidence['decision'] = 'allow';

    const deps = {
      lookup: vi.fn(async (request: LookupRequest) => {
        lookupLog.push(request);
        return permissionEvidence(
          {
            actorId: request.actorId,
            repositoryId: request.repositoryId,
            pullRequest: request.pullRequest,
            head: request.head,
          },
          currentDecision,
        );
      }),
      audit: vi.fn(async (record: AuditRecord) => {
        auditLog.push(record);
      }),
      record: recorder.record,
    };

    // 1. Initial call commits the signal in the local recorder and loses the acknowledgment.
    recorder.loseNextAck(new Error(`lost ack after commit: ${reason}`));
    const firstResult = await recordDismissFeedback(input, context, binding, event, deps);

    expect(firstResult).toEqual({ status: 'unavailable' });
    expectNoReason(firstResult);
    expect(recorder.newWrites).toBe(1);
    expect(recorder.duplicateCalls).toBe(0);
    expect(recorder.retained.size).toBe(1);
    const originalSignal = recorder.retained.get(event.idempotencyKey);
    expect(originalSignal).toEqual(expectedSignal);

    // 2. Permission is revoked; retry must perform a fresh check, audit denial, and not write.
    currentDecision = 'deny';
    const revokedResult = await recordDismissFeedback(input, context, binding, event, deps);

    expect(revokedResult).toEqual({ status: 'denied' });
    expectNoReason(revokedResult);
    expect(recorder.record).toHaveBeenCalledTimes(1);
    expect(recorder.newWrites).toBe(1);
    expect(recorder.duplicateCalls).toBe(0);
    expect(recorder.retained.size).toBe(1);
    expect(recorder.retained.get(event.idempotencyKey)).toBe(originalSignal);

    // 3. Permission returns; retry rechecks permission, audits allow, and replays idempotently.
    currentDecision = 'allow';
    const recoveredResult = await recordDismissFeedback(input, context, binding, event, deps);

    expect(recoveredResult).toEqual({ status: 'recorded', signal: expectedSignal });
    expect(recorder.record).toHaveBeenCalledTimes(2);
    expect(recorder.newWrites).toBe(1);
    expect(recorder.duplicateCalls).toBe(1);
    expect(recorder.retained.size).toBe(1);
    expect(recorder.retained.get(event.idempotencyKey)).toBe(originalSignal);
    expect(recorder.retained.get(event.idempotencyKey)).toEqual({
      ...expectedSignal,
      reason,
      actorId: `github:${scope.actorId}`,
      findingId: binding.findingId,
      reviewRunId: binding.reviewRunId,
    });

    // Fresh permission lookups with the exact scope and head on every attempt.
    expect(lookupLog).toEqual([
      { ...scope, operation: 'dismiss' },
      { ...scope, operation: 'dismiss' },
      { ...scope, operation: 'dismiss' },
    ]);

    // Audit records exact outcomes without leaking reason or scope.
    expect(auditLog).toEqual([
      { operation: 'dismiss', outcome: 'allowed' },
      { operation: 'dismiss', outcome: 'denied' },
      { operation: 'dismiss', outcome: 'allowed' },
    ]);
    expectNoReason(auditLog);
  });

  it('keeps one original signal across two overlapping retries finishing audit in reverse order and isolates an unrelated event', async () => {
    const recorder = createIdempotentRecorder();
    const auditLog: AuditRecord[] = [];
    const lookupLog: Array<typeof scope & { operation: string }> = [];
    const retryAuditGates = [deferred(), deferred()];
    let retryAuditIndex = 0;

    const deps = {
      lookup: vi.fn(async (request: LookupRequest) => {
        lookupLog.push(request);
        return permissionEvidence(
          {
            actorId: request.actorId,
            repositoryId: request.repositoryId,
            pullRequest: request.pullRequest,
            head: request.head,
          },
          'allow',
        );
      }),
      audit: vi.fn(async (record: AuditRecord) => {
        auditLog.push(record);
        // Gate only the two overlapping retries (attempts 2 and 3 for the original event).
        if (lookupLog.length === 2 || lookupLog.length === 3) {
          const gate = retryAuditGates[retryAuditIndex++]!;
          await gate.promise;
        }
      }),
      record: recorder.record,
    };

    // Initial commit loses its acknowledgment.
    recorder.loseNextAck(new Error(`lost ack: ${reason}`));
    const initial = await recordDismissFeedback(input, context, binding, event, deps);
    expect(initial).toEqual({ status: 'unavailable' });
    expectNoReason(initial);
    const originalSignal = recorder.retained.get(event.idempotencyKey);
    expect(originalSignal).toEqual(expectedSignal);
    expect(recorder.newWrites).toBe(1);

    // Start two overlapping retries of the exact same event.
    const completionOrder: string[] = [];
    const retryA = recordDismissFeedback(input, context, binding, event, deps).then((res) => {
      completionOrder.push('retryA');
      return res;
    });
    const retryB = recordDismissFeedback(input, context, binding, event, deps).then((res) => {
      completionOrder.push('retryB');
      return res;
    });

    await vi.waitFor(() => expect(deps.audit).toHaveBeenCalledTimes(3));
    // Neither overlapping retry may call record before its own audit promise resolves.
    expect(recorder.record).toHaveBeenCalledTimes(1);

    // While both retries are suspended at audit, process an unrelated event completely.
    const unrelatedResult = await recordDismissFeedback(
      unrelatedInput,
      unrelatedContext,
      unrelatedBinding,
      unrelatedEvent,
      deps,
    );
    expect(unrelatedResult).toEqual({ status: 'recorded', signal: expectedUnrelatedSignal });
    expect(recorder.newWrites).toBe(2);
    expect(recorder.record).toHaveBeenCalledTimes(2);

    // Resolve the second retry's audit before the first retry's audit.
    retryAuditGates[1]!.resolve();
    const resB = await retryB;
    expect(resB).toEqual({ status: 'recorded', signal: expectedSignal });
    expect(recorder.record).toHaveBeenCalledTimes(3);

    retryAuditGates[0]!.resolve();
    const resA = await retryA;
    expect(resA).toEqual({ status: 'recorded', signal: expectedSignal });
    expect(recorder.record).toHaveBeenCalledTimes(4);

    // Reverse audit completion order is preserved.
    expect(completionOrder).toEqual(['retryB', 'retryA']);

    // Original event stays strictly single-copy and unmodified; unrelated event is isolated.
    expect(recorder.retained.size).toBe(2);
    expect(recorder.newWrites).toBe(2);
    expect(recorder.duplicateCalls).toBe(2);
    expect(recorder.retained.get(event.idempotencyKey)).toBe(originalSignal);
    expect(recorder.retained.get(event.idempotencyKey)).toEqual(expectedSignal);
    expect(recorder.retained.get(unrelatedEvent.idempotencyKey)).toEqual(expectedUnrelatedSignal);

    // Every attempt performed a fresh permission lookup matching its own scope and head.
    expect(lookupLog).toEqual([
      { ...scope, operation: 'dismiss' },
      { ...scope, operation: 'dismiss' },
      { ...scope, operation: 'dismiss' },
      { ...unrelatedScope, operation: 'dismiss' },
    ]);

    // All four attempts emitted allowed audit records without reason or scope.
    expect(auditLog).toEqual([
      { operation: 'dismiss', outcome: 'allowed' },
      { operation: 'dismiss', outcome: 'allowed' },
      { operation: 'dismiss', outcome: 'allowed' },
      { operation: 'dismiss', outcome: 'allowed' },
    ]);
    expectNoReason(auditLog, reason);
    expectNoReason(auditLog, unrelatedReason);
  });

  it('withholds reason on failure when an overlapping retry is denied while another is allowed in reverse audit order', async () => {
    const recorder = createIdempotentRecorder();
    const auditLog: AuditRecord[] = [];
    const lookupOrder: PermissionEvidence['decision'][] = ['allow', 'deny', 'allow'];
    let lookupIndex = 0;
    const retryGates = [deferred(), deferred()];
    let gateIndex = 0;

    const deps = {
      lookup: vi.fn(async (request: LookupRequest) => {
        const decision = lookupOrder[lookupIndex++]!;
        return permissionEvidence(
          {
            actorId: request.actorId,
            repositoryId: request.repositoryId,
            pullRequest: request.pullRequest,
            head: request.head,
          },
          decision,
        );
      }),
      audit: vi.fn(async (record: AuditRecord) => {
        auditLog.push(record);
        if (lookupIndex >= 2) {
          await retryGates[gateIndex++]!.promise;
        }
      }),
      record: recorder.record,
    };

    // Initial commit loses acknowledgment.
    recorder.loseNextAck(new Error(`ack dropped: ${reason}`));
    const initial = await recordDismissFeedback(input, context, binding, event, deps);
    expect(initial).toEqual({ status: 'unavailable' });
    expectNoReason(initial);
    const originalSignal = recorder.retained.get(event.idempotencyKey);

    const completionOrder: string[] = [];
    const deniedRetry = recordDismissFeedback(input, context, binding, event, deps).then((res) => {
      completionOrder.push('deniedRetry');
      return res;
    });
    const allowedRetry = recordDismissFeedback(input, context, binding, event, deps).then((res) => {
      completionOrder.push('allowedRetry');
      return res;
    });

    await vi.waitFor(() => expect(deps.audit).toHaveBeenCalledTimes(3));
    expect(recorder.record).toHaveBeenCalledTimes(1);

    // Finish the allowed retry's audit first, then the denied retry's audit.
    retryGates[1]!.resolve();
    const allowedResult = await allowedRetry;
    expect(allowedResult).toEqual({ status: 'recorded', signal: expectedSignal });
    expect(recorder.record).toHaveBeenCalledTimes(2);
    expect(recorder.newWrites).toBe(1);
    expect(recorder.duplicateCalls).toBe(1);

    retryGates[0]!.resolve();
    const deniedResult = await deniedRetry;
    expect(deniedResult).toEqual({ status: 'denied' });
    expectNoReason(deniedResult);
    expect(recorder.record).toHaveBeenCalledTimes(2);

    expect(completionOrder).toEqual(['allowedRetry', 'deniedRetry']);
    expect(recorder.retained.size).toBe(1);
    expect(recorder.retained.get(event.idempotencyKey)).toBe(originalSignal);
    expect(auditLog).toEqual([
      { operation: 'dismiss', outcome: 'allowed' },
      { operation: 'dismiss', outcome: 'denied' },
      { operation: 'dismiss', outcome: 'allowed' },
    ]);
    expectNoReason(auditLog);
  });
});
