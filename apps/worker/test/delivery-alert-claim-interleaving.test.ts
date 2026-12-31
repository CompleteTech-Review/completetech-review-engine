import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';
import {
  startDeliverySchedule,
  type DeliveryMetricOutcome,
  type DeliveryScheduleClock,
} from '../src/delivery-schedule.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const INTERVAL_MS = 5 * 60 * 1000;
const BASE_DELAY_MS = 100;
const MAX_DELAY_MS = 400;
const SHARED_DELIVERY_ID = 42;
const INITIAL_TIME_MS = 10_000;

type MetricEntry = readonly [App, DeliveryMetricOutcome, number];
type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
};

function createDeferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createControlledClock(initialNow: number) {
  let now = initialNow;
  let nextHandle = 1;
  let callback: (() => void) | undefined;
  let activeHandle: number | undefined;

  const clock: DeliveryScheduleClock = {
    now: () => now,
    setInterval: (cb, ms) => {
      expect(ms).toBe(INTERVAL_MS);
      callback = cb;
      activeHandle = nextHandle++;
      return activeHandle as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval: (handle) => {
      if ((handle as unknown as number) === activeHandle) {
        callback = undefined;
        activeHandle = undefined;
      }
    },
  };

  const flushMicrotasks = async () => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
    }
  };

  return {
    clock,
    getNow: () => now,
    setNow: (value: number) => {
      now = value;
    },
    triggerTick: async () => {
      now += INTERVAL_MS;
      callback?.();
      await flushMicrotasks();
    },
    flushMicrotasks,
  };
}

function cloneHistory(history: DeliveryHistory): DeliveryHistory {
  return {
    attempts: history.attempts.map((attempt) => ({ ...attempt })),
    unresolvedRequestIds: [...history.unresolvedRequestIds],
  };
}

function createTransactionalHistoryStore(
  initial: ReadonlyArray<readonly [App, number, DeliveryHistory]>,
) {
  const rows = new Map<string, DeliveryHistory>();
  const locks = new Map<string, Promise<void>>();
  const events: string[] = [];

  const keyFor = (app: App, deliveryId: number) => `${app}:${deliveryId}`;

  for (const [app, deliveryId, history] of initial) {
    rows.set(keyFor(app, deliveryId), cloneHistory(history));
  }

  const withDeliveryLock: DeliveryClaimStore['withDeliveryLock'] = async (
    app,
    deliveryId,
    operation,
  ) => {
    const key = keyFor(app, deliveryId);
    const previous = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    locks.set(key, tail);

    await previous;
    try {
      const readHistory = async (): Promise<DeliveryHistory | null> => {
        events.push(`lock-read:${key}`);
        const current = rows.get(key);
        return current ? cloneHistory(current) : null;
      };
      const recordUnresolvedRequest = async (requestId: string): Promise<void> => {
        const current = rows.get(key);
        if (!current) throw new Error(`Missing delivery row for ${key}`);
        events.push(`lock-record:${key}:${requestId}`);
        rows.set(key, {
          attempts: current.attempts.map((attempt) => ({ ...attempt })),
          unresolvedRequestIds: [...current.unresolvedRequestIds, requestId],
        });
      };
      return await operation({ readHistory, recordUnresolvedRequest });
    } finally {
      release();
      if (locks.get(key) === tail) {
        locks.delete(key);
      }
    }
  };

  const store: DeliveryClaimStore = { withDeliveryLock };

  return {
    store,
    events,
    readSnapshot: async (app: App, deliveryId: number): Promise<DeliveryHistory | null> => {
      events.push(`snapshot:${keyFor(app, deliveryId)}`);
      const current = rows.get(keyFor(app, deliveryId));
      return current ? cloneHistory(current) : null;
    },
    inspect: (app: App, deliveryId: number): DeliveryHistory | undefined => {
      const current = rows.get(keyFor(app, deliveryId));
      return current ? cloneHistory(current) : undefined;
    },
    recordAttempt: async (app: App, deliveryId: number, attempt: ConfirmedDeliveryAttempt) => {
      const key = keyFor(app, deliveryId);
      await withDeliveryLock(app, deliveryId, async () => {
        const current = rows.get(key);
        if (!current) throw new Error(`Missing delivery row for ${key}`);
        events.push(`attempt:${key}:${attempt.outcome}:${attempt.attemptId}`);
        rows.set(key, {
          attempts: [...current.attempts.map((item) => ({ ...item })), { ...attempt }],
          unresolvedRequestIds: [...current.unresolvedRequestIds],
        });
      });
    },
    recordPendingRequest: async (app: App, deliveryId: number, requestId: string) => {
      await withDeliveryLock(app, deliveryId, async (tx) => {
        await tx.recordUnresolvedRequest(requestId);
      });
    },
  };
}

function threeConfirmedFailures(prefix: string): DeliveryHistory {
  return {
    attempts: [
      { attemptId: `${prefix}-fail-1`, completedAt: 1_000, outcome: 'failed' },
      { attemptId: `${prefix}-fail-2`, completedAt: 2_000, outcome: 'failed' },
      { attemptId: `${prefix}-fail-3`, completedAt: 3_000, outcome: 'failed' },
    ],
    unresolvedRequestIds: [],
  };
}

function failedObservation(id: number): Delivery {
  return {
    id,
    statusCode: 500,
    deliveredAt: '2026-01-01T00:00:00Z',
    redelivery: false,
  };
}

function createMetricsRecorder() {
  const entries: MetricEntry[] = [];
  const waiters: Array<{ target: number; resolve: () => void }> = [];

  return {
    entries,
    metrics: {
      record: async (app: App, outcome: DeliveryMetricOutcome, value: number) => {
        entries.push([app, outcome, value]);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (entries.length >= waiters[i]!.target) {
            waiters[i]!.resolve();
            waiters.splice(i, 1);
          }
        }
      },
    },
    waitForCount: (target: number): Promise<void> => {
      if (entries.length >= target) return Promise.resolve();
      return new Promise<void>((resolve) => {
        waiters.push({ target, resolve });
      });
    },
  };
}

function totalsFor(
  entries: readonly MetricEntry[],
  app: App,
): Record<DeliveryMetricOutcome, number> {
  const result = {} as Record<DeliveryMetricOutcome, number>;
  for (const [entryApp, outcome, value] of entries) {
    if (entryApp === app) {
      result[outcome] = value;
    }
  }
  return result;
}

describe('delivery alert and atomic claim interleaving', () => {
  it('revalidates authoritative success recorded while alert notification is paused', async () => {
    const controlled = createControlledClock(INITIAL_TIME_MS);
    const historyStore = createTransactionalHistoryStore([
      ['review', SHARED_DELIVERY_ID, threeConfirmedFailures('review')],
      ['planner', SHARED_DELIVERY_ID, threeConfirmedFailures('planner')],
    ]);
    const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const sender: DeliveryRequestSender = {
      send: vi.fn(async (app, deliveryId, requestId) => {
        historyStore.events.push(`send:${app}:${deliveryId}:${requestId}`);
        sent.push({ app, deliveryId, requestId });
        return 'acknowledged' as const;
      }),
    };
    let requestCounter = 0;
    const claimAndRedrive = createClaimAndRedrive({
      store: historyStore.store,
      sender,
      clock: controlled.getNow,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => `claim-${++requestCounter}`,
    });

    const alertStarted = createDeferred();
    const alertGate = createDeferred();
    const alerts: DeliveryAlert[] = [];
    const metricsRecorder = createMetricsRecorder();

    const stop = startDeliverySchedule({
      clock: controlled.clock,
      list: async () => [failedObservation(SHARED_DELIVERY_ID)],
      sink: { record: async () => {} },
      readHistory: historyStore.readSnapshot,
      claimAndRedrive,
      notifyAlert: async (alert) => {
        historyStore.events.push(`alert-start:${alert.app}:${alert.deliveryId}`);
        alerts.push(alert);
        if (alert.app === 'review' && alert.deliveryId === SHARED_DELIVERY_ID) {
          alertStarted.resolve();
          await alertGate.promise;
        }
        historyStore.events.push(`alert-end:${alert.app}:${alert.deliveryId}`);
      },
      metrics: metricsRecorder.metrics,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
    });

    await controlled.triggerTick();
    await alertStarted.promise;

    // Nothing has been sent yet while review's alert callback is paused.
    expect(sender.send).not.toHaveBeenCalled();

    // Record an authoritative success for review under the delivery lock before releasing the callback.
    await historyStore.recordAttempt('review', SHARED_DELIVERY_ID, {
      attemptId: 'review-success-4',
      completedAt: controlled.getNow(),
      outcome: 'succeeded',
    });

    // Release the paused alert and allow the tick to complete.
    alertGate.resolve();
    await metricsRecorder.waitForCount(8);

    // Review must not send or record a claim; planner (same delivery ID) stays eligible and sends once.
    expect(sent).toEqual([
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'claim-1' },
    ]);
    expect(historyStore.inspect('review', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([]);
    expect(historyStore.inspect('planner', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([
      'claim-1',
    ]);
    expect(alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);

    const firstTickMetrics = metricsRecorder.entries.slice(0, 8);
    expect(totalsFor(firstTickMetrics, 'review')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 1,
    });
    expect(totalsFor(firstTickMetrics, 'planner')).toEqual({
      observed_failures: 1,
      accepted_requests: 1,
      alert_conditions: 1,
      unavailable_work: 0,
    });

    // Next tick: review sees the authoritative success at snapshot time (no claim, no send, no unavailable work),
    // while alert_conditions remains 1 because decideDeliveryRedrive sets alert = failureCount >= 3 even for succeeded histories.
    // Planner sees its own unresolved request from tick 1 (alert repeats, unavailable work increments, no second send).
    await controlled.flushMicrotasks();
    await controlled.triggerTick();
    await metricsRecorder.waitForCount(16);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);

    const secondTickMetrics = metricsRecorder.entries.slice(8, 16);
    expect(totalsFor(secondTickMetrics, 'review')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 0,
    });
    expect(totalsFor(secondTickMetrics, 'planner')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 1,
    });

    await stop();
  });

  it('blocks a newly pending request recorded while alert is paused and lets the still-eligible control proceed', async () => {
    const controlled = createControlledClock(INITIAL_TIME_MS);
    const historyStore = createTransactionalHistoryStore([
      ['review', SHARED_DELIVERY_ID, threeConfirmedFailures('review')],
      ['planner', SHARED_DELIVERY_ID, threeConfirmedFailures('planner')],
    ]);
    const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const sender: DeliveryRequestSender = {
      send: vi.fn(async (app, deliveryId, requestId) => {
        historyStore.events.push(`send:${app}:${deliveryId}:${requestId}`);
        sent.push({ app, deliveryId, requestId });
        return 'acknowledged' as const;
      }),
    };
    let requestCounter = 0;
    const claimAndRedrive = createClaimAndRedrive({
      store: historyStore.store,
      sender,
      clock: controlled.getNow,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => `claim-${++requestCounter}`,
    });

    const alertStarted = createDeferred();
    const alertGate = createDeferred();
    const alerts: DeliveryAlert[] = [];
    const metricsRecorder = createMetricsRecorder();

    const stop = startDeliverySchedule({
      clock: controlled.clock,
      list: async () => [failedObservation(SHARED_DELIVERY_ID)],
      sink: { record: async () => {} },
      readHistory: historyStore.readSnapshot,
      claimAndRedrive,
      notifyAlert: async (alert) => {
        historyStore.events.push(`alert-start:${alert.app}:${alert.deliveryId}`);
        alerts.push(alert);
        if (alert.app === 'review' && alert.deliveryId === SHARED_DELIVERY_ID) {
          alertStarted.resolve();
          await alertGate.promise;
        }
        historyStore.events.push(`alert-end:${alert.app}:${alert.deliveryId}`);
      },
      metrics: metricsRecorder.metrics,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
    });

    await controlled.triggerTick();
    await alertStarted.promise;

    // A competing pending request is durably recorded on review while its alert callback is paused.
    await historyStore.recordPendingRequest('review', SHARED_DELIVERY_ID, 'other-pending-1');

    // A tick arriving while the active run is still paused must be skipped.
    await controlled.triggerTick();
    expect(alerts).toEqual([{ app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 }]);

    alertGate.resolve();
    await metricsRecorder.waitForCount(8);

    expect(sent).toEqual([
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'claim-1' },
    ]);
    expect(historyStore.inspect('review', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([
      'other-pending-1',
    ]);
    expect(historyStore.inspect('planner', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([
      'claim-1',
    ]);

    const firstTickMetrics = metricsRecorder.entries.slice(0, 8);
    expect(totalsFor(firstTickMetrics, 'review')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 1,
    });
    expect(totalsFor(firstTickMetrics, 'planner')).toEqual({
      observed_failures: 1,
      accepted_requests: 1,
      alert_conditions: 1,
      unavailable_work: 0,
    });

    // Next tick: both apps still have 3 confirmed failures and an unresolved request.
    await controlled.flushMicrotasks();
    await controlled.triggerTick();
    await metricsRecorder.waitForCount(16);
    expect(sender.send).toHaveBeenCalledTimes(1);
    const secondTickMetrics = metricsRecorder.entries.slice(8, 16);
    expect(totalsFor(secondTickMetrics, 'review')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 1,
    });
    expect(totalsFor(secondTickMetrics, 'planner')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 1,
    });

    await stop();
  });

  it('does not let a notification failure change the locked eligibility decision', async () => {
    const controlled = createControlledClock(INITIAL_TIME_MS);
    const historyStore = createTransactionalHistoryStore([
      ['review', SHARED_DELIVERY_ID, threeConfirmedFailures('review')],
      ['planner', SHARED_DELIVERY_ID, threeConfirmedFailures('planner')],
    ]);
    const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const sender: DeliveryRequestSender = {
      send: vi.fn(async (app, deliveryId, requestId) => {
        sent.push({ app, deliveryId, requestId });
        return 'acknowledged' as const;
      }),
    };
    let requestCounter = 0;
    const claimAndRedrive = createClaimAndRedrive({
      store: historyStore.store,
      sender,
      clock: controlled.getNow,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => `claim-${++requestCounter}`,
    });

    const reviewAlertStarted = createDeferred();
    const reviewAlertGate = createDeferred();
    const plannerAlertStarted = createDeferred();
    const plannerAlertGate = createDeferred();
    const pausedOnce = new Set<App>();
    const metricsRecorder = createMetricsRecorder();

    const stop = startDeliverySchedule({
      clock: controlled.clock,
      list: async () => [failedObservation(SHARED_DELIVERY_ID)],
      sink: { record: async () => {} },
      readHistory: historyStore.readSnapshot,
      claimAndRedrive,
      notifyAlert: async (alert) => {
        if (pausedOnce.has(alert.app)) return;
        pausedOnce.add(alert.app);
        if (alert.app === 'review') {
          reviewAlertStarted.resolve();
          await reviewAlertGate.promise;
        } else {
          plannerAlertStarted.resolve();
          await plannerAlertGate.promise;
        }
      },
      metrics: metricsRecorder.metrics,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
    });

    await controlled.triggerTick();
    await reviewAlertStarted.promise;

    // Review stays eligible when its alert rejects -> claim still runs and sends.
    reviewAlertGate.reject(new Error('notification transport unavailable'));
    await plannerAlertStarted.promise;

    // Planner becomes succeeded before its alert rejects -> locked decision blocks send despite alert failure.
    await historyStore.recordAttempt('planner', SHARED_DELIVERY_ID, {
      attemptId: 'planner-success-4',
      completedAt: controlled.getNow(),
      outcome: 'succeeded',
    });
    plannerAlertGate.reject(new Error('notification transport unavailable'));
    await metricsRecorder.waitForCount(8);

    expect(sent).toEqual([{ app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'claim-1' }]);
    expect(historyStore.inspect('review', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([
      'claim-1',
    ]);
    expect(historyStore.inspect('planner', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([]);

    const firstTickMetrics = metricsRecorder.entries.slice(0, 8);
    expect(totalsFor(firstTickMetrics, 'review')).toEqual({
      observed_failures: 1,
      accepted_requests: 1,
      alert_conditions: 1,
      unavailable_work: 0,
    });
    expect(totalsFor(firstTickMetrics, 'planner')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 1,
    });

    // Next tick confirms both apps reflect their persisted transactional state.
    await controlled.flushMicrotasks();
    await controlled.triggerTick();
    await metricsRecorder.waitForCount(16);
    expect(sender.send).toHaveBeenCalledTimes(1);
    const secondTickMetrics = metricsRecorder.entries.slice(8, 16);
    expect(totalsFor(secondTickMetrics, 'review')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 1,
    });
    expect(totalsFor(secondTickMetrics, 'planner')).toEqual({
      observed_failures: 1,
      accepted_requests: 0,
      alert_conditions: 1,
      unavailable_work: 0,
    });

    await stop();
  });
});
