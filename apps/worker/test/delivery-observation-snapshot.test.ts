import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { observeDeliveries, type DeliveryObservation } from '../src/delivery-observations.js';

const delivery = (id: number, statusCode: number): Delivery => ({
  id,
  statusCode,
  deliveredAt: `2026-01-0${id}T00:00:00Z`,
  redelivery: false,
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('observeDeliveries listing snapshots', () => {
  it('preserves each bounded listing across pending and failed sink writes', async () => {
    const listings: Record<App, Delivery[]> = {
      review: [delivery(1, 503), delivery(2, 200), delivery(3, 500)],
      planner: [delivery(4, 201), delivery(5, 302), delivery(6, 204)],
    };
    const originals = {
      review: listings.review.map((item) => ({ app: 'review' as const, ...item })),
      planner: listings.planner.map((item) => ({ app: 'planner' as const, ...item })),
    };
    const started: Record<App, ReturnType<typeof deferred>> = {
      review: deferred(),
      planner: deferred(),
    };
    const release: Record<App, ReturnType<typeof deferred>> = {
      review: deferred(),
      planner: deferred(),
    };
    const records: DeliveryObservation[] = [];
    const sink = {
      async record(observation: DeliveryObservation) {
        records.push({ ...observation });
        if (observation.id === (observation.app === 'review' ? 1 : 4)) {
          started[observation.app].resolve();
          await release[observation.app].promise;
          throw new Error('sink unavailable');
        }
      },
    };

    const resultPromise = observeDeliveries(async (app) => listings[app], sink);

    await started.review.promise;
    listings.review[1]!.statusCode = 503;
    listings.review.splice(2, 1);
    listings.review.push(delivery(7, 500));
    release.review.resolve();

    await started.planner.promise;
    listings.planner[1]!.statusCode = 204;
    listings.planner.splice(2, 1);
    listings.planner.push(delivery(8, 500));
    release.planner.resolve();

    const result = await resultPromise;
    expect(records).toEqual([...originals.review, ...originals.planner]);
    expect(result.review).toEqual({
      read: 'ok',
      observed: 3,
      recorded: 2,
      sinkFailed: 1,
      unsuccessful: [originals.review[0], originals.review[2]],
    });
    expect(result.planner).toEqual({
      read: 'ok',
      observed: 3,
      recorded: 2,
      sinkFailed: 1,
      unsuccessful: [originals.planner[1]],
    });
  });
});
