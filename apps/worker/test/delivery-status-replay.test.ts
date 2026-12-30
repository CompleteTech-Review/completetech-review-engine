import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { InMemoryDeliveryStatusFixture } from '../src/delivery-status-fixture.js';
import { observeDeliveries } from '../src/delivery-observations.js';
import { sweepDeliveries } from '../src/delivery-sweep.js';

const delivery = (id: number, statusCode = 200): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

describe('in-memory delivery status replay fixture', () => {
  it('treats repeated pages and sweeps as idempotent and scopes numeric IDs by app', async () => {
    const fixture = new InMemoryDeliveryStatusFixture();
    const page = async (app: App) => {
      const item = delivery(1, app === 'review' ? 200 : 204);
      return [item, { ...item }];
    };

    await observeDeliveries(page, fixture);
    await observeDeliveries(page, fixture);

    const sweepInput = {
      list: page,
      sink: fixture,
      readHistory: async () => ({ attempts: [], unresolvedRequestIds: [] }),
      claimAndRedrive: async () => 'unavailable' as const,
      now: 10,
      baseDelayMs: 100,
      maxDelayMs: 1000,
    };
    await sweepDeliveries(sweepInput);
    await sweepDeliveries(sweepInput);

    expect(fixture.values()).toEqual([
      { app: 'review', ...delivery(1, 200) },
      { app: 'planner', ...delivery(1, 204) },
    ]);
  });

  it('reports conflicts through sink failures, preserves evidence and accepts later valid work', async () => {
    const fixture = new InMemoryDeliveryStatusFixture();
    await fixture.record({ app: 'review', ...delivery(7, 200) });
    const result = await observeDeliveries(
      async (app) => (app === 'review' ? [delivery(7, 503), delivery(8, 201)] : []),
      fixture,
    );

    expect(result.review.sinkFailed).toBe(1);
    expect(result.review.recorded).toBe(1);
    expect(fixture.get('review', 7)).toEqual({ app: 'review', ...delivery(7, 200) });
    expect(fixture.get('review', 8)).toEqual({ app: 'review', ...delivery(8, 201) });
  });

  it('copies projected values on write and read', async () => {
    const fixture = new InMemoryDeliveryStatusFixture();
    const input = { app: 'review' as const, ...delivery(9, 201), payload: 'discard me' };
    await fixture.record(input);
    input.statusCode = 500;
    const read = fixture.get('review', 9);
    expect(read).toEqual({ app: 'review', ...delivery(9, 201) });
    if (read) read.statusCode = 500;
    expect(fixture.get('review', 9)).toEqual({ app: 'review', ...delivery(9, 201) });
    expect(fixture.values()).toEqual([{ app: 'review', ...delivery(9, 201) }]);
  });
});
