import { describe, expect, it, vi } from 'vitest';
import type { App } from '@ctr/github-app';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeClock() {
  let callback: (() => void) | undefined;
  let now = 0;
  return {
    clock: {
      now: () => now,
      setInterval: vi.fn((next: () => void, milliseconds: number) => {
        expect(milliseconds).toBe(300_000);
        callback = next;
        return null as unknown as ReturnType<typeof setInterval>;
      }),
      clearInterval: vi.fn(() => {
        callback = undefined;
      }),
    },
    tick: (at: number) => {
      now = at;
      callback?.();
    },
  };
}

async function flush() {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
}

const emptyComplete = { deliveries: [], complete: true };

describe('scheduled delivery listing coverage', () => {
  it('attributes a partial review listing to review and records zero after a complete interval', async () => {
    const timer = fakeClock();
    const reviewListings = [{ deliveries: [], complete: false }, emptyComplete];
    const readListing = vi.fn(async (app: App) =>
      app === 'review' ? reviewListings.shift()! : emptyComplete,
    );
    const records: Array<[App, DeliveryMetricOutcome, number]> = [];
    const completed: Array<() => void> = [];
    const stop = startDeliverySchedule({
      clock: timer.clock,
      metrics: {
        record: async (app, outcome, value) => {
          records.push([app, outcome, value]);
          if (app === 'planner' && outcome === 'unavailable_work') completed.shift()?.();
        },
      },
      list: vi.fn(async () => []),
      readListing,
      sink: { record: async () => {} },
      readHistory: async () => null,
      claimAndRedrive: async () => 'accepted',
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    const intervalDone = () => new Promise<void>((resolve) => completed.push(resolve));
    const firstDone = intervalDone();
    timer.tick(300_000);
    await firstDone;
    await flush();
    const secondDone = intervalDone();
    timer.tick(600_000);
    await secondDone;
    await flush();

    expect(readListing.mock.calls.map(([app]) => app)).toEqual([
      'review',
      'planner',
      'review',
      'planner',
    ]);
    expect(records.filter(([, outcome]) => outcome === 'unavailable_work')).toEqual([
      ['review', 'unavailable_work', 1],
      ['planner', 'unavailable_work', 0],
      ['review', 'unavailable_work', 0],
      ['planner', 'unavailable_work', 0],
    ]);
    await stop();
  });

  it('skips a tick during a delayed read and waits when stopped during the final metric', async () => {
    const timer = fakeClock();
    const delayedRead = deferred<typeof emptyComplete>();
    const readStarted = deferred<void>();
    const plannerReadStarted = deferred<void>();
    const readListing = vi.fn(async (app: App) => {
      if (app === 'review' && readListing.mock.calls.length === 1) {
        readStarted.resolve();
        return delayedRead.promise;
      }
      if (app === 'planner') plannerReadStarted.resolve();
      return emptyComplete;
    });
    const finalMetricStarted = deferred<void>();
    const releaseFinalMetric = deferred<void>();
    let holdFinalMetric = false;
    const stop = startDeliverySchedule({
      clock: timer.clock,
      metrics: {
        async record(app, outcome) {
          if (holdFinalMetric && app === 'planner' && outcome === 'unavailable_work') {
            finalMetricStarted.resolve();
            await releaseFinalMetric.promise;
          }
        },
      },
      list: vi.fn(async () => []),
      readListing,
      sink: { record: async () => {} },
      readHistory: async () => null,
      claimAndRedrive: async () => 'accepted',
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    timer.tick(300_000);
    await readStarted.promise;
    timer.tick(600_000);
    expect(readListing).toHaveBeenCalledTimes(1);
    delayedRead.resolve(emptyComplete);
    await plannerReadStarted.promise;
    await flush();
    expect(readListing.mock.calls.map(([app]) => app)).toEqual(['review', 'planner']);

    holdFinalMetric = true;
    timer.tick(900_000);
    await finalMetricStarted.promise;
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await flush();
    expect(stopped).toBe(false);
    releaseFinalMetric.resolve();
    await stopping;
    expect(stopped).toBe(true);
    expect(readListing.mock.calls.map(([app]) => app)).toEqual([
      'review',
      'planner',
      'review',
      'planner',
    ]);
  });
});
