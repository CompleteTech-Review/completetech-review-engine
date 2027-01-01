import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { resolveDeliveryAttempt } from '../src/delivery-attempt-resolution.js';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import { decideDeliveryRedrive } from '../src/delivery-redrive-policy.js';
import {
  sweepDeliveries,
  type DeliveryAlert,
  type DeliveryHistory,
} from '../src/delivery-sweep.js';

const SHARED_DELIVERY_ID = 9101;
const BASE_DELAY_MS = 100;
const MAX_DELAY_MS = 400;
const PAST_BACKOFF_NOW = 2_000;

const failedDelivery = (id: number): Delivery => ({
  id,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

function cloneHistory(history: DeliveryHistory): DeliveryHistory {
  return {
    attempts: history.attempts.map((attempt) => ({ ...attempt })),
    unresolvedRequestIds: [...history.unresolvedRequestIds],
  };
}

function keyOf(app: App, deliveryId: number): string {
  return `${app}:${deliveryId}`;
}

function createHarness(reviewHistory: DeliveryHistory, plannerHistory: DeliveryHistory) {
  const histories = new Map<string, DeliveryHistory>([
    [keyOf('review', SHARED_DELIVERY_ID), cloneHistory(reviewHistory)],
    [keyOf('planner', SHARED_DELIVERY_ID), cloneHistory(plannerHistory)],
  ]);
  const locks = new Map<string, Promise<void>>();
  const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
  const alerts: DeliveryAlert[] = [];
  let nextRequestNumber = 0;

  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, deliveryId, operation) {
      const key = keyOf(app, deliveryId);
      const previous = locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      locks.set(
        key,
        previous.then(() => current),
      );
      await previous;
      try {
        return await operation({
          readHistory: async () => {
            const entry = histories.get(key);
            return entry ? cloneHistory(entry) : null;
          },
          recordUnresolvedRequest: async (requestId) => {
            const entry = histories.get(key);
            if (!entry) throw new Error('missing history');
            histories.set(key, {
              attempts: entry.attempts.map((attempt) => ({ ...attempt })),
              unresolvedRequestIds: [...entry.unresolvedRequestIds, requestId],
            });
          },
        });
      } finally {
        release();
        if (locks.get(key) === current) locks.delete(key);
      }
    },
  };

  const sender: DeliveryRequestSender = {
    send: vi.fn(async (app, deliveryId, requestId) => {
      sent.push({ app, deliveryId, requestId });
      return 'acknowledged' as const;
    }),
  };

  const claimAndRedrive = createClaimAndRedrive({
    store,
    sender,
    now: PAST_BACKOFF_NOW,
    baseDelayMs: BASE_DELAY_MS,
    maxDelayMs: MAX_DELAY_MS,
    createRequestId: () => `new-request-${++nextRequestNumber}`,
  });

  return { histories, sent, alerts, claimAndRedrive, sender };
}

describe('delivery confirmation ID overlap', () => {
  it.each([
    {
      name: 'first pending request confirmed with second pending request ID',
      requestId: 'req-a',
      attemptId: 'req-b',
    },
    {
      name: 'second pending request confirmed with first pending request ID',
      requestId: 'req-b',
      attemptId: 'req-a',
    },
  ])(
    'rejects conflicting confirmation when $name and keeps history, sweep, and independent app intact',
    async ({ requestId, attemptId }) => {
      const reviewInitial: DeliveryHistory = {
        attempts: [{ attemptId: 'prior-1', completedAt: 1_000, outcome: 'failed' }],
        unresolvedRequestIds: ['req-a', 'req-b'],
      };
      const reviewSnapshot = cloneHistory(reviewInitial);

      const plannerInitial: DeliveryHistory = {
        attempts: [{ attemptId: 'planner-1', completedAt: 1_000, outcome: 'failed' }],
        unresolvedRequestIds: [],
      };

      const harness = createHarness(reviewInitial, plannerInitial);

      expect(() =>
        resolveDeliveryAttempt({
          app: 'review',
          deliveryId: SHARED_DELIVERY_ID,
          history: reviewInitial,
          confirmation: {
            app: 'review',
            deliveryId: SHARED_DELIVERY_ID,
            requestId,
            attempt: {
              attemptId,
              completedAt: 1_200,
              outcome: 'failed',
            },
          },
          now: 1_500,
        }),
      ).toThrow('Attempt identity matches another unresolved request');

      // Original input history is untouched.
      expect(reviewInitial).toEqual(reviewSnapshot);

      // Feeding the remaining history into decideDeliveryRedrive shows it is still unresolved
      // with no extra failure counted.
      const decision = decideDeliveryRedrive({
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        attempts: reviewInitial.attempts,
        unresolvedRequestIds: reviewInitial.unresolvedRequestIds,
        now: PAST_BACKOFF_NOW,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      });
      expect(decision).toEqual({
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        kind: 'unresolved',
        failureCount: 1,
        alert: false,
      });

      // Sweep and claim callback past backoff: review must not send or record a new failure,
      // while the independent planner app with the same delivery ID proceeds normally.
      const totals = await sweepDeliveries({
        list: async () => [failedDelivery(SHARED_DELIVERY_ID)],
        sink: { record: async () => {} },
        readHistory: async (app, deliveryId) =>
          harness.histories.get(keyOf(app, deliveryId)) ?? null,
        claimAndRedrive: harness.claimAndRedrive,
        notifyAlert: (alert) => {
          harness.alerts.push(alert);
        },
        now: PAST_BACKOFF_NOW,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      });

      expect(totals).toEqual({
        observedFailures: 2,
        acceptedRequests: 1,
        alertConditions: 0,
        unavailableWork: 1,
      });
      expect(harness.alerts).toEqual([]);
      expect(harness.sent).toEqual([
        {
          app: 'planner',
          deliveryId: SHARED_DELIVERY_ID,
          requestId: 'new-request-1',
        },
      ]);
      expect(harness.histories.get(keyOf('review', SHARED_DELIVERY_ID))).toEqual(reviewSnapshot);
      expect(
        harness.histories.get(keyOf('planner', SHARED_DELIVERY_ID))?.unresolvedRequestIds,
      ).toEqual(['new-request-1']);
    },
  );

  it('preserves legitimate same-ID settlement and exact duplicate replay', () => {
    const initial: DeliveryHistory = {
      attempts: [{ attemptId: 'prior-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: ['req-a', 'req-b'],
    };

    const afterSameId = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: SHARED_DELIVERY_ID,
      history: initial,
      confirmation: {
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'req-a',
        attempt: { attemptId: 'req-a', completedAt: 1_100, outcome: 'failed' },
      },
      now: 1_500,
    });

    expect(afterSameId).toEqual({
      attempts: [
        { attemptId: 'prior-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'req-a', completedAt: 1_100, outcome: 'failed' },
      ],
      unresolvedRequestIds: ['req-b'],
    });

    // Exact duplicate replay of the settled request returns an equivalent copy without duplication.
    const replayed = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: SHARED_DELIVERY_ID,
      history: afterSameId,
      confirmation: {
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'req-a',
        attempt: { attemptId: 'req-a', completedAt: 1_100, outcome: 'failed' },
      },
      now: 1_500,
    });

    expect(replayed).toEqual(afterSameId);
    expect(replayed).not.toBe(afterSameId);
    expect(replayed.attempts).not.toBe(afterSameId.attempts);
    expect(replayed.unresolvedRequestIds).not.toBe(afterSameId.unresolvedRequestIds);

    // Remaining pending request 'req-b' still blocks redrive.
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        attempts: replayed.attempts,
        unresolvedRequestIds: replayed.unresolvedRequestIds,
        now: PAST_BACKOFF_NOW,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      }),
    ).toEqual({
      app: 'review',
      deliveryId: SHARED_DELIVERY_ID,
      kind: 'unresolved',
      failureCount: 2,
      alert: false,
    });
  });

  it('preserves distinct request and attempt IDs that do not overlap another pending request', () => {
    const initial: DeliveryHistory = {
      attempts: [{ attemptId: 'prior-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: ['req-a', 'req-b'],
    };

    const afterA = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: SHARED_DELIVERY_ID,
      history: initial,
      confirmation: {
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'req-a',
        attempt: { attemptId: 'attempt-a', completedAt: 1_100, outcome: 'failed' },
      },
      now: 1_500,
    });

    expect(afterA).toEqual({
      attempts: [
        { attemptId: 'prior-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'attempt-a', completedAt: 1_100, outcome: 'failed' },
      ],
      unresolvedRequestIds: ['req-b'],
    });

    const afterB = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: SHARED_DELIVERY_ID,
      history: afterA,
      confirmation: {
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'req-b',
        attempt: { attemptId: 'attempt-b', completedAt: 1_200, outcome: 'failed' },
      },
      now: 1_500,
    });

    expect(afterB).toEqual({
      attempts: [
        { attemptId: 'prior-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'attempt-a', completedAt: 1_100, outcome: 'failed' },
        { attemptId: 'attempt-b', completedAt: 1_200, outcome: 'failed' },
      ],
      unresolvedRequestIds: [],
    });

    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        attempts: afterB.attempts,
        unresolvedRequestIds: afterB.unresolvedRequestIds,
        now: PAST_BACKOFF_NOW,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      }),
    ).toEqual({
      app: 'review',
      deliveryId: SHARED_DELIVERY_ID,
      kind: 'retry',
      failureCount: 3,
      alert: true,
      retryAt: 1_600,
    });
  });

  it('rejects reusing an already-settled request ID as the attempt ID of a different pending request', () => {
    const afterA: DeliveryHistory = {
      attempts: [
        { attemptId: 'prior-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'req-a', completedAt: 1_100, outcome: 'failed' },
      ],
      unresolvedRequestIds: ['req-b'],
    };
    const snapshot = cloneHistory(afterA);

    expect(() =>
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        history: afterA,
        confirmation: {
          app: 'review',
          deliveryId: SHARED_DELIVERY_ID,
          requestId: 'req-b',
          attempt: { attemptId: 'req-a', completedAt: 1_100, outcome: 'failed' },
        },
        now: 1_500,
      }),
    ).toThrow('Attempt identity is already recorded for another request');

    expect(afterA).toEqual(snapshot);
  });
});
