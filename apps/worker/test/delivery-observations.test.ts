import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { observeDeliveries, type DeliveryObservation } from '../src/delivery-observations.js';

const delivery = (id: number, statusCode: number): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

function sink() {
  const records = new Map<string, DeliveryObservation>();
  return {
    records,
    record: vi.fn(async (item: DeliveryObservation) => {
      records.set(`${item.app}:${item.id}`, item);
    }),
  };
}

describe('observeDeliveries', () => {
  it('records statuses and distinguishes app-qualified IDs across duplicate reads and replays', async () => {
    const store = sink();
    const list = vi.fn(async (app: App) =>
      app === 'review'
        ? [delivery(1, 200), delivery(1, 200), delivery(2, 500), delivery(3, 0)]
        : [delivery(1, 204), delivery(4, 302)],
    );
    const result = await observeDeliveries(list, store);
    await observeDeliveries(list, store);
    expect([...store.records.keys()]).toEqual([
      'review:1',
      'review:2',
      'review:3',
      'planner:1',
      'planner:4',
    ]);
    expect(result.review).toEqual({
      read: 'ok',
      observed: 4,
      recorded: 4,
      sinkFailed: 0,
      unsuccessful: [
        { app: 'review', ...delivery(2, 500) },
        { app: 'review', ...delivery(3, 0) },
      ],
    });
    expect(result.planner.unsuccessful).toEqual([{ app: 'planner', ...delivery(4, 302) }]);
    expect(list.mock.calls.map(([app]) => app)).toEqual(['review', 'planner', 'review', 'planner']);
  });

  it('continues after a listing failure and never infers health from an empty read', async () => {
    const store = sink();
    const result = await observeDeliveries(async (app) => {
      if (app === 'review') throw new Error('private');
      return [];
    }, store);
    expect(result.review).toEqual({
      read: 'failed',
      observed: 0,
      recorded: 0,
      sinkFailed: 0,
      unsuccessful: [],
    });
    expect(result.planner).toEqual({
      read: 'ok',
      observed: 0,
      recorded: 0,
      sinkFailed: 0,
      unsuccessful: [],
    });
    expect(store.record).not.toHaveBeenCalled();
  });

  it('reports sink failures without hiding failed statuses or stopping other writes and reads', async () => {
    const record = vi.fn(async (item: DeliveryObservation) => {
      if (item.id === 2) throw new Error('private');
    });
    const result = await observeDeliveries(
      async (app) => (app === 'review' ? [delivery(2, 503), delivery(3, 201)] : [delivery(4, 200)]),
      { record },
    );
    expect(result.review).toEqual({
      read: 'ok',
      observed: 2,
      recorded: 1,
      sinkFailed: 1,
      unsuccessful: [{ app: 'review', ...delivery(2, 503) }],
    });
    expect(result.planner.recorded).toBe(1);
    expect(record).toHaveBeenCalledTimes(3);
  });

  it('passes only the approved fields to the sink', async () => {
    const store = sink();
    await observeDeliveries(async () => [{ ...delivery(1, 200), payload: 'private' }], store);
    expect(store.record.mock.calls[0]?.[0]).toEqual({ app: 'review', ...delivery(1, 200) });
  });

  it('keeps unsuccessful observations unchanged when the sink mutates its input', async () => {
    const result = await observeDeliveries(
      async (app) => (app === 'review' ? [delivery(1, 503)] : [delivery(2, 500)]),
      {
        async record(item) {
          Object.assign(item, { statusCode: 200, tenantReference: 'private' });
          if (item.app === 'planner') throw new Error('private');
        },
      },
    );
    expect(result.review.unsuccessful).toEqual([{ app: 'review', ...delivery(1, 503) }]);
    expect(result.planner.unsuccessful).toEqual([{ app: 'planner', ...delivery(2, 500) }]);
    expect(result.review.recorded).toBe(1);
    expect(result.planner.sinkFailed).toBe(1);
  });
});
