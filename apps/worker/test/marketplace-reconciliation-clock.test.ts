import { describe, expect, it } from 'vitest';
import {
  startMarketplaceReconciliationClock,
  type MarketplaceReconciliationClockOptions,
} from '../src/marketplace-reconciliation-clock.js';
import type { Reader, Subscription } from '../src/marketplace-drift-report.js';

const subscription: Subscription = {
  subscriptionId: 'sub-1',
  tenantId: 'tenant-1',
  billingAccountId: 'billing-1',
  plan: 'pro',
  status: 'active',
  scheduled: null,
};
const reader =
  (items: Subscription[]): Reader =>
  async () => ({ items, nextCursor: null });

function harness(overrides: Partial<MarketplaceReconciliationClockOptions> = {}): {
  readonly options: MarketplaceReconciliationClockOptions;
  readonly tick: () => void;
  readonly intervalMs: number[];
  readonly cancelled: unknown[];
  setNow(value: number): void;
} {
  let callback: (() => void) | undefined;
  let now = 100;
  const intervalMs: number[] = [];
  const cancelled: unknown[] = [];
  const options: MarketplaceReconciliationClockOptions = {
    intervalMs: 250,
    now: () => now,
    setInterval: (next, milliseconds) => {
      callback = next;
      intervalMs.push(milliseconds);
      return 'timer';
    },
    clearInterval: (handle) => cancelled.push(handle),
    marketplace: reader([subscription]),
    local: reader([subscription]),
    sink: async () => undefined,
    ...overrides,
  };
  return {
    options,
    tick: () => callback?.(),
    intervalMs,
    cancelled,
    setNow: (value) => {
      now = value;
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe('Marketplace reconciliation clock', () => {
  it('uses the injected interval and skips ticks while delayed pagination is active', async () => {
    let releasePage!: (page: { items: readonly Subscription[]; nextCursor: string | null }) => void;
    const page = new Promise<{ items: readonly Subscription[]; nextCursor: string | null }>(
      (resolve) => (releasePage = resolve),
    );
    let marketplaceCalls = 0;
    const marketplace: Reader = async (cursor) => {
      marketplaceCalls++;
      if (cursor === null) return { items: [], nextCursor: 'page-2' };
      return page;
    };
    const reports: unknown[] = [];
    const h = harness({ marketplace, sink: async (report) => void reports.push(report) });
    const clock = startMarketplaceReconciliationClock(h.options);

    expect(h.intervalMs).toEqual([250]);
    h.tick();
    await flush();
    h.setNow(200);
    h.tick();
    expect(marketplaceCalls).toBe(2);
    expect(reports).toHaveLength(0);

    releasePage({ items: [subscription], nextCursor: null });
    await flush();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ kind: 'complete', matched: 1, proposals: [] });
    await clock.stop();
  });

  it('does not send unavailable partial inventories and recovers on the next tick', async () => {
    let fail = true;
    let calls = 0;
    const marketplace: Reader = async (cursor) => {
      calls++;
      if (cursor === null) return { items: [], nextCursor: 'page-2' };
      if (fail) throw new Error('second page unavailable');
      return { items: [subscription], nextCursor: null };
    };
    const reports: unknown[] = [];
    const h = harness({ marketplace, sink: async (report) => void reports.push(report) });
    const clock = startMarketplaceReconciliationClock(h.options);

    h.tick();
    await flush();
    expect(calls).toBe(2);
    expect(reports).toHaveLength(0);
    fail = false;
    h.tick();
    await flush();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ kind: 'complete', matched: 1 });
    await clock.stop();
  });

  it('reports a scheduled downgrade mismatch and then agreement on a later tick', async () => {
    let scheduled: Subscription['scheduled'] = {
      kind: 'plan',
      plan: 'basic',
      effectiveAt: 500,
    };
    const reports: unknown[] = [];
    const h = harness({
      marketplace: async () => ({ items: [{ ...subscription, scheduled }], nextCursor: null }),
      local: reader([subscription]),
      sink: async (report) => void reports.push(report),
    });
    const clock = startMarketplaceReconciliationClock(h.options);
    h.tick();
    await flush();
    expect(reports[0]).toMatchObject({
      kind: 'complete',
      proposals: [{ reason: 'mismatched', differences: ['scheduled'], quarantine: true }],
    });

    scheduled = null;
    h.setNow(200);
    h.tick();
    await flush();
    expect(reports[1]).toMatchObject({ kind: 'complete', matched: 1, proposals: [] });
    await clock.stop();
  });

  it('recovers after a rejected sink and stop is idempotent while draining an active run', async () => {
    let rejectSink = true;
    let releaseSink!: () => void;
    const sinkGate = new Promise<void>((resolve) => (releaseSink = resolve));
    let sinkCalls = 0;
    const h = harness({
      sink: async () => {
        sinkCalls++;
        if (rejectSink) {
          rejectSink = false;
          throw new Error('temporary sink failure');
        }
        await sinkGate;
      },
    });
    const clock = startMarketplaceReconciliationClock(h.options);
    h.tick();
    await flush();
    expect(sinkCalls).toBe(1);

    h.tick();
    await flush();
    expect(sinkCalls).toBe(2);
    const firstStop = clock.stop();
    const secondStop = clock.stop();
    expect(h.cancelled).toEqual(['timer']);
    let stopped = false;
    void firstStop.then(() => (stopped = true));
    await flush();
    expect(stopped).toBe(false);

    releaseSink();
    await Promise.all([firstStop, secondStop]);
    expect(stopped).toBe(true);
    h.tick();
    expect(sinkCalls).toBe(2);
  });
});
