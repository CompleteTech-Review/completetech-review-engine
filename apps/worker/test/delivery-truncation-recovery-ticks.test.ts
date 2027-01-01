import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { decideDeliveryRedrive } from '../src/delivery-redrive-policy.js';
import type { DeliveryObservation, DeliveryStatusSink } from '../src/delivery-observations.js';
import {
  startDeliverySchedule,
  type DeliveryMetricOutcome,
  type DeliveryScheduleClock,
} from '../src/delivery-schedule.js';
import { InMemoryDeliveryStatusFixture } from '../src/delivery-status-fixture.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const BASE_DELAY_MS = 300_000;
const MAX_DELAY_MS = 600_000;
const INITIAL_NOW_MS = 1_000_000;

const SHARED_PRIMARY_ID = 9101;
const SHARED_OMITTED_ID = 9102;

const METRIC_OUTCOMES: readonly DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

const delivery = (id: number, statusCode: number, redelivery = false): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery,
});

function keyOf(app: App, deliveryId: number): string {
  return `${app}:${deliveryId}`;
}

function copyHistory(history: DeliveryHistory): DeliveryHistory {
  return {
    attempts: history.attempts.map((attempt) => ({ ...attempt })),
    unresolvedRequestIds: [...history.unresolvedRequestIds],
  };
}

interface TickRecord {
  statusWrites: DeliveryObservation[];
  metrics: Array<[App, DeliveryMetricOutcome, number]>;
  claims: Array<[App, number]>;
  alerts: DeliveryAlert[];
  historyReads: Array<[App, number]>;
}

function expectedMetrics(
  review: Record<DeliveryMetricOutcome, number>,
  planner: Record<DeliveryMetricOutcome, number>,
): Array<[App, DeliveryMetricOutcome, number]> {
  return [
    ...METRIC_OUTCOMES.map((outcome): [App, DeliveryMetricOutcome, number] => [
      'review',
      outcome,
      review[outcome],
    ]),
    ...METRIC_OUTCOMES.map((outcome): [App, DeliveryMetricOutcome, number] => [
      'planner',
      outcome,
      planner[outcome],
    ]),
  ];
}

function createHarness() {
  let now = INITIAL_NOW_MS;
  let requestSeq = 0;

  const listings = new Map<App, { deliveries: Delivery[]; complete: boolean }>([
    ['review', { deliveries: [delivery(SHARED_PRIMARY_ID, 500)], complete: false }],
    [
      'planner',
      {
        deliveries: [delivery(SHARED_PRIMARY_ID, 200), delivery(SHARED_OMITTED_ID, 503)],
        complete: true,
      },
    ],
  ]);

  const histories = new Map<string, DeliveryHistory>([
    [
      keyOf('review', SHARED_PRIMARY_ID),
      {
        attempts: [
          { attemptId: 'r-9101-a1', completedAt: 700_000, outcome: 'failed' },
          { attemptId: 'r-9101-a2', completedAt: 1_200_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      },
    ],
    [
      keyOf('review', SHARED_OMITTED_ID),
      {
        attempts: [
          { attemptId: 'r-9102-a1', completedAt: 900_000, outcome: 'failed' },
          { attemptId: 'r-9102-a2', completedAt: 1_300_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      },
    ],
    [
      keyOf('planner', SHARED_OMITTED_ID),
      {
        attempts: [
          { attemptId: 'p-9102-a1', completedAt: 500_000, outcome: 'failed' },
          { attemptId: 'p-9102-a2', completedAt: 600_000, outcome: 'failed' },
          { attemptId: 'p-9102-a3', completedAt: 700_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      },
    ],
  ]);

  const statusFixture = new InMemoryDeliveryStatusFixture();
  const intervals: number[] = [];

  let activeTick: TickRecord = {
    statusWrites: [],
    metrics: [],
    claims: [],
    alerts: [],
    historyReads: [],
  };

  const resetTick = (): void => {
    activeTick = {
      statusWrites: [],
      metrics: [],
      claims: [],
      alerts: [],
      historyReads: [],
    };
  };

  const sink: DeliveryStatusSink = {
    async record(observation) {
      activeTick.statusWrites.push({ ...observation });
      await statusFixture.record(observation);
    },
  };

  const list = vi.fn(async (_app: App): Promise<Delivery[]> => {
    throw new Error('legacy list must not be called when readListing is supplied');
  });

  const readListing = vi.fn(async (app: App) => {
    const entry = listings.get(app);
    if (!entry) throw new Error(`Missing listing for ${app}`);
    return {
      deliveries: entry.deliveries.map((item) => ({ ...item })),
      complete: entry.complete,
    };
  });

  const clock: DeliveryScheduleClock = {
    now: () => now,
    setInterval: (callback, milliseconds) => {
      intervals.push(milliseconds);
      return setInterval(callback, milliseconds);
    },
    clearInterval: (handle) => clearInterval(handle),
  };

  const advanceOneTick = async (): Promise<TickRecord> => {
    resetTick();
    now += FIVE_MINUTES_MS;
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    return activeTick;
  };

  const stop = startDeliverySchedule({
    clock,
    list,
    readListing,
    sink,
    readHistory: async (app, deliveryId) => {
      activeTick.historyReads.push([app, deliveryId]);
      const entry = histories.get(keyOf(app, deliveryId));
      return entry ? copyHistory(entry) : null;
    },
    claimAndRedrive: async (app, deliveryId) => {
      activeTick.claims.push([app, deliveryId]);
      const key = keyOf(app, deliveryId);
      const entry = histories.get(key);
      if (!entry) return 'unavailable';
      const decision = decideDeliveryRedrive({
        app,
        deliveryId,
        attempts: entry.attempts,
        unresolvedRequestIds: entry.unresolvedRequestIds,
        now,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      });
      if (decision.kind !== 'retry') return 'unavailable';
      requestSeq += 1;
      histories.set(key, {
        ...copyHistory(entry),
        unresolvedRequestIds: [...entry.unresolvedRequestIds, `${app}-req-${requestSeq}`],
      });
      return 'accepted';
    },
    notifyAlert: async (alert) => {
      activeTick.alerts.push({ ...alert });
    },
    metrics: {
      record: async (app, outcome, value) => {
        activeTick.metrics.push([app, outcome, value]);
      },
    },
    baseDelayMs: BASE_DELAY_MS,
    maxDelayMs: MAX_DELAY_MS,
  });

  return {
    stop,
    advanceOneTick,
    setListing: (app: App, deliveries: Delivery[], complete: boolean) => {
      listings.set(app, { deliveries, complete });
    },
    getHistory: (app: App, deliveryId: number) => histories.get(keyOf(app, deliveryId)),
    statusFixture,
    list,
    readListing,
    intervals,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('delivery truncation recovery across scheduled ticks', () => {
  it('recovers omitted review failures without fabricating success or crossing the alert threshold from repeated observations', async () => {
    vi.useFakeTimers();
    const h = createHarness();

    expect(h.intervals).toEqual([FIVE_MINUTES_MS]);
    expect(h.readListing).not.toHaveBeenCalled();

    // Tick 1 (1,300,000 ms): review is truncated (omits 9102); planner is complete with different results.
    const tick1 = await h.advanceOneTick();

    expect(h.list).not.toHaveBeenCalled();
    expect(tick1.statusWrites).toEqual([
      { app: 'review', ...delivery(SHARED_PRIMARY_ID, 500) },
      { app: 'planner', ...delivery(SHARED_PRIMARY_ID, 200) },
      { app: 'planner', ...delivery(SHARED_OMITTED_ID, 503) },
    ]);
    expect(h.statusFixture.get('review', SHARED_OMITTED_ID)).toBeUndefined();
    expect(tick1.historyReads).toEqual([
      ['review', SHARED_PRIMARY_ID],
      ['planner', SHARED_OMITTED_ID],
    ]);
    expect(tick1.claims).toEqual([['planner', SHARED_OMITTED_ID]]);
    expect(tick1.alerts).toEqual([
      { app: 'planner', deliveryId: SHARED_OMITTED_ID, failureCount: 3 },
    ]);
    expect(tick1.metrics).toEqual(
      expectedMetrics(
        {
          observed_failures: 1,
          accepted_requests: 0,
          alert_conditions: 0,
          unavailable_work: 1,
        },
        {
          observed_failures: 1,
          accepted_requests: 1,
          alert_conditions: 1,
          unavailable_work: 0,
        },
      ),
    );
    // Omitted review row has no recorded attempt outcome change.
    expect(h.getHistory('review', SHARED_OMITTED_ID)).toEqual({
      attempts: [
        { attemptId: 'r-9102-a1', completedAt: 900_000, outcome: 'failed' },
        { attemptId: 'r-9102-a2', completedAt: 1_300_000, outcome: 'failed' },
      ],
      unresolvedRequestIds: [],
    });

    // Tick 2 (1,600,000 ms): review listing is now complete and returns omitted 9102 alongside 9101.
    h.setListing(
      'review',
      [delivery(SHARED_PRIMARY_ID, 500), delivery(SHARED_OMITTED_ID, 502)],
      true,
    );
    const tick2 = await h.advanceOneTick();

    expect(tick2.statusWrites).toEqual([
      { app: 'review', ...delivery(SHARED_PRIMARY_ID, 500) },
      { app: 'review', ...delivery(SHARED_OMITTED_ID, 502) },
      { app: 'planner', ...delivery(SHARED_PRIMARY_ID, 200) },
      { app: 'planner', ...delivery(SHARED_OMITTED_ID, 503) },
    ]);
    expect(h.statusFixture.get('review', SHARED_OMITTED_ID)).toEqual({
      app: 'review',
      ...delivery(SHARED_OMITTED_ID, 502),
    });
    expect(h.statusFixture.get('planner', SHARED_OMITTED_ID)).toEqual({
      app: 'planner',
      ...delivery(SHARED_OMITTED_ID, 503),
    });
    expect(tick2.historyReads).toEqual([
      ['review', SHARED_PRIMARY_ID],
      ['review', SHARED_OMITTED_ID],
      ['planner', SHARED_OMITTED_ID],
    ]);
    // Both review deliveries are still within their 600,000 ms capped backoff window;
    // planner 9102 has an unresolved claim from tick 1 and remains suppressed.
    expect(tick2.claims).toEqual([]);
    expect(tick2.alerts).toEqual([
      { app: 'planner', deliveryId: SHARED_OMITTED_ID, failureCount: 3 },
    ]);
    expect(tick2.metrics).toEqual(
      expectedMetrics(
        {
          observed_failures: 2,
          accepted_requests: 0,
          alert_conditions: 0,
          unavailable_work: 0,
        },
        {
          observed_failures: 1,
          accepted_requests: 0,
          alert_conditions: 1,
          unavailable_work: 1,
        },
      ),
    );
    // Omitted 9102 is still treated as waiting, not succeeded, on its first complete observation.
    expect(
      decideDeliveryRedrive({
        app: 'review',
        deliveryId: SHARED_OMITTED_ID,
        ...h.getHistory('review', SHARED_OMITTED_ID)!,
        now: 1_600_000,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      }),
    ).toEqual({
      app: 'review',
      deliveryId: SHARED_OMITTED_ID,
      failureCount: 2,
      alert: false,
      kind: 'wait',
      retryAt: 1_900_000,
    });

    // Tick 3 (1,900,000 ms): review 9101 is observed a third time (still 2 confirmed failures, no alert)
    // and review 9102 reaches exact backoff expiry (1,300,000 + 600,000 === 1,900,000).
    const tick3 = await h.advanceOneTick();

    expect(tick3.statusWrites).toEqual([
      { app: 'review', ...delivery(SHARED_PRIMARY_ID, 500) },
      { app: 'review', ...delivery(SHARED_OMITTED_ID, 502) },
      { app: 'planner', ...delivery(SHARED_PRIMARY_ID, 200) },
      { app: 'planner', ...delivery(SHARED_OMITTED_ID, 503) },
    ]);
    expect(tick3.historyReads).toEqual([
      ['review', SHARED_PRIMARY_ID],
      ['review', SHARED_OMITTED_ID],
      ['planner', SHARED_OMITTED_ID],
    ]);
    expect(tick3.claims).toEqual([
      ['review', SHARED_PRIMARY_ID],
      ['review', SHARED_OMITTED_ID],
    ]);
    expect(tick3.alerts).toEqual([
      { app: 'planner', deliveryId: SHARED_OMITTED_ID, failureCount: 3 },
    ]);
    expect(tick3.metrics).toEqual(
      expectedMetrics(
        {
          observed_failures: 2,
          accepted_requests: 2,
          alert_conditions: 0,
          unavailable_work: 0,
        },
        {
          observed_failures: 1,
          accepted_requests: 0,
          alert_conditions: 1,
          unavailable_work: 1,
        },
      ),
    );
    expect(h.statusFixture.values()).toEqual([
      { app: 'review', ...delivery(SHARED_PRIMARY_ID, 500) },
      { app: 'planner', ...delivery(SHARED_PRIMARY_ID, 200) },
      { app: 'planner', ...delivery(SHARED_OMITTED_ID, 503) },
      { app: 'review', ...delivery(SHARED_OMITTED_ID, 502) },
    ]);

    // Stopping clears the five-minute interval so subsequent advances perform no work.
    await h.stop();
    const afterStop = await h.advanceOneTick();
    expect(afterStop.statusWrites).toEqual([]);
    expect(afterStop.historyReads).toEqual([]);
    expect(afterStop.claims).toEqual([]);
    expect(afterStop.alerts).toEqual([]);
    expect(afterStop.metrics).toEqual([]);
  });
});
