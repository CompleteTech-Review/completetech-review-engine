import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  observeDeliveriesWithCompleteness,
  type DeliveryObservation,
} from '../src/delivery-observations.js';

const delivery = (id: number, statusCode: number): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

describe('delivery listing coverage observations', () => {
  it('reports truncation per app while preserving rows and an empty complete read', async () => {
    const record = vi.fn(async (_item: DeliveryObservation) => {});
    const reader = vi.fn(async (app: App) =>
      app === 'review'
        ? { deliveries: [delivery(1, 503), delivery(1, 503)], complete: false }
        : { deliveries: [], complete: true },
    );

    const result = await observeDeliveriesWithCompleteness(reader, { record });

    expect(result).toEqual({
      review: {
        read: 'truncated',
        observed: 2,
        recorded: 2,
        sinkFailed: 0,
        unsuccessful: [
          { app: 'review', ...delivery(1, 503) },
          { app: 'review', ...delivery(1, 503) },
        ],
      },
      planner: {
        read: 'ok',
        observed: 0,
        recorded: 0,
        sinkFailed: 0,
        unsuccessful: [],
      },
    });
    expect(reader.mock.calls.map(([app]) => app)).toEqual(['review', 'planner']);
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('keeps validated unsuccessful rows and counts sink failures on a truncated read', async () => {
    const record = vi.fn(async (item: DeliveryObservation) => {
      Object.assign(item, { statusCode: 204, privateField: true });
      if (item.id === 2) throw new Error('private');
    });

    const result = await observeDeliveriesWithCompleteness(
      async (app) =>
        app === 'review'
          ? { deliveries: [delivery(2, 500), delivery(3, 204)], complete: false }
          : { deliveries: [], complete: true },
      { record },
    );

    expect(result.review).toEqual({
      read: 'truncated',
      observed: 2,
      recorded: 1,
      sinkFailed: 1,
      unsuccessful: [{ app: 'review', ...delivery(2, 500) }],
    });
    expect(result.planner.read).toBe('ok');
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('reports a rejected reader independently without inferring attempts from omissions', async () => {
    const record = vi.fn(async (_item: DeliveryObservation) => {});
    const result = await observeDeliveriesWithCompleteness(
      async (app) => {
        if (app === 'review') throw new Error('private');
        return { deliveries: [], complete: true };
      },
      { record },
    );

    expect(result.review).toEqual({
      read: 'failed',
      observed: 0,
      recorded: 0,
      sinkFailed: 0,
      unsuccessful: [],
    });
    expect(result.planner.read).toBe('ok');
    expect(record).not.toHaveBeenCalled();
  });
});
