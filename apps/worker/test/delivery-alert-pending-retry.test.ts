import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  createDeliveryAlertPendingRetry,
  type PendingDeliveryAlertStore,
} from '../src/delivery-alert-pending-retry.js';
import {
  sweepDeliveries,
  type DeliveryAlert,
  type DeliveryHistory,
} from '../src/delivery-sweep.js';

const delivery = (id: number, statusCode = 500): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

const failedHistory = (count: number): DeliveryHistory => ({
  attempts: Array.from({ length: count }, (_, idx) => ({
    attemptId: `a${idx + 1}`,
    completedAt: (idx + 1) * 1000,
    outcome: 'failed' as const,
  })),
  unresolvedRequestIds: [],
});

const keyOf = (alert: DeliveryAlert) => `${alert.app}:${alert.deliveryId}:${alert.failureCount}`;

function createRecordingStore(initial: DeliveryAlert[] = []): PendingDeliveryAlertStore & {
  snapshot(): DeliveryAlert[];
  enqueued: DeliveryAlert[];
  acknowledged: DeliveryAlert[];
  listCalls: number[];
} {
  const entries = new Map<string, DeliveryAlert>(initial.map((item) => [keyOf(item), { ...item }]));
  const enqueued: DeliveryAlert[] = [];
  const acknowledged: DeliveryAlert[] = [];
  const listCalls: number[] = [];

  return {
    enqueued,
    acknowledged,
    listCalls,
    snapshot: () => [...entries.values()].map((item) => ({ ...item })),
    async enqueue(alert: DeliveryAlert) {
      const copy = {
        app: alert.app,
        deliveryId: alert.deliveryId,
        failureCount: alert.failureCount,
      };
      enqueued.push(copy);
      entries.set(keyOf(copy), copy);
    },
    async list(limit: number) {
      listCalls.push(limit);
      return [...entries.values()].slice(0, limit).map((item) => ({ ...item }));
    },
    async acknowledge(alert: DeliveryAlert) {
      const copy = {
        app: alert.app,
        deliveryId: alert.deliveryId,
        failureCount: alert.failureCount,
      };
      acknowledged.push(copy);
      entries.delete(keyOf(copy));
    },
  };
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('delivery alert pending retry adapter', () => {
  it('retains a failed notification across an empty listing and drains without calling redelivery sender', async () => {
    const store = createRecordingStore();
    const sentAlerts: DeliveryAlert[] = [];
    let shouldFail = true;
    const notifyAlert = vi.fn(async (alert: DeliveryAlert) => {
      sentAlerts.push({ ...alert });
      if (shouldFail) throw new Error('transport down');
    });
    const claimAndRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const sink = { record: vi.fn(async () => {}) };

    const adapter = createDeliveryAlertPendingRetry({ notifyAlert, store });

    const firstTotals = await sweepDeliveries({
      list: async (app: App) => (app === 'review' ? [delivery(42)] : []),
      sink,
      readHistory: async () => failedHistory(3),
      claimAndRedrive,
      notifyAlert: adapter.notifyAlert,
      now: 10_000,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    expect(firstTotals).toEqual({
      observedFailures: 1,
      acceptedRequests: 1,
      alertConditions: 1,
      unavailableWork: 0,
    });
    expect(store.snapshot()).toEqual([{ app: 'review', deliveryId: 42, failureCount: 3 }]);
    expect(claimAndRedrive).toHaveBeenCalledTimes(1);

    // Next listing is empty: the delivery disappeared before the alert was delivered.
    const secondTotals = await sweepDeliveries({
      list: async () => [],
      sink,
      readHistory: async () => failedHistory(3),
      claimAndRedrive,
      notifyAlert: adapter.notifyAlert,
      now: 20_000,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    expect(secondTotals).toEqual({
      observedFailures: 0,
      acceptedRequests: 0,
      alertConditions: 0,
      unavailableWork: 0,
    });

    shouldFail = false;
    const drain = await adapter.drainPending();

    expect(drain).toEqual({
      attempted: 1,
      acknowledged: 1,
      failed: 0,
      skippedOverlap: false,
    });
    expect(store.snapshot()).toEqual([]);
    expect(store.acknowledged).toEqual([{ app: 'review', deliveryId: 42, failureCount: 3 }]);
    expect(sentAlerts).toEqual([
      { app: 'review', deliveryId: 42, failureCount: 3 },
      { app: 'review', deliveryId: 42, failureCount: 3 },
    ]);
    // Drain must never invoke the redelivery sender.
    expect(claimAndRedrive).toHaveBeenCalledTimes(1);
  });

  it('recovers retained pending work after restart with a new adapter instance', async () => {
    const persisted = createRecordingStore();
    const firstAdapter = createDeliveryAlertPendingRetry({
      notifyAlert: async () => {
        throw new Error('offline');
      },
      store: persisted,
    });

    await sweepDeliveries({
      list: async (app: App) => (app === 'planner' ? [delivery(11)] : []),
      sink: { record: vi.fn(async () => {}) },
      readHistory: async () => failedHistory(4),
      claimAndRedrive: vi.fn(async (): Promise<'accepted'> => 'accepted'),
      notifyAlert: firstAdapter.notifyAlert,
      now: 10_000,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    // Simulate process restart by constructing a new store and adapter from persisted records.
    const restartedStore = createRecordingStore(persisted.snapshot());
    const restartedNotify = vi.fn(async () => {});
    const restartedRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const restartedAdapter = createDeliveryAlertPendingRetry({
      notifyAlert: restartedNotify,
      store: restartedStore,
    });

    const drain = await restartedAdapter.drainPending();

    expect(drain).toEqual({
      attempted: 1,
      acknowledged: 1,
      failed: 0,
      skippedOverlap: false,
    });
    expect(restartedNotify).toHaveBeenCalledWith({
      app: 'planner',
      deliveryId: 11,
      failureCount: 4,
    });
    expect(restartedStore.snapshot()).toEqual([]);
    expect(restartedRedrive).not.toHaveBeenCalled();
  });

  it('preserves recurring conditions and sweep counters when notification stays failing', async () => {
    const store = createRecordingStore();
    const notifyAlert = vi.fn(async () => {
      throw new Error('still failing');
    });
    const claimAndRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const adapter = createDeliveryAlertPendingRetry({ notifyAlert, store });

    for (const now of [10_000, 20_000]) {
      const totals = await sweepDeliveries({
        list: async (app: App) => (app === 'review' ? [delivery(7)] : []),
        sink: { record: vi.fn(async () => {}) },
        readHistory: async () => failedHistory(3),
        claimAndRedrive,
        notifyAlert: adapter.notifyAlert,
        now,
        baseDelayMs: 1,
        maxDelayMs: 2,
      });

      expect(totals).toEqual({
        observedFailures: 1,
        acceptedRequests: 1,
        alertConditions: 1,
        unavailableWork: 0,
      });
    }

    expect(notifyAlert).toHaveBeenCalledTimes(2);
    expect(store.enqueued).toEqual([
      { app: 'review', deliveryId: 7, failureCount: 3 },
      { app: 'review', deliveryId: 7, failureCount: 3 },
    ]);
  });

  it('isolates one failing app alongside a healthy app with the same delivery ID', async () => {
    const store = createRecordingStore();
    const notifyAlert = vi.fn(async (alert: DeliveryAlert) => {
      if (alert.app === 'review') throw new Error('review transport error');
    });
    const claimAndRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const adapter = createDeliveryAlertPendingRetry({ notifyAlert, store });

    const totals = await sweepDeliveries({
      list: async () => [delivery(99)],
      sink: { record: vi.fn(async () => {}) },
      readHistory: async () => failedHistory(5),
      claimAndRedrive,
      notifyAlert: adapter.notifyAlert,
      now: 10_000,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    expect(totals).toEqual({
      observedFailures: 2,
      acceptedRequests: 2,
      alertConditions: 2,
      unavailableWork: 0,
    });
    expect(store.snapshot()).toEqual([{ app: 'review', deliveryId: 99, failureCount: 5 }]);
    expect(claimAndRedrive).toHaveBeenCalledWith('review', 99);
    expect(claimAndRedrive).toHaveBeenCalledWith('planner', 99);
  });

  it('skips overlapping drains without double-delivering pending alerts', async () => {
    const store = createRecordingStore([{ app: 'review', deliveryId: 5, failureCount: 3 }]);
    const gate = createDeferred();
    const notifyAlert = vi.fn(async () => {
      await gate.promise;
    });
    const adapter = createDeliveryAlertPendingRetry({ notifyAlert, store });

    const first = adapter.drainPending();
    const second = await adapter.drainPending();

    expect(second).toEqual({
      attempted: 0,
      acknowledged: 0,
      failed: 0,
      skippedOverlap: true,
    });
    expect(notifyAlert).toHaveBeenCalledTimes(1);

    gate.resolve();
    expect(await first).toEqual({
      attempted: 1,
      acknowledged: 1,
      failed: 0,
      skippedOverlap: false,
    });
    expect(store.snapshot()).toEqual([]);
  });

  it('bounds drain batch size even when store returns more entries than requested', async () => {
    const initial: DeliveryAlert[] = [
      { app: 'review', deliveryId: 1, failureCount: 3 },
      { app: 'review', deliveryId: 2, failureCount: 3 },
      { app: 'review', deliveryId: 3, failureCount: 3 },
    ];
    const baseStore = createRecordingStore(initial);
    const overReturningStore: PendingDeliveryAlertStore = {
      enqueue: (alert) => baseStore.enqueue(alert),
      acknowledge: (alert) => baseStore.acknowledge(alert),
      list: async () => initial.map((item) => ({ ...item })),
    };
    const notifyAlert = vi.fn(async () => {});
    const adapter = createDeliveryAlertPendingRetry({
      notifyAlert,
      store: overReturningStore,
      maxDrainBatchSize: 2,
    });

    const result = await adapter.drainPending();

    expect(result).toEqual({
      attempted: 2,
      acknowledged: 2,
      failed: 0,
      skippedOverlap: false,
    });
    expect(notifyAlert).toHaveBeenCalledTimes(2);
    expect(baseStore.snapshot()).toEqual([{ app: 'review', deliveryId: 3, failureCount: 3 }]);
  });

  it('keeps an alert unacknowledged when transport succeeds but acknowledge fails', async () => {
    const initial: DeliveryAlert = { app: 'planner', deliveryId: 8, failureCount: 3 };
    const store = createRecordingStore([initial]);
    const originalAck = store.acknowledge.bind(store);
    let failAck = true;
    store.acknowledge = async (alert) => {
      if (failAck) throw new Error('store unavailable');
      return originalAck(alert);
    };
    const notifyAlert = vi.fn(async () => {});
    const adapter = createDeliveryAlertPendingRetry({ notifyAlert, store });

    const first = await adapter.drainPending();
    expect(first).toEqual({
      attempted: 1,
      acknowledged: 0,
      failed: 1,
      skippedOverlap: false,
    });
    expect(store.snapshot()).toEqual([initial]);

    // At-least-once semantics: subsequent drain re-sends because ack did not commit.
    failAck = false;
    const second = await adapter.drainPending();
    expect(second).toEqual({
      attempted: 1,
      acknowledged: 1,
      failed: 0,
      skippedOverlap: false,
    });
    expect(notifyAlert).toHaveBeenCalledTimes(2);
    expect(store.snapshot()).toEqual([]);
  });

  it('rejects invalid alerts and invalid drain limits without side effects', async () => {
    const store = createRecordingStore();
    const notifyAlert = vi.fn(async () => {});
    const adapter = createDeliveryAlertPendingRetry({ notifyAlert, store });

    await expect(
      adapter.notifyAlert({ app: 'review', deliveryId: 0, failureCount: 3 }),
    ).rejects.toThrow('Invalid delivery alert');
    await expect(
      adapter.notifyAlert({ app: 'review', deliveryId: 1, failureCount: 0 }),
    ).rejects.toThrow('Invalid delivery alert');
    await expect(adapter.drainPending(0)).rejects.toThrow('Invalid pending alert drain limit');
    await expect(adapter.drainPending(-1)).rejects.toThrow('Invalid pending alert drain limit');

    expect(notifyAlert).not.toHaveBeenCalled();
    expect(store.enqueued).toEqual([]);
    expect(store.listCalls).toEqual([]);
  });

  it('continues draining later items when one pending item fails', async () => {
    const store = createRecordingStore([
      { app: 'review', deliveryId: 1, failureCount: 3 },
      { app: 'planner', deliveryId: 2, failureCount: 4 },
    ]);
    const notifyAlert = vi.fn(async (alert: DeliveryAlert) => {
      if (alert.app === 'review') throw new Error('temporary error');
    });
    const adapter = createDeliveryAlertPendingRetry({ notifyAlert, store });

    const result = await adapter.drainPending();

    expect(result).toEqual({
      attempted: 2,
      acknowledged: 1,
      failed: 1,
      skippedOverlap: false,
    });
    expect(store.snapshot()).toEqual([{ app: 'review', deliveryId: 1, failureCount: 3 }]);
  });

  it('throws a bounded error when enqueue fails after notifyAlert rejects', async () => {
    const store = createRecordingStore();
    store.enqueue = async () => {
      throw new Error('disk full');
    };
    const adapter = createDeliveryAlertPendingRetry({
      notifyAlert: async () => {
        throw new Error('transport down');
      },
      store,
    });

    await expect(
      adapter.notifyAlert({ app: 'review', deliveryId: 10, failureCount: 3 }),
    ).rejects.toThrow('Delivery alert notification failed and could not be retained');
  });
});
