import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeliveryWindowReader } from '../../../packages/observability/test/support/delivery-window-reader.mjs';
import { startDeliverySchedule } from '../src/delivery-schedule.js';

const delivery = {
  id: 88421,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
};
const outcomes = ['observed_failures', 'accepted_requests', 'alert_conditions', 'unavailable_work'];

afterEach(() => vi.useRealTimers());

describe('five-minute delivery metric window replay', () => {
  it('exports collection snapshots for deduplicated, truncated, waiting, accepted, empty, and skipped ticks', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    const telemetry = createDeliveryWindowReader();
    let now = 0;
    let callback;
    let recorded = 0;
    let listingMode = 'initial';
    let listingWait;
    let releaseListing;
    let listingEntered;
    let holdFinalMeasurement = false;
    let finalMeasurementEntered;
    let releaseFinalMeasurement;
    const attempts = {
      review: [
        { attemptId: 'review-failure-1', completedAt: 0, outcome: 'failed' },
        { attemptId: 'review-failure-2', completedAt: 300_000, outcome: 'failed' },
      ],
      planner: [{ attemptId: 'planner-failure', completedAt: 0, outcome: 'failed' }],
    };
    const accepted = [];
    const stop = startDeliverySchedule({
      clock: {
        now: () => now,
        setInterval: (fn, milliseconds) => {
          expect(milliseconds).toBe(300_000);
          callback = fn;
          return 1;
        },
        clearInterval: () => {
          callback = undefined;
        },
      },
      metrics: {
        async record(app, outcome, value) {
          recorded++;
          if (holdFinalMeasurement && app === 'planner' && outcome === 'unavailable_work') {
            finalMeasurementEntered?.();
            await new Promise((resolve) => {
              releaseFinalMeasurement = resolve;
            });
          }
          return telemetry.metrics.record(app, outcome, value);
        },
      },
      list: async (app) => {
        if (listingMode === 'empty') return [];
        if (listingMode === 'truncated') return [];
        return app === 'review' ? [delivery, delivery] : [delivery, delivery];
      },
      readListing: async (app) => {
        if (listingMode === 'truncated' && app === 'planner') {
          if (listingWait) {
            listingEntered?.();
            await listingWait;
          }
          return { deliveries: [], complete: false };
        }
        if (listingMode === 'empty') return { deliveries: [], complete: true };
        return { deliveries: [delivery, delivery], complete: true };
      },
      sink: { record: async () => undefined },
      readHistory: async (app) => ({ attempts: attempts[app], unresolvedRequestIds: [] }),
      claimAndRedrive: async (app, id) => {
        accepted.push([app, id]);
        return 'accepted';
      },
      baseDelayMs: 300_000,
      maxDelayMs: 600_000,
    });

    let tickNumber = 0;
    const collectTick = async (at) => {
      tickNumber++;
      now = at;
      callback();
      // Each schedule run records eight app/outcome observations before completing.
      for (let index = 0; index < 1000; index++) {
        await Promise.resolve();
        if (recorded === tickNumber * 8) return telemetry.collect();
      }
      throw new Error('schedule tick did not reach metric collection');
    };
    const byKey = (snapshot) =>
      Object.fromEntries(
        snapshot.points.map((point) => [
          `${point.attributes.app}/${point.attributes.outcome}`,
          [point.count, point.sum],
        ]),
      );
    const expected = (count, review, planner) =>
      Object.fromEntries(
        ['review', 'planner'].flatMap((app) =>
          outcomes.map((outcome, index) => [
            `${app}/${outcome}`,
            [count, (app === 'review' ? review : planner)[index]],
          ]),
        ),
      );

    try {
      const first = await collectTick(300_000);
      expect(first.temporality).toBe('cumulative');
      expect(byKey(first)).toEqual(expected(1, [1, 0, 0, 0], [1, 1, 0, 0]));
      expect(accepted).toEqual([['planner', delivery.id]]);

      listingMode = 'truncated';
      listingWait = new Promise((resolve) => {
        releaseListing = resolve;
      });
      const entered = new Promise((resolve) => {
        listingEntered = resolve;
      });
      now = 600_000;
      callback();
      await entered;
      callback(); // busy tick is skipped and adds no histogram observations
      tickNumber++;
      releaseListing();
      listingWait = undefined;
      for (let index = 0; index < 1000; index++) {
        await Promise.resolve();
        if (recorded === tickNumber * 8) break;
      }
      const second = await telemetry.collect();
      expect(byKey(second)).toEqual(expected(2, [2, 0, 0, 0], [1, 1, 0, 1]));

      listingMode = 'initial';
      const third = await collectTick(900_000);
      expect(byKey(third)).toEqual(expected(3, [3, 1, 0, 0], [2, 2, 0, 1]));
      expect(accepted).toEqual([
        ['planner', delivery.id],
        ['review', delivery.id],
        ['planner', delivery.id],
      ]);

      listingMode = 'empty';
      tickNumber++;
      now = 1_200_000;
      holdFinalMeasurement = true;
      const finalEntered = new Promise((resolve) => {
        finalMeasurementEntered = resolve;
      });
      callback();
      await finalEntered;
      const stopping = stop();
      releaseFinalMeasurement();
      await stopping;
      const fourth = await telemetry.collect();
      expect(byKey(fourth)).toEqual(expected(4, [3, 1, 0, 0], [2, 2, 0, 1]));
      expect(fourth.points.every((point) => point.count === 4)).toBe(true);
      expect(fourth.points.map((point) => point.attributes)).toEqual(
        expect.arrayContaining(
          ['review', 'planner'].flatMap((app) => outcomes.map((outcome) => ({ app, outcome }))),
        ),
      );
      expect(
        fourth.points.every(
          (point) => Object.keys(point.attributes).sort().join(',') === 'app,outcome',
        ),
      ).toBe(true);
    } finally {
      await stop();
      await telemetry.shutdown();
    }
  });
});
