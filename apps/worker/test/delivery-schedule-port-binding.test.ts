import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  startDeliverySchedule,
  type DeliveryMetricOutcome,
  type DeliveryScheduleClock,
  type DeliveryScheduleInput,
} from '../src/delivery-schedule.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';
import type { DeliveryObservation } from '../src/delivery-observations.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeClock implements DeliveryScheduleClock {
  private nextId = 1;
  private readonly intervals = new Map<number, { fn: () => void; ms: number; nextRunAt: number }>();
  currentTime: number;
  readonly nowCalls: number[] = [];
  readonly setCalls: Array<{ handle: number; ms: number }> = [];
  readonly clearCalls: number[] = [];
  receiverViolations = 0;

  constructor(
    initialTime: number,
    private readonly expectedSelf?: object,
  ) {
    this.currentTime = initialTime;
  }

  now(): number {
    if (this !== (this.expectedSelf ?? this)) this.receiverViolations++;
    this.nowCalls.push(this.currentTime);
    return this.currentTime;
  }

  setInterval(callback: () => void, milliseconds: number): ReturnType<typeof setInterval> {
    if (this !== (this.expectedSelf ?? this)) this.receiverViolations++;
    const handle = this.nextId++;
    this.intervals.set(handle, {
      fn: callback,
      ms: milliseconds,
      nextRunAt: this.currentTime + milliseconds,
    });
    this.setCalls.push({ handle, ms: milliseconds });
    return handle as unknown as ReturnType<typeof setInterval>;
  }

  clearInterval(handle: ReturnType<typeof setInterval>): void {
    if (this !== (this.expectedSelf ?? this)) this.receiverViolations++;
    const id = handle as unknown as number;
    this.clearCalls.push(id);
    this.intervals.delete(id);
  }

  async tick(ms: number): Promise<void> {
    this.currentTime += ms;
    for (const entry of [...this.intervals.values()]) {
      if (this.currentTime >= entry.nextRunAt) {
        entry.nextRunAt = this.currentTime + entry.ms;
        entry.fn();
      }
    }
    for (let i = 0; i < 16; i++) {
      await Promise.resolve();
    }
  }
}

function makeDelivery(id: number, statusCode: number): Delivery {
  return {
    id,
    statusCode,
    deliveredAt: '2026-01-01T00:00:00Z',
    redelivery: false,
  };
}

function makeHistory(attemptCount: number, lastCompletedAt: number): DeliveryHistory {
  return {
    attempts: Array.from({ length: attemptCount }, (_, index) => ({
      attemptId: `attempt-${index + 1}`,
      completedAt: lastCompletedAt - (attemptCount - 1 - index) * 10,
      outcome: 'failed' as const,
    })),
    unresolvedRequestIds: [],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('delivery schedule port binding', () => {
  it('binds clock, reader, sink, policy, alerts and metrics across two suspended ticks', async () => {
    const originalClock = new FakeClock(100_000);
    const decoyClock = new FakeClock(999_999);
    const originalEvents: string[] = [];
    const decoyEvents: string[] = [];
    const metricRecords: Array<{ app: App; outcome: DeliveryMetricOutcome; value: number }> = [];
    const sinkRecords: DeliveryObservation[] = [];
    const alerts: DeliveryAlert[] = [];
    let metricReceiverViolations = 0;
    let sinkReceiverViolations = 0;
    let inputReceiverViolations = 0;
    let threwSyncMetric = false;

    const originalMetrics = {
      record: async function (
        this: unknown,
        app: App,
        outcome: DeliveryMetricOutcome,
        value: number,
      ): Promise<void> {
        if (this !== originalMetrics) metricReceiverViolations++;
        metricRecords.push({ app, outcome, value });
        if (!threwSyncMetric && app === 'review' && outcome === 'observed_failures') {
          threwSyncMetric = true;
          throw new Error('sync-style metric failure');
        }
      },
    };
    const decoyMetrics = {
      record: async (app: App, outcome: DeliveryMetricOutcome, value: number): Promise<void> => {
        decoyEvents.push(`metrics:${app}:${outcome}:${value}`);
      },
    };

    const originalSink = {
      record: async function (this: unknown, observation: DeliveryObservation): Promise<void> {
        if (this !== originalSink) sinkReceiverViolations++;
        sinkRecords.push(observation);
      },
    };
    const decoySink = {
      record: async (observation: DeliveryObservation): Promise<void> => {
        decoyEvents.push(`sink:${observation.app}:${observation.id}`);
      },
    };

    const firstReviewListing = deferred<{ deliveries: Delivery[]; complete: boolean }>();
    let reviewReadCount = 0;

    const input: DeliveryScheduleInput = {
      clock: originalClock,
      metrics: originalMetrics,
      sink: originalSink,
      baseDelayMs: 1_000,
      maxDelayMs: 10_000,
      async list(app: App): Promise<Delivery[]> {
        originalEvents.push(`list:${app}`);
        return [];
      },
      async readListing(app: App): Promise<{ deliveries: Delivery[]; complete: boolean }> {
        if (this !== input) inputReceiverViolations++;
        originalEvents.push(`readListing:${app}`);
        if (app === 'review') {
          reviewReadCount++;
          if (reviewReadCount === 1) return firstReviewListing.promise;
          return { deliveries: [makeDelivery(111, 500)], complete: true };
        }
        return { deliveries: [makeDelivery(222, 502)], complete: false };
      },
      async readHistory(app: App, deliveryId: number): Promise<DeliveryHistory> {
        if (this !== input) inputReceiverViolations++;
        originalEvents.push(`readHistory:${app}:${deliveryId}`);
        // Review has 3 failures (triggers alert + retry), planner has 1 failure (retry under original delay).
        return app === 'review' ? makeHistory(3, 90_000) : makeHistory(1, 95_000);
      },
      async claimAndRedrive(app: App, deliveryId: number): Promise<'accepted' | 'unavailable'> {
        if (this !== input) inputReceiverViolations++;
        originalEvents.push(`claim:${app}:${deliveryId}`);
        return 'accepted';
      },
      notifyAlert(alert: DeliveryAlert): void {
        if (this !== input) inputReceiverViolations++;
        alerts.push(alert);
        originalEvents.push(`alert:${alert.app}:${alert.deliveryId}:${alert.failureCount}`);
      },
    };

    const stop = startDeliverySchedule(input);
    expect(originalClock.setCalls).toEqual([{ handle: 1, ms: 5 * 60 * 1000 }]);

    // Five-minute cadence: nothing runs before 300_000ms.
    await originalClock.tick(299_999);
    expect(originalEvents).toEqual([]);

    // Trigger first tick; review listing stays suspended while caller mutates everything.
    await originalClock.tick(1);
    expect(originalEvents).toEqual(['readListing:review']);

    // Mutate all input properties and original port methods after start.
    const originalNow = originalClock.now;
    const originalSetInterval = originalClock.setInterval;
    const originalClearInterval = originalClock.clearInterval;
    originalClock.now = () => {
      decoyEvents.push('mutated-original-clock:now');
      return 0;
    };
    originalClock.setInterval = () => {
      decoyEvents.push('mutated-original-clock:setInterval');
      return 999 as unknown as ReturnType<typeof setInterval>;
    };
    originalClock.clearInterval = () => {
      decoyEvents.push('mutated-original-clock:clearInterval');
    };
    originalMetrics.record = async (app, outcome, value) => {
      decoyEvents.push(`mutated-original-metrics:${app}:${outcome}:${value}`);
    };
    originalSink.record = async (obs) => {
      decoyEvents.push(`mutated-original-sink:${obs.app}:${obs.id}`);
    };

    input.clock = decoyClock;
    input.metrics = decoyMetrics;
    input.sink = decoySink;
    input.baseDelayMs = 999_999_999;
    input.maxDelayMs = 999_999_999;
    input.list = async (app) => {
      decoyEvents.push(`decoy-list:${app}`);
      return [];
    };
    input.readListing = async (app) => {
      decoyEvents.push(`decoy-readListing:${app}`);
      return { deliveries: [], complete: true };
    };
    input.readHistory = async (app, id) => {
      decoyEvents.push(`decoy-history:${app}:${id}`);
      return null;
    };
    input.claimAndRedrive = async (app, id) => {
      decoyEvents.push(`decoy-claim:${app}:${id}`);
      return 'unavailable';
    };
    input.notifyAlert = (alert) => {
      decoyEvents.push(`decoy-alert:${alert.app}:${alert.deliveryId}`);
    };

    // Release the suspended first review listing.
    firstReviewListing.resolve({ deliveries: [makeDelivery(111, 500)], complete: true });
    await vi.waitFor(() => {
      expect(
        metricRecords.filter((m) => m.app === 'planner' && m.outcome === 'unavailable_work'),
      ).toHaveLength(1);
    });

    // Trigger second tick using the original clock interval.
    await originalClock.tick(5 * 60 * 1000);
    await vi.waitFor(() => {
      expect(
        metricRecords.filter((m) => m.app === 'planner' && m.outcome === 'unavailable_work'),
      ).toHaveLength(2);
    });

    // Stop must call the original clearInterval bound to originalClock with handle 1 exactly once.
    await stop();
    await stop();

    expect(originalClock.clearCalls).toEqual([1]);
    expect(decoyClock.clearCalls).toEqual([]);
    expect(decoyEvents).toEqual([]);
    expect(originalClock.receiverViolations).toBe(0);
    expect(metricReceiverViolations).toBe(0);
    expect(sinkReceiverViolations).toBe(0);
    expect(inputReceiverViolations).toBe(0);

    // Completeness-aware reader preference retained; list never called.
    expect(originalEvents.filter((e) => e.startsWith('list:'))).toEqual([]);
    expect(originalEvents.filter((e) => e === 'readListing:review')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'readListing:planner')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'readHistory:review:111')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'readHistory:planner:222')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'claim:review:111')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'claim:planner:222')).toHaveLength(2);
    expect(alerts).toEqual([
      { app: 'review', deliveryId: 111, failureCount: 3 },
      { app: 'review', deliveryId: 111, failureCount: 3 },
    ]);
    expect(sinkRecords.map((s) => `${s.app}:${s.id}`)).toEqual([
      'review:111',
      'planner:222',
      'review:111',
      'planner:222',
    ]);

    // Planner's incomplete listing is counted as unavailable_work on both ticks.
    expect(
      metricRecords.filter((m) => m.app === 'planner' && m.outcome === 'unavailable_work'),
    ).toEqual([
      { app: 'planner', outcome: 'unavailable_work', value: 1 },
      { app: 'planner', outcome: 'unavailable_work', value: 1 },
    ]);
    // Review's metric sink still received all remaining metrics after throwing on observed_failures.
    expect(
      metricRecords.filter((m) => m.app === 'review' && m.outcome === 'accepted_requests'),
    ).toEqual([
      { app: 'review', outcome: 'accepted_requests', value: 1 },
      { app: 'review', outcome: 'accepted_requests', value: 1 },
    ]);
    expect(
      metricRecords.filter((m) => m.app === 'review' && m.outcome === 'alert_conditions'),
    ).toEqual([
      { app: 'review', outcome: 'alert_conditions', value: 1 },
      { app: 'review', outcome: 'alert_conditions', value: 1 },
    ]);

    // Restore references just to keep linter happy.
    void originalNow;
    void originalSetInterval;
    void originalClearInterval;
  });

  it('keeps legacy list-only callers on list and ignores later-added readListing or notifyAlert', async () => {
    const originalClock = new FakeClock(50_000);
    const decoyClock = new FakeClock(999_999);
    const originalEvents: string[] = [];
    const decoyEvents: string[] = [];
    const metricRecords: Array<{ app: App; outcome: DeliveryMetricOutcome; value: number }> = [];
    const firstReview = deferred<Delivery[]>();
    let reviewListCalls = 0;

    const input: DeliveryScheduleInput = {
      clock: originalClock,
      metrics: {
        async record(app, outcome, value) {
          metricRecords.push({ app, outcome, value });
        },
      },
      sink: {
        async record(obs) {
          originalEvents.push(`sink:${obs.app}:${obs.id}`);
        },
      },
      baseDelayMs: 500,
      maxDelayMs: 5_000,
      async list(app: App): Promise<Delivery[]> {
        originalEvents.push(`list:${app}`);
        if (app === 'review') {
          reviewListCalls++;
          if (reviewListCalls === 1) return firstReview.promise;
          return [makeDelivery(301, 503)];
        }
        return [makeDelivery(302, 504)];
      },
      async readHistory(app: App, id: number): Promise<DeliveryHistory> {
        originalEvents.push(`history:${app}:${id}`);
        return makeHistory(3, 40_000);
      },
      async claimAndRedrive(app: App, id: number): Promise<'accepted'> {
        originalEvents.push(`claim:${app}:${id}`);
        return 'accepted';
      },
    };

    const stop = startDeliverySchedule(input);
    await originalClock.tick(5 * 60 * 1000);
    expect(originalEvents).toEqual(['list:review']);

    // Mutate after start: attach readListing and notifyAlert, replace all other ports.
    input.clock = decoyClock;
    input.readListing = async (app) => {
      decoyEvents.push(`readListing:${app}`);
      return { deliveries: [], complete: true };
    };
    input.notifyAlert = (alert) => {
      decoyEvents.push(`alert:${alert.app}:${alert.deliveryId}`);
    };
    input.list = async (app) => {
      decoyEvents.push(`list:${app}`);
      return [];
    };
    input.sink = {
      async record(obs) {
        decoyEvents.push(`sink:${obs.app}:${obs.id}`);
      },
    };
    input.readHistory = async (app, id) => {
      decoyEvents.push(`history:${app}:${id}`);
      return null;
    };
    input.claimAndRedrive = async (app, id) => {
      decoyEvents.push(`claim:${app}:${id}`);
      return 'unavailable';
    };
    input.metrics = {
      async record(app, outcome, value) {
        decoyEvents.push(`metrics:${app}:${outcome}:${value}`);
      },
    };
    input.baseDelayMs = 999_999_999;
    input.maxDelayMs = 999_999_999;

    firstReview.resolve([makeDelivery(301, 503)]);
    await vi.waitFor(() => {
      expect(
        metricRecords.filter((m) => m.app === 'planner' && m.outcome === 'accepted_requests'),
      ).toHaveLength(1);
    });

    await originalClock.tick(5 * 60 * 1000);
    await vi.waitFor(() => {
      expect(
        metricRecords.filter((m) => m.app === 'planner' && m.outcome === 'accepted_requests'),
      ).toHaveLength(2);
    });

    await stop();

    expect(decoyEvents).toEqual([]);
    expect(originalClock.clearCalls).toEqual([1]);
    expect(decoyClock.clearCalls).toEqual([]);
    expect(originalEvents.filter((e) => e === 'list:review')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'list:planner')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'claim:review:301')).toHaveLength(2);
    expect(originalEvents.filter((e) => e === 'claim:planner:302')).toHaveLength(2);
    expect(
      metricRecords.filter((m) => m.app === 'review' && m.outcome === 'alert_conditions'),
    ).toEqual([
      { app: 'review', outcome: 'alert_conditions', value: 1 },
      { app: 'review', outcome: 'alert_conditions', value: 1 },
    ]);
  });

  it('captures backoff delay settings at start so later mutation cannot bypass or suppress retry', async () => {
    const originalClock = new FakeClock(0);
    const claims: string[] = [];
    const metricRecords: Array<{ app: App; outcome: DeliveryMetricOutcome; value: number }> = [];

    // Delivery failed 1 second before the first tick (at 299_000ms).
    // With baseDelayMs: 600_000, backoff has NOT elapsed at tick 1 (300_000ms).
    const input: DeliveryScheduleInput = {
      clock: originalClock,
      metrics: {
        async record(app, outcome, value) {
          metricRecords.push({ app, outcome, value });
        },
      },
      sink: { async record() {} },
      baseDelayMs: 600_000,
      maxDelayMs: 1_200_000,
      async list(app) {
        return app === 'review' ? [makeDelivery(401, 500)] : [];
      },
      async readHistory() {
        return makeHistory(1, 299_000);
      },
      async claimAndRedrive(app, id) {
        claims.push(`${app}:${id}`);
        return 'accepted';
      },
    };

    const stop = startDeliverySchedule(input);
    // Shrink delays dramatically after start.
    input.baseDelayMs = 1;
    input.maxDelayMs = 2;

    await originalClock.tick(5 * 60 * 1000);
    await vi.waitFor(() => {
      expect(
        metricRecords.filter((m) => m.app === 'planner' && m.outcome === 'unavailable_work'),
      ).toHaveLength(1);
    });
    expect(claims).toEqual([]);

    await stop();
    expect(originalClock.clearCalls).toEqual([1]);
  });

  it('isolates synchronous throws and rejected promises from the bound metrics sink', async () => {
    const originalClock = new FakeClock(10_000);
    const calls: string[] = [];

    const input: DeliveryScheduleInput = {
      clock: originalClock,
      metrics: {
        record(app, outcome, value) {
          calls.push(`${app}:${outcome}:${value}`);
          if (outcome === 'observed_failures' && app === 'review') {
            throw new Error('sync boom');
          }
          if (outcome === 'observed_failures' && app === 'planner') {
            return Promise.reject(new Error('async boom'));
          }
          return Promise.resolve();
        },
      },
      sink: { async record() {} },
      baseDelayMs: 1,
      maxDelayMs: 2,
      async list(app) {
        return app === 'review' ? [makeDelivery(501, 500)] : [];
      },
      async readHistory() {
        return makeHistory(1, 0);
      },
      async claimAndRedrive() {
        return 'accepted';
      },
    };

    const stop = startDeliverySchedule(input);
    await originalClock.tick(5 * 60 * 1000);
    await vi.waitFor(() => {
      expect(calls).toContain('planner:unavailable_work:0');
    });

    await stop();
    expect(calls).toContain('review:observed_failures:1');
    expect(calls).toContain('review:accepted_requests:1');
    expect(calls).toContain('planner:observed_failures:0');
    expect(calls).toContain('planner:unavailable_work:0');
    expect(originalClock.clearCalls).toEqual([1]);
  });
});
