import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  sweepDeliveries,
  type DeliveryAlert,
  type DeliveryHistory,
} from '../src/delivery-sweep.js';
import type { DeliveryObservation } from '../src/delivery-observations.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';

const delivery = (id: number, statusCode = 500): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

const failure = (attemptId: string, completedAt = 1000): ConfirmedDeliveryAttempt => ({
  attemptId,
  completedAt,
  outcome: 'failed',
});

const history = (
  attempts: ConfirmedDeliveryAttempt[] = [failure('a')],
  unresolvedRequestIds: string[] = [],
): DeliveryHistory => ({ attempts, unresolvedRequestIds });

function createPorts(now = 1100) {
  const list = vi.fn(async (_app: App): Promise<Delivery[]> => {
    throw new Error('legacy list should not be called when readListing is provided');
  });
  const recorded: DeliveryObservation[] = [];
  const sink = {
    record: vi.fn(async (observation: DeliveryObservation) => {
      recorded.push(observation);
    }),
  };
  const readHistoryCalls: Array<[App, number]> = [];
  const readHistory = vi.fn(async (app: App, id: number): Promise<DeliveryHistory | null> => {
    readHistoryCalls.push([app, id]);
    return history();
  });
  const claimCalls: Array<[App, number]> = [];
  const claimAndRedrive = vi.fn(
    async (app: App, id: number): Promise<'accepted' | 'unavailable'> => {
      claimCalls.push([app, id]);
      return 'accepted';
    },
  );
  const alerts: DeliveryAlert[] = [];
  const notifyAlert = vi.fn(async (alert: DeliveryAlert) => {
    alerts.push(alert);
  });

  const run = (readListing: (app: App) => Promise<{ deliveries: Delivery[]; complete: boolean }>) =>
    sweepDeliveries({
      list,
      readListing,
      sink,
      readHistory,
      claimAndRedrive,
      notifyAlert,
      now,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

  return {
    list,
    recorded,
    sink,
    readHistoryCalls,
    readHistory,
    claimCalls,
    claimAndRedrive,
    alerts,
    notifyAlert,
    run,
  };
}

describe('delivery truncation metrics in sweepDeliveries', () => {
  it('records zero totals for complete empty listings across both apps', async () => {
    const p = createPorts();
    const readListing = vi.fn(async (_app: App) => ({ deliveries: [], complete: true }));

    const totals = await p.run(readListing);

    expect(totals).toEqual({
      observedFailures: 0,
      acceptedRequests: 0,
      alertConditions: 0,
      unavailableWork: 0,
    });
    expect(readListing.mock.calls).toEqual([['review'], ['planner']]);
    expect(p.list).not.toHaveBeenCalled();
    expect(p.recorded).toEqual([]);
    expect(p.readHistoryCalls).toEqual([]);
    expect(p.claimCalls).toEqual([]);
    expect(p.alerts).toEqual([]);
  });

  it('counts each truncated empty listing once as unavailable work', async () => {
    const p = createPorts();
    const readListing = vi.fn(async (_app: App) => ({ deliveries: [], complete: false }));

    const totals = await p.run(readListing);

    expect(totals).toEqual({
      observedFailures: 0,
      acceptedRequests: 0,
      alertConditions: 0,
      unavailableWork: 2,
    });
    expect(readListing.mock.calls).toEqual([['review'], ['planner']]);
    expect(p.list).not.toHaveBeenCalled();
    expect(p.recorded).toEqual([]);
    expect(p.readHistoryCalls).toEqual([]);
    expect(p.claimCalls).toEqual([]);
  });

  it('handles mixed app coverage without double counting truncated and failed reads', async () => {
    const p = createPorts();
    const readListing = vi.fn(async (app: App) => {
      if (app === 'review') return { deliveries: [delivery(10, 502)], complete: false };
      throw new Error('planner read failed');
    });

    const totals = await p.run(readListing);

    expect(totals).toEqual({
      observedFailures: 1,
      acceptedRequests: 1,
      alertConditions: 0,
      unavailableWork: 2,
    });
    expect(p.list).not.toHaveBeenCalled();
    expect(p.recorded).toEqual([{ app: 'review', ...delivery(10, 502) }]);
    expect(p.readHistoryCalls).toEqual([['review', 10]]);
    expect(p.claimCalls).toEqual([['review', 10]]);
  });

  it('counts one failed sink write and one truncated read independently while processing failures', async () => {
    const p = createPorts(2000);
    p.readHistory.mockImplementationOnce(async (app: App, id: number) => {
      p.readHistoryCalls.push([app, id]);
      return history([failure('a', 1000), failure('b', 1100), failure('c', 1200)]);
    });
    p.sink.record.mockImplementationOnce(async () => {
      throw new Error('sink write failed');
    });
    const readListing = vi.fn(async (app: App) =>
      app === 'review'
        ? { deliveries: [delivery(20, 500), delivery(21, 200)], complete: false }
        : { deliveries: [], complete: true },
    );

    const totals = await p.run(readListing);

    expect(totals).toEqual({
      observedFailures: 1,
      acceptedRequests: 1,
      alertConditions: 1,
      unavailableWork: 2,
    });
    expect(p.readHistoryCalls).toEqual([['review', 20]]);
    expect(p.claimCalls).toEqual([['review', 20]]);
    expect(p.alerts).toEqual([{ app: 'review', deliveryId: 20, failureCount: 3 }]);
  });

  it('deduplicates a duplicate failed delivery on a truncated read to one eligibility check', async () => {
    const p = createPorts();
    const readListing = vi.fn(async (app: App) =>
      app === 'review'
        ? {
            deliveries: [delivery(30, 503), delivery(30, 503), delivery(31, 204)],
            complete: false,
          }
        : { deliveries: [], complete: true },
    );

    const totals = await p.run(readListing);

    expect(totals).toEqual({
      observedFailures: 1,
      acceptedRequests: 1,
      alertConditions: 0,
      unavailableWork: 1,
    });
    expect(p.recorded).toHaveLength(3);
    expect(p.readHistoryCalls).toEqual([['review', 30]]);
    expect(p.claimCalls).toEqual([['review', 30]]);
  });

  it('preserves the legacy array list path when readListing is not supplied', async () => {
    const p = createPorts();
    p.list.mockImplementation(async (app: App) => (app === 'review' ? [delivery(40, 500)] : []));

    const totals = await sweepDeliveries({
      list: p.list,
      sink: p.sink,
      readHistory: p.readHistory,
      claimAndRedrive: p.claimAndRedrive,
      notifyAlert: p.notifyAlert,
      now: 1100,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

    expect(totals).toEqual({
      observedFailures: 1,
      acceptedRequests: 1,
      alertConditions: 0,
      unavailableWork: 0,
    });
    expect(p.list.mock.calls).toEqual([['review'], ['planner']]);
    expect(p.readHistoryCalls).toEqual([['review', 40]]);
    expect(p.claimCalls).toEqual([['review', 40]]);
  });
});
