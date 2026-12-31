import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { createClaimAndRedrive } from '../src/delivery-claim.js';
import type { DeliveryObservation, DeliveryStatusSink } from '../src/delivery-observations.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import { InMemoryDeliveryStatusFixture } from '../src/delivery-status-fixture.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;

const metricOutcomes: readonly DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

interface ManualClock {
  now(): number;
  setNow(value: number): void;
  intervalMs(): number | undefined;
  fire(): void;
  isCleared(): boolean;
  clock: {
    now(): number;
    setInterval(callback: () => void, milliseconds: number): ReturnType<typeof setInterval>;
    clearInterval(handle: ReturnType<typeof setInterval>): void;
  };
}

function createManualClock(initialNow = 0): ManualClock {
  let current = initialNow;
  let callback: (() => void) | undefined;
  let interval: number | undefined;
  let cleared = false;
  return {
    now: () => current,
    setNow: (value) => {
      current = value;
    },
    intervalMs: () => interval,
    fire: () => {
      callback?.();
    },
    isCleared: () => cleared,
    clock: {
      now: () => current,
      setInterval: (cb, ms) => {
        callback = cb;
        interval = ms;
        return {} as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {
        cleared = true;
        callback = undefined;
      },
    },
  };
}

function deliveryKey(app: App, id: number): string {
  return `${app}:${id}`;
}

function makeHistoryStore(initial: ReadonlyArray<readonly [App, number, DeliveryHistory]>) {
  const map = new Map<
    string,
    { attempts: ConfirmedDeliveryAttempt[]; unresolvedRequestIds: string[] }
  >();
  for (const [app, id, history] of initial) {
    map.set(deliveryKey(app, id), {
      attempts: history.attempts.map((a) => ({ ...a })),
      unresolvedRequestIds: [...history.unresolvedRequestIds],
    });
  }
  const readHistory = async (app: App, deliveryId: number): Promise<DeliveryHistory | null> => {
    const entry = map.get(deliveryKey(app, deliveryId));
    if (!entry) return null;
    return {
      attempts: entry.attempts.map((a) => ({ ...a })),
      unresolvedRequestIds: [...entry.unresolvedRequestIds],
    };
  };
  const withDeliveryLock = async <T>(
    app: App,
    deliveryId: number,
    operation: (tx: {
      readHistory(): Promise<DeliveryHistory | null>;
      recordUnresolvedRequest(requestId: string): Promise<void>;
    }) => Promise<T>,
  ): Promise<T> => {
    return operation({
      readHistory: () => readHistory(app, deliveryId),
      recordUnresolvedRequest: async (requestId) => {
        const entry = map.get(deliveryKey(app, deliveryId));
        if (!entry) throw new Error(`Missing delivery history for ${app}:${deliveryId}`);
        entry.unresolvedRequestIds.push(requestId);
      },
    });
  };
  const snapshot = (app: App, deliveryId: number): DeliveryHistory => {
    const entry = map.get(deliveryKey(app, deliveryId));
    if (!entry) throw new Error(`Missing delivery history for ${app}:${deliveryId}`);
    return {
      attempts: entry.attempts.map((a) => ({ ...a })),
      unresolvedRequestIds: [...entry.unresolvedRequestIds],
    };
  };
  return { readHistory, withDeliveryLock, snapshot };
}

function failedAttempts(
  prefix: string,
  count: number,
  completedAt: number,
): ConfirmedDeliveryAttempt[] {
  return Array.from({ length: count }, (_, idx) => ({
    attemptId: `${prefix}-${idx + 1}`,
    completedAt,
    outcome: 'failed' as const,
  }));
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function formatExpectedMetrics(expected: Record<App, readonly [number, number, number, number]>) {
  return (['review', 'planner'] as const).flatMap((app) =>
    metricOutcomes.map((outcome, index) => [app, outcome, expected[app][index]!] as const),
  );
}

describe('delivery status sink post-commit acknowledgement replay', () => {
  it('replays committed and genuinely missed rows across five-minute ticks without creating confirmed attempts or alerts', async () => {
    const fixture = new InMemoryDeliveryStatusFixture();
    const manualClock = createManualClock(0);

    const reviewShared: Delivery = {
      id: 4201,
      deliveredAt: '2026-01-01T00:00:00Z',
      statusCode: 502,
      redelivery: false,
    };
    const reviewMissed: Delivery = {
      id: 4202,
      deliveredAt: '2026-01-01T00:01:00Z',
      statusCode: 503,
      redelivery: false,
    };
    const plannerShared: Delivery = {
      id: 4201,
      deliveredAt: '2026-01-01T00:02:00Z',
      statusCode: 500,
      redelivery: false,
    };

    const listings: Record<App, Delivery[]> = {
      review: [reviewShared, reviewMissed],
      planner: [plannerShared],
    };

    const historyStore = makeHistoryStore([
      ['review', 4201, { attempts: failedAttempts('rev-4201', 2, 0), unresolvedRequestIds: [] }],
      [
        'review',
        4202,
        {
          attempts: failedAttempts('rev-4202', 1, 0),
          unresolvedRequestIds: ['rev-4202-pending'],
        },
      ],
      ['planner', 4201, { attempts: failedAttempts('plan-4201', 1, 0), unresolvedRequestIds: [] }],
    ]);

    const sentRequests: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const alerts: DeliveryAlert[] = [];
    let requestCounter = 0;

    const claimAndRedrive = createClaimAndRedrive({
      store: { withDeliveryLock: historyStore.withDeliveryLock },
      sender: {
        send: async (app, deliveryId, requestId) => {
          sentRequests.push({ app, deliveryId, requestId });
          return 'acknowledged';
        },
      },
      clock: () => manualClock.now(),
      baseDelayMs: FIVE_MINUTES_MS,
      maxDelayMs: TEN_MINUTES_MS,
      createRequestId: () => {
        requestCounter++;
        return `req-${requestCounter}`;
      },
    });

    // Deterministic barriers for tick 1's post-commit acknowledgement loss.
    const ackCommitted = deferred();
    const releaseAckFailure = deferred();
    const sinkCalls: Array<{
      app: App;
      id: number;
      phase: 'commit-then-reject' | 'reject-before-commit' | 'ok';
    }> = [];
    let failFirstPass = true;

    const sink: DeliveryStatusSink = {
      async record(observation: DeliveryObservation): Promise<void> {
        if (failFirstPass && observation.app === 'review' && observation.id === 4201) {
          await fixture.record(observation);
          sinkCalls.push({ app: observation.app, id: observation.id, phase: 'commit-then-reject' });
          ackCommitted.resolve();
          await releaseAckFailure.promise;
          throw new Error('post-commit acknowledgement rejected');
        }
        if (failFirstPass && observation.app === 'review' && observation.id === 4202) {
          sinkCalls.push({
            app: observation.app,
            id: observation.id,
            phase: 'reject-before-commit',
          });
          throw new Error('pre-commit write rejected');
        }
        await fixture.record(observation);
        sinkCalls.push({ app: observation.app, id: observation.id, phase: 'ok' });
      },
    };

    const recordedMetrics: Array<readonly [App, DeliveryMetricOutcome, number]> = [];
    const completedTicks: Array<() => void> = [];
    const listCalls: App[] = [];

    const stop = startDeliverySchedule({
      clock: manualClock.clock,
      metrics: {
        record: async (app, outcome, value) => {
          recordedMetrics.push([app, outcome, value]);
          if (app === 'planner' && outcome === 'unavailable_work') {
            completedTicks.shift()?.();
          }
        },
      },
      list: async () => {
        throw new Error('readListing should be used instead of list');
      },
      readListing: async (app) => {
        listCalls.push(app);
        return { deliveries: listings[app].map((item) => ({ ...item })), complete: true };
      },
      sink,
      readHistory: historyStore.readHistory,
      claimAndRedrive,
      notifyAlert: async (alert) => {
        alerts.push(alert);
      },
      baseDelayMs: FIVE_MINUTES_MS,
      maxDelayMs: TEN_MINUTES_MS,
    });

    expect(manualClock.intervalMs()).toBe(FIVE_MINUTES_MS);

    // --- Tick 1 (t = 300,000 ms) ---
    // review:4201 commits to fixture and then hangs on ack before rejecting.
    // review:4202 rejects before committing (genuinely missed).
    // planner:4201 (same numeric ID as review:4201) commits cleanly and is due for retry.
    manualClock.setNow(FIVE_MINUTES_MS);
    const tick1Done = deferred();
    completedTicks.push(tick1Done.resolve);
    manualClock.fire();

    await ackCommitted.promise;
    // The row is durably visible in the fixture even while its ack is unresolved.
    expect(fixture.get('review', 4201)).toEqual({ app: 'review', ...reviewShared });
    expect(fixture.get('review', 4202)).toBeUndefined();
    expect(fixture.get('planner', 4201)).toBeUndefined();

    // An overlapping tick fired before the in-flight pass completes must be skipped.
    const listCallsBeforeOverlap = listCalls.length;
    manualClock.fire();
    expect(listCalls.length).toBe(listCallsBeforeOverlap);

    releaseAckFailure.resolve();
    await tick1Done.promise;
    await flushMicrotasks();

    expect(recordedMetrics.splice(0)).toEqual(
      formatExpectedMetrics({
        // observed=2, accepted=0 (4201 waits until 600s; 4202 unresolved), alerts=0, unavailable=3 (2 sink failures + 1 unresolved)
        review: [2, 0, 0, 3],
        // observed=1, accepted=1 (planner:4201 due at 300s), alerts=0, unavailable=0
        planner: [1, 1, 0, 0],
      }),
    );
    expect(fixture.values()).toEqual([
      { app: 'review', ...reviewShared },
      { app: 'planner', ...plannerShared },
    ]);
    expect(fixture.get('review', 4202)).toBeUndefined();
    expect(sentRequests).toEqual([{ app: 'planner', deliveryId: 4201, requestId: 'req-1' }]);
    expect(historyStore.snapshot('review', 4201).attempts).toHaveLength(2);
    expect(historyStore.snapshot('review', 4202).attempts).toHaveLength(1);
    expect(historyStore.snapshot('planner', 4201).attempts).toHaveLength(1);
    expect(historyStore.snapshot('planner', 4201).unresolvedRequestIds).toEqual(['req-1']);
    expect(alerts).toEqual([]);

    // --- Tick 2 (t = 600,000 ms) ---
    // Next five-minute pass replays both the committed row (review:4201, idempotent no-op)
    // and the genuinely missed row (review:4202, newly persisted).
    failFirstPass = false;
    manualClock.setNow(2 * FIVE_MINUTES_MS);
    const tick2Done = deferred();
    completedTicks.push(tick2Done.resolve);
    manualClock.fire();
    await tick2Done.promise;
    await flushMicrotasks();

    expect(recordedMetrics.splice(0)).toEqual(
      formatExpectedMetrics({
        // observed=2, accepted=1 (review:4201 backoff elapsed at 600s), alerts=0, unavailable=1 (review:4202 unresolved)
        review: [2, 1, 0, 1],
        // observed=1, accepted=0 (planner:4201 has unresolved req-1), alerts=0, unavailable=1
        planner: [1, 0, 0, 1],
      }),
    );
    expect(fixture.values()).toEqual([
      { app: 'review', ...reviewShared },
      { app: 'planner', ...plannerShared },
      { app: 'review', ...reviewMissed },
    ]);
    expect(sentRequests).toEqual([
      { app: 'planner', deliveryId: 4201, requestId: 'req-1' },
      { app: 'review', deliveryId: 4201, requestId: 'req-2' },
    ]);
    expect(historyStore.snapshot('review', 4201).attempts).toHaveLength(2);
    expect(historyStore.snapshot('review', 4201).unresolvedRequestIds).toEqual(['req-2']);
    expect(historyStore.snapshot('review', 4202).attempts).toHaveLength(1);
    expect(historyStore.snapshot('review', 4202).unresolvedRequestIds).toEqual([
      'rev-4202-pending',
    ]);
    expect(historyStore.snapshot('planner', 4201).attempts).toHaveLength(1);
    expect(historyStore.snapshot('planner', 4201).unresolvedRequestIds).toEqual(['req-1']);
    expect(alerts).toEqual([]);

    // --- Tick 3 (t = 900,000 ms) ---
    // Repeated replay of all three failed observations creates zero new confirmed attempts,
    // zero alerts (review:4201 remains at 2 confirmed failures, below the threshold of 3),
    // and zero duplicate redrive requests.
    manualClock.setNow(3 * FIVE_MINUTES_MS);
    const tick3Done = deferred();
    completedTicks.push(tick3Done.resolve);
    manualClock.fire();
    await tick3Done.promise;
    await flushMicrotasks();

    expect(recordedMetrics.splice(0)).toEqual(
      formatExpectedMetrics({
        // Both review deliveries are now unresolved.
        review: [2, 0, 0, 2],
        // planner:4201 remains unresolved.
        planner: [1, 0, 0, 1],
      }),
    );
    expect(fixture.values()).toEqual([
      { app: 'review', ...reviewShared },
      { app: 'planner', ...plannerShared },
      { app: 'review', ...reviewMissed },
    ]);
    expect(sentRequests).toHaveLength(2);
    expect(sinkCalls).toEqual([
      { app: 'review', id: 4201, phase: 'commit-then-reject' },
      { app: 'review', id: 4202, phase: 'reject-before-commit' },
      { app: 'planner', id: 4201, phase: 'ok' },
      { app: 'review', id: 4201, phase: 'ok' },
      { app: 'review', id: 4202, phase: 'ok' },
      { app: 'planner', id: 4201, phase: 'ok' },
      { app: 'review', id: 4201, phase: 'ok' },
      { app: 'review', id: 4202, phase: 'ok' },
      { app: 'planner', id: 4201, phase: 'ok' },
    ]);
    expect(historyStore.snapshot('review', 4201).attempts).toHaveLength(2);
    expect(historyStore.snapshot('review', 4202).attempts).toHaveLength(1);
    expect(historyStore.snapshot('planner', 4201).attempts).toHaveLength(1);
    expect(alerts).toEqual([]);

    await stop();
    expect(manualClock.isCleared()).toBe(true);
  });

  it('preserves a post-commit row and counts unavailable work when a later replay conflicts', async () => {
    const fixture = new InMemoryDeliveryStatusFixture();
    const manualClock = createManualClock(0);

    const initial: Delivery = {
      id: 4201,
      deliveredAt: '2026-01-01T00:00:00Z',
      statusCode: 502,
      redelivery: false,
    };
    const conflicting: Delivery = {
      ...initial,
      statusCode: 503,
    };

    let currentDelivery = initial;
    let rejectAfterCommit = true;

    const historyStore = makeHistoryStore([
      [
        'review',
        4201,
        { attempts: failedAttempts('rev-conflict', 2, 0), unresolvedRequestIds: [] },
      ],
    ]);
    const alerts: DeliveryAlert[] = [];
    const recordedMetrics: Array<readonly [App, DeliveryMetricOutcome, number]> = [];
    const completedTicks: Array<() => void> = [];

    const stop = startDeliverySchedule({
      clock: manualClock.clock,
      metrics: {
        record: async (app, outcome, value) => {
          recordedMetrics.push([app, outcome, value]);
          if (app === 'planner' && outcome === 'unavailable_work') {
            completedTicks.shift()?.();
          }
        },
      },
      list: async () => [],
      readListing: async (app) => ({
        deliveries: app === 'review' ? [{ ...currentDelivery }] : [],
        complete: true,
      }),
      sink: {
        record: async (observation) => {
          await fixture.record(observation);
          if (rejectAfterCommit) {
            rejectAfterCommit = false;
            throw new Error('post-commit acknowledgement rejected');
          }
        },
      },
      readHistory: historyStore.readHistory,
      claimAndRedrive: createClaimAndRedrive({
        store: { withDeliveryLock: historyStore.withDeliveryLock },
        sender: { send: async () => 'acknowledged' },
        clock: () => manualClock.now(),
        baseDelayMs: FIVE_MINUTES_MS,
        maxDelayMs: TEN_MINUTES_MS,
        createRequestId: () => 'conflict-req-1',
      }),
      notifyAlert: async (alert) => {
        alerts.push(alert);
      },
      baseDelayMs: FIVE_MINUTES_MS,
      maxDelayMs: TEN_MINUTES_MS,
    });

    // Tick 1 commits statusCode 502 and then rejects its ack.
    manualClock.setNow(FIVE_MINUTES_MS);
    const tick1Done = deferred();
    completedTicks.push(tick1Done.resolve);
    manualClock.fire();
    await tick1Done.promise;
    await flushMicrotasks();

    expect(fixture.get('review', 4201)).toEqual({ app: 'review', ...initial });
    expect(recordedMetrics.splice(0)).toEqual(
      formatExpectedMetrics({
        review: [1, 0, 0, 1],
        planner: [0, 0, 0, 0],
      }),
    );

    // Tick 2 replays statusCode 503. Fixture rejects the conflict and preserves 502.
    currentDelivery = conflicting;
    manualClock.setNow(2 * FIVE_MINUTES_MS);
    const tick2Done = deferred();
    completedTicks.push(tick2Done.resolve);
    manualClock.fire();
    await tick2Done.promise;
    await flushMicrotasks();

    expect(fixture.get('review', 4201)).toEqual({ app: 'review', ...initial });
    expect(recordedMetrics.splice(0)).toEqual(
      formatExpectedMetrics({
        // Conflict counts as unavailable_work; redrive still proceeds from authoritative history.
        review: [1, 1, 0, 1],
        planner: [0, 0, 0, 0],
      }),
    );
    expect(historyStore.snapshot('review', 4201).attempts).toHaveLength(2);
    expect(alerts).toEqual([]);

    await stop();
  });
});
