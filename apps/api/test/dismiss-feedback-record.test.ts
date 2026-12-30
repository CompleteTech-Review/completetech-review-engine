import { describe, expect, it, vi } from 'vitest';
import { REVIEW_COMMAND_HELP, type CapturedFeedbackSignal } from '@ctr/core';
import {
  recordDismissFeedback,
  type DismissEventIdentity,
  type PublishedFindingBinding,
} from '../src/dismiss-feedback-record.js';
import type { PermissionEvidence } from '../src/review-command-authorization.js';

const scope = { actorId: 11, repositoryId: 22, pullRequest: 33, head: 'a'.repeat(40) };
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

const evidence = (
  operation: PermissionEvidence['operation'],
  overrides: Partial<PermissionEvidence> = {},
): PermissionEvidence => ({
  ...scope,
  operation,
  decision: 'allow',
  permission: 'write',
  ...overrides,
});

function createDeps(value: PermissionEvidence | null = evidence('dismiss')) {
  return {
    lookup: vi.fn(async () => value),
    audit: vi.fn(async () => {}),
    record: vi.fn(async (_signal: CapturedFeedbackSignal) => {}),
  };
}

function expectNoReason(value: unknown) {
  expect(JSON.stringify(value)).not.toContain(reason);
}

describe('recordDismissFeedback', () => {
  it('records one attributed command dismissal with the parsed reason after audit', async () => {
    let releaseAudit!: () => void;
    const auditAck = new Promise<void>((resolve) => {
      releaseAudit = resolve;
    });
    const deps = createDeps(evidence('dismiss'));
    deps.audit.mockImplementationOnce(async () => auditAck);

    let finished = false;
    const pending = recordDismissFeedback(input, context, binding, event, deps).then((result) => {
      finished = true;
      return result;
    });

    await vi.waitFor(() => expect(deps.audit).toHaveBeenCalledTimes(1));
    expect(deps.record).not.toHaveBeenCalled();
    expect(finished).toBe(false);
    expectNoReason(deps.audit.mock.calls);

    releaseAudit();
    const result = await pending;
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

    expect(result).toEqual({ status: 'recorded', signal: expectedSignal });
    expect(deps.lookup).toHaveBeenCalledTimes(1);
    expect(deps.lookup).toHaveBeenCalledWith({ ...scope, operation: 'dismiss' });
    expect(deps.audit).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'dismiss', outcome: 'allowed' });
    expect(deps.record).toHaveBeenCalledTimes(1);
    expect(deps.record).toHaveBeenCalledWith(expectedSignal);
    expect(deps.audit.mock.invocationCallOrder[0]).toBeLessThan(
      deps.record.mock.invocationCallOrder[0]!,
    );
  });

  it('replays idempotently with a local sink keyed by idempotencyKey', async () => {
    const store = new Map<string, CapturedFeedbackSignal>();
    const deps = {
      lookup: vi.fn(async () => evidence('dismiss')),
      audit: vi.fn(async () => {}),
      record: vi.fn(async (signal: CapturedFeedbackSignal) => {
        if (!store.has(signal.idempotencyKey)) {
          store.set(signal.idempotencyKey, signal);
        }
      }),
    };

    const first = await recordDismissFeedback(input, context, binding, event, deps);
    const second = await recordDismissFeedback(input, context, binding, event, deps);

    expect(first).toEqual(second);
    expect(first.status).toBe('recorded');
    expect(deps.record).toHaveBeenCalledTimes(2);
    expect(deps.record.mock.calls[0]![0]).toEqual(deps.record.mock.calls[1]![0]);
    expect(store.size).toBe(1);
    expect(store.get(event.idempotencyKey)?.reason).toBe(reason);
  });

  it('denies a dismiss grant for the wrong head without recording', async () => {
    const deps = createDeps(evidence('dismiss', { head: 'b'.repeat(40) }));

    const result = await recordDismissFeedback(input, context, binding, event, deps);
    expect(result).toEqual({ status: 'denied' });
    expectNoReason(result);
    expect(deps.lookup).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'dismiss', outcome: 'denied' });
    expectNoReason(deps.audit.mock.calls);
    expect(deps.record).not.toHaveBeenCalled();
  });

  it.each(['actorId', 'repositoryId', 'pullRequest', 'head'] as const)(
    'denies a finding binding with mismatched %s without lookup, audit or recording',
    async (field) => {
      const deps = createDeps(evidence('dismiss'));
      const mismatched: PublishedFindingBinding = {
        ...binding,
        [field]: field === 'head' ? 'c'.repeat(40) : 999,
      };

      const result = await recordDismissFeedback(input, context, mismatched, event, deps);
      expect(result).toEqual({ status: 'denied' });
      expectNoReason(result);
      expect(deps.lookup).not.toHaveBeenCalled();
      expect(deps.audit).not.toHaveBeenCalled();
      expect(deps.record).not.toHaveBeenCalled();
    },
  );

  it.each(['review', 'override'] as const)(
    'denies a %s grant for a dismiss command without recording',
    async (operation) => {
      const deps = createDeps(evidence(operation));

      const result = await recordDismissFeedback(input, context, binding, event, deps);
      expect(result).toEqual({ status: 'denied' });
      expectNoReason(result);
      expect(deps.audit).toHaveBeenCalledWith({ operation: 'dismiss', outcome: 'denied' });
      expectNoReason(deps.audit.mock.calls);
      expect(deps.record).not.toHaveBeenCalled();
    },
  );

  it('denies an explicit deny decision for dismiss without recording', async () => {
    const deps = createDeps(evidence('dismiss', { decision: 'deny' }));

    const result = await recordDismissFeedback(input, context, binding, event, deps);
    expect(result).toEqual({ status: 'denied' });
    expect(deps.record).not.toHaveBeenCalled();
    expectNoReason(deps.audit.mock.calls);
  });

  it.each([
    ['/review', 'review'],
    ['/review full', 'full'],
    [`/review override ${reason}`, 'override'],
  ] as const)('never records a non-dismiss command %s even when granted', async (cmd, op) => {
    const deps = createDeps(evidence(op));

    const result = await recordDismissFeedback(cmd, context, binding, event, deps);
    expect(result).toEqual({ status: 'denied' });
    expectNoReason(result);
    expectNoReason(deps.audit.mock.calls);
    expect(deps.record).not.toHaveBeenCalled();
  });

  it('denies an unverified context without lookup or recording', async () => {
    const deps = createDeps(evidence('dismiss'));

    const result = await recordDismissFeedback(
      input,
      { ...context, verified: false },
      binding,
      event,
      deps,
    );
    expect(result).toEqual({ status: 'denied' });
    expect(deps.lookup).not.toHaveBeenCalled();
    expect(deps.record).not.toHaveBeenCalled();
    expectNoReason(deps.audit.mock.calls);
  });

  it.each(['/review dismiss', '/review dismiss   '])(
    'returns constant help for missing reason (%s) without lookup or recording',
    async (badInput) => {
      const deps = createDeps(evidence('dismiss'));

      const result = await recordDismissFeedback(badInput, context, binding, event, deps);
      expect(result).toEqual({ status: 'help', help: REVIEW_COMMAND_HELP });
      expect(deps.lookup).not.toHaveBeenCalled();
      expect(deps.audit).toHaveBeenCalledWith({
        operation: 'unrecognized',
        outcome: 'unrecognized',
      });
      expect(deps.record).not.toHaveBeenCalled();
    },
  );

  it('withholds recording and reason when audit fails', async () => {
    const deps = createDeps(evidence('dismiss'));
    deps.audit.mockRejectedValueOnce(new Error(reason));

    const result = await recordDismissFeedback(input, context, binding, event, deps);
    expect(result).toEqual({ status: 'unavailable' });
    expectNoReason(result);
    expectNoReason(deps.audit.mock.calls);
    expect(deps.record).not.toHaveBeenCalled();
  });

  it('returns unavailable and leaks no reason when recording fails', async () => {
    const deps = createDeps(evidence('dismiss'));
    deps.record.mockRejectedValueOnce(new Error(`sink failed: ${reason}`));

    const result = await recordDismissFeedback(input, context, binding, event, deps);
    expect(result).toEqual({ status: 'unavailable' });
    expectNoReason(result);
    expectNoReason(deps.audit.mock.calls);
    expect(deps.record).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['empty findingId', { findingId: '' }, event],
    ['empty reviewRunId', { reviewRunId: '' }, event],
    ['invalid occurredAt', {}, { occurredAt: 'not-a-timestamp' }],
    ['empty idempotencyKey', {}, { idempotencyKey: '' }],
  ] as const)(
    'rejects invalid complete signal (%s) before recording without leaking reason',
    async (_label, bindingOverride, eventOverride) => {
      const deps = createDeps(evidence('dismiss'));

      const result = await recordDismissFeedback(
        input,
        context,
        { ...binding, ...bindingOverride },
        { ...event, ...eventOverride },
        deps,
      );
      expect(result).toEqual({ status: 'invalid_signal' });
      expectNoReason(result);
      expectNoReason(deps.audit.mock.calls);
      expect(deps.record).not.toHaveBeenCalled();
    },
  );

  it('snapshots binding and event before awaiting external ports', async () => {
    let releaseLookup!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const mutableBinding = { ...binding };
    const mutableEvent = { ...event };
    const deps = createDeps(evidence('dismiss'));
    deps.lookup.mockImplementationOnce(async () => {
      await lookupGate;
      return evidence('dismiss');
    });

    const pending = recordDismissFeedback(input, context, mutableBinding, mutableEvent, deps);
    mutableBinding.findingId = 'finding-mutated';
    mutableBinding.reviewRunId = 'run-mutated';
    mutableEvent.idempotencyKey = 'mutated-key';
    mutableEvent.occurredAt = '2025-01-01T00:00:00.000Z';
    releaseLookup();

    const result = await pending;
    expect(result).toEqual({
      status: 'recorded',
      signal: {
        findingId: binding.findingId,
        reviewRunId: binding.reviewRunId,
        kind: 'dismiss',
        source: 'command',
        actorType: 'user',
        actorId: `github:${scope.actorId}`,
        reason,
        occurredAt: event.occurredAt,
        idempotencyKey: event.idempotencyKey,
      },
    });
  });
});
