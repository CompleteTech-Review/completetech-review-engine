import { describe, expect, it, vi } from 'vitest';
import type { App } from '@ctr/github-app';
import {
  resolveDeliveryAttempt,
  type DeliveryAttemptConfirmation,
} from '../src/delivery-attempt-resolution.js';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import { decideDeliveryRedrive } from '../src/delivery-redrive-policy.js';
import type { DeliveryHistory } from '../src/delivery-sweep.js';

function createRecordingStore(seed: Partial<Record<App, Map<number, DeliveryHistory>>> = {}) {
  const histories: Record<App, Map<number, DeliveryHistory>> = {
    review: seed.review ?? new Map(),
    planner: seed.planner ?? new Map(),
  };
  const events: string[] = [];
  const locks = new Map<string, Promise<void>>();

  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, deliveryId, operation) {
      const key = `${app}:${deliveryId}`;
      const previous = locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => (release = resolve));
      locks.set(key, current);
      await previous;
      try {
        return await operation({
          readHistory: async () => {
            const history = histories[app].get(deliveryId);
            return history
              ? {
                  attempts: history.attempts.map((attempt) => ({ ...attempt })),
                  unresolvedRequestIds: [...history.unresolvedRequestIds],
                }
              : null;
          },
          recordUnresolvedRequest: async (requestId) => {
            const history = histories[app].get(deliveryId);
            if (!history) throw new Error('missing history');
            events.push(`claim:${app}:${deliveryId}:${requestId}`);
            histories[app].set(deliveryId, {
              attempts: history.attempts.map((attempt) => ({ ...attempt })),
              unresolvedRequestIds: [...history.unresolvedRequestIds, requestId],
            });
          },
        });
      } finally {
        release();
        if (locks.get(key) === current) locks.delete(key);
      }
    },
  };

  async function confirmUnderLock(
    app: App,
    deliveryId: number,
    confirmation: DeliveryAttemptConfirmation,
    now: number,
  ): Promise<DeliveryHistory> {
    return store.withDeliveryLock(app, deliveryId, async (tx) => {
      const current = await tx.readHistory();
      if (!current) throw new Error('missing history');
      const next = resolveDeliveryAttempt({
        app,
        deliveryId,
        history: current,
        confirmation,
        now,
      });
      events.push(
        `resolve:${app}:${deliveryId}:${confirmation.requestId}:${confirmation.attempt.attemptId}`,
      );
      histories[app].set(deliveryId, next);
      return next;
    });
  }

  return { store, histories, events, confirmUnderLock };
}

function setupLifecycle(initial: DeliveryHistory, baseDelayMs = 100, maxDelayMs = 400) {
  let currentNow = 1_100;
  let nextRequestNumber = 0;
  const { store, histories, events, confirmUnderLock } = createRecordingStore({
    review: new Map([[42, initial]]),
    planner: new Map([
      [
        42,
        {
          attempts: [{ attemptId: 'p-1', completedAt: 1_000, outcome: 'failed' }],
          unresolvedRequestIds: [],
        },
      ],
    ]),
  });
  const sender: DeliveryRequestSender = {
    send: vi.fn(async (app, deliveryId, requestId) => {
      events.push(`send:${app}:${deliveryId}:${requestId}`);
      return 'acknowledged' as const;
    }),
  };
  const claimAndRedrive = createClaimAndRedrive({
    store,
    sender,
    clock: () => currentNow,
    baseDelayMs,
    maxDelayMs,
    createRequestId: () => `request-${++nextRequestNumber}`,
  });

  return {
    histories,
    events,
    sender,
    claimAndRedrive,
    confirmUnderLock,
    setNow: (value: number) => {
      currentNow = value;
    },
    getNow: () => currentNow,
  };
}

describe('delivery attempt resolution', () => {
  it('leaves a claimed request unresolved on submission acknowledgment alone', async () => {
    const initial: DeliveryHistory = {
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    };
    const s = setupLifecycle(initial);

    expect(await s.claimAndRedrive('review', 42)).toBe('accepted');
    expect(s.sender.send).toHaveBeenCalledWith('review', 42, 'request-1');

    const afterClaim = s.histories.review.get(42)!;
    expect(afterClaim).toEqual({
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: ['request-1'],
    });
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: 42,
        ...afterClaim,
        now: 10_000,
        baseDelayMs: 100,
        maxDelayMs: 400,
      }),
    ).toMatchObject({ kind: 'unresolved', failureCount: 1, alert: false });

    expect(await s.claimAndRedrive('review', 42)).toBe('unavailable');
    expect(s.sender.send).toHaveBeenCalledTimes(1);
  });

  it('rejects acknowledgment-shaped or non-confirmed outcomes without mutating history', () => {
    const history: DeliveryHistory = {
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: ['request-1'],
    };
    const snapshot = structuredClone(history);

    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: 42,
        history,
        confirmation: {
          app: 'review',
          deliveryId: 42,
          requestId: 'request-1',
          attempt: {
            attemptId: 'request-1',
            completedAt: 1_200,
            outcome: 'acknowledged' as 'succeeded',
          },
        },
        now: 1_500,
      }),
    ).toThrow(/attempt/i);
    expect(history).toEqual(snapshot);
  });

  it('resolves only the matching pending request and preserves unrelated requests and prior attempts', () => {
    const history: DeliveryHistory = {
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: ['request-1', 'request-2'],
    };
    const snapshot = structuredClone(history);

    const next = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: 42,
      history,
      confirmation: {
        app: 'review',
        deliveryId: 42,
        requestId: 'request-1',
        attempt: { attemptId: 'attempt-2', completedAt: 1_200, outcome: 'failed' },
      },
      now: 1_500,
    });

    expect(next).toEqual({
      attempts: [
        { attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'attempt-2', completedAt: 1_200, outcome: 'failed' },
      ],
      unresolvedRequestIds: ['request-2'],
    });
    expect(history).toEqual(snapshot);
    expect(next.attempts).not.toBe(history.attempts);
    expect(next.unresolvedRequestIds).not.toBe(history.unresolvedRequestIds);

    // Unrelated pending request still blocks retry.
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: 42,
        ...next,
        now: 10_000,
        baseDelayMs: 100,
        maxDelayMs: 400,
      }),
    ).toMatchObject({ kind: 'unresolved', failureCount: 2, alert: false });
  });

  it('handles duplicate identical confirmation idempotently', () => {
    const history: DeliveryHistory = {
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: ['request-1', 'request-other'],
    };
    const confirmation: DeliveryAttemptConfirmation = {
      app: 'review',
      deliveryId: 42,
      requestId: 'request-1',
      attempt: { attemptId: 'request-1', completedAt: 1_200, outcome: 'failed' },
    };

    const first = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: 42,
      history,
      confirmation,
      now: 1_500,
    });
    const firstSnapshot = structuredClone(first);

    const second = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: 42,
      history: first,
      confirmation,
      now: 1_500,
    });

    expect(second).toEqual(firstSnapshot);
    expect(second.attempts).toHaveLength(2);
    expect(second.unresolvedRequestIds).toEqual(['request-other']);
    expect(first).toEqual(firstSnapshot);
  });

  it('settles a stale pending request when the same attemptId was already recorded identically', () => {
    const history: DeliveryHistory = {
      attempts: [
        { attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'request-1', completedAt: 1_200, outcome: 'failed' },
      ],
      unresolvedRequestIds: ['request-1', 'request-2'],
    };

    const next = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: 42,
      history,
      confirmation: {
        app: 'review',
        deliveryId: 42,
        requestId: 'request-1',
        attempt: { attemptId: 'request-1', completedAt: 1_200, outcome: 'failed' },
      },
      now: 1_500,
    });

    expect(next).toEqual({
      attempts: [
        { attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'request-1', completedAt: 1_200, outcome: 'failed' },
      ],
      unresolvedRequestIds: ['request-2'],
    });
  });

  it('rejects a wrong app or delivery ID without mutating either delivery', async () => {
    const initial: DeliveryHistory = {
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: ['request-1'],
    };
    const s = setupLifecycle(initial);
    const reviewBefore = structuredClone(s.histories.review.get(42));
    const plannerBefore = structuredClone(s.histories.planner.get(42));

    await expect(
      s.confirmUnderLock(
        'review',
        42,
        {
          app: 'planner',
          deliveryId: 42,
          requestId: 'request-1',
          attempt: { attemptId: 'request-1', completedAt: 1_200, outcome: 'succeeded' },
        },
        1_500,
      ),
    ).rejects.toThrow(/scope/i);

    await expect(
      s.confirmUnderLock(
        'review',
        42,
        {
          app: 'review',
          deliveryId: 43,
          requestId: 'request-1',
          attempt: { attemptId: 'request-1', completedAt: 1_200, outcome: 'succeeded' },
        },
        1_500,
      ),
    ).rejects.toThrow(/scope/i);

    expect(s.histories.review.get(42)).toEqual(reviewBefore);
    expect(s.histories.planner.get(42)).toEqual(plannerBefore);
    expect(s.events).toEqual([]);
  });

  it('rejects conflicting evidence, unknown requests, prior attempt reuse, and invalid input without mutation', () => {
    const history: DeliveryHistory = {
      attempts: [
        { attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'attempt-resolved', completedAt: 1_100, outcome: 'failed' },
      ],
      unresolvedRequestIds: ['request-1'],
    };
    const snapshot = structuredClone(history);

    // Conflicting outcome for an already recorded attempt.
    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: 42,
        history,
        confirmation: {
          app: 'review',
          deliveryId: 42,
          requestId: 'request-resolved',
          attempt: { attemptId: 'attempt-resolved', completedAt: 1_100, outcome: 'succeeded' },
        },
        now: 1_500,
      }),
    ).toThrow(/conflicting/i);

    // Conflicting timestamp for an already recorded attempt.
    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: 42,
        history,
        confirmation: {
          app: 'review',
          deliveryId: 42,
          requestId: 'request-resolved',
          attempt: { attemptId: 'attempt-resolved', completedAt: 1_150, outcome: 'failed' },
        },
        now: 1_500,
      }),
    ).toThrow(/conflicting/i);

    // Reusing an unrelated prior attempt ID to clear a different pending request.
    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: 42,
        history,
        confirmation: {
          app: 'review',
          deliveryId: 42,
          requestId: 'request-1',
          attempt: { attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' },
        },
        now: 1_500,
      }),
    ).toThrow(/already recorded/i);

    // Unknown pending request.
    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: 42,
        history,
        confirmation: {
          app: 'review',
          deliveryId: 42,
          requestId: 'request-missing',
          attempt: { attemptId: 'request-missing', completedAt: 1_200, outcome: 'failed' },
        },
        now: 1_500,
      }),
    ).toThrow(/unresolved/i);

    // Future completion time.
    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: 42,
        history,
        confirmation: {
          app: 'review',
          deliveryId: 42,
          requestId: 'request-1',
          attempt: { attemptId: 'request-1', completedAt: 2_000, outcome: 'failed' },
        },
        now: 1_500,
      }),
    ).toThrow(/attempt/i);

    // Whitespace in requestId.
    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: 42,
        history,
        confirmation: {
          app: 'review',
          deliveryId: 42,
          requestId: ' request-1 ',
          attempt: { attemptId: 'request-1', completedAt: 1_200, outcome: 'failed' },
        },
        now: 1_500,
      }),
    ).toThrow(/request/i);

    expect(history).toEqual(snapshot);
  });

  it('progresses through the third confirmed failure with alert and ends on a later success', async () => {
    const initial: DeliveryHistory = {
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    };
    const s = setupLifecycle(initial, 100, 400);

    // Claim 1 at t=1100 (delay 100 after attempt-1 at 1000).
    expect(await s.claimAndRedrive('review', 42)).toBe('accepted');

    // Confirm failure #2 at t=1200.
    s.setNow(1_200);
    const afterSecond = await s.confirmUnderLock(
      'review',
      42,
      {
        app: 'review',
        deliveryId: 42,
        requestId: 'request-1',
        attempt: { attemptId: 'request-1', completedAt: 1_200, outcome: 'failed' },
      },
      s.getNow(),
    );
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: 42,
        ...afterSecond,
        now: 1_399,
        baseDelayMs: 100,
        maxDelayMs: 400,
      }),
    ).toEqual({
      app: 'review',
      deliveryId: 42,
      kind: 'wait',
      failureCount: 2,
      alert: false,
      retryAt: 1_400,
    });

    // Claim 2 at t=1400 (delay 200 after failure #2 at 1200).
    s.setNow(1_400);
    expect(await s.claimAndRedrive('review', 42)).toBe('accepted');

    // Confirm failure #3 at t=1500 -> alert becomes true, backoff doubles to 400.
    s.setNow(1_500);
    const afterThird = await s.confirmUnderLock(
      'review',
      42,
      {
        app: 'review',
        deliveryId: 42,
        requestId: 'request-2',
        attempt: { attemptId: 'request-2', completedAt: 1_500, outcome: 'failed' },
      },
      s.getNow(),
    );
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: 42,
        ...afterThird,
        now: 1_899,
        baseDelayMs: 100,
        maxDelayMs: 400,
      }),
    ).toEqual({
      app: 'review',
      deliveryId: 42,
      kind: 'wait',
      failureCount: 3,
      alert: true,
      retryAt: 1_900,
    });

    // Claim 3 at t=1900 (delay 400 after failure #3 at 1500).
    s.setNow(1_900);
    expect(await s.claimAndRedrive('review', 42)).toBe('accepted');

    // Confirm later success at t=2000.
    s.setNow(2_000);
    const afterSuccess = await s.confirmUnderLock(
      'review',
      42,
      {
        app: 'review',
        deliveryId: 42,
        requestId: 'request-3',
        attempt: { attemptId: 'request-3', completedAt: 2_000, outcome: 'succeeded' },
      },
      s.getNow(),
    );
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: 42,
        ...afterSuccess,
        now: 5_000,
        baseDelayMs: 100,
        maxDelayMs: 400,
      }),
    ).toEqual({
      app: 'review',
      deliveryId: 42,
      kind: 'succeeded',
      failureCount: 3,
      alert: true,
    });

    s.setNow(5_000);
    expect(await s.claimAndRedrive('review', 42)).toBe('unavailable');
    expect(s.sender.send).toHaveBeenCalledTimes(3);
    expect(s.events).toEqual([
      'claim:review:42:request-1',
      'send:review:42:request-1',
      'resolve:review:42:request-1:request-1',
      'claim:review:42:request-2',
      'send:review:42:request-2',
      'resolve:review:42:request-2:request-2',
      'claim:review:42:request-3',
      'send:review:42:request-3',
      'resolve:review:42:request-3:request-3',
    ]);
  });

  it('keeps a still ambiguous submission unresolved after send failure and blocks retries', async () => {
    const initial: DeliveryHistory = {
      attempts: [{ attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    };
    const s = setupLifecycle(initial);
    vi.mocked(s.sender.send).mockRejectedValueOnce(new Error('network timeout'));

    expect(await s.claimAndRedrive('review', 42)).toBe('unavailable');
    expect(s.histories.review.get(42)?.unresolvedRequestIds).toEqual(['request-1']);

    s.setNow(10_000);
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: 42,
        ...s.histories.review.get(42)!,
        now: s.getNow(),
        baseDelayMs: 100,
        maxDelayMs: 400,
      }),
    ).toMatchObject({ kind: 'unresolved', failureCount: 1, alert: false });
    expect(await s.claimAndRedrive('review', 42)).toBe('unavailable');
    expect(s.sender.send).toHaveBeenCalledTimes(1);
  });
});
