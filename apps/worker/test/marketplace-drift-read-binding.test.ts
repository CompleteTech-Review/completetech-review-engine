import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  marketplaceDriftReport,
  type Reader,
  type Subscription,
} from '../src/marketplace-drift-report.js';

const row: Subscription = {
  subscriptionId: 's1',
  tenantId: 't1',
  billingAccountId: 'b1',
  plan: 'pro',
  status: 'active',
  scheduled: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const proposalId = (runId: string, subscriptionId: string) =>
  createHash('sha256')
    .update(JSON.stringify(['marketplace-drift-v1', runId, subscriptionId]))
    .digest('hex');

describe('marketplace drift read binding', () => {
  it('binds the run ID and both readers before awaiting pages', async () => {
    const nextMarketplacePage = deferred<Awaited<ReturnType<Reader>>>();
    let originalMarketplaceCalls = 0;
    let originalLocalCalls = 0;
    let replacementCalls = 0;
    const originalMarketplace: Reader = async (cursor) => {
      originalMarketplaceCalls++;
      if (cursor === null) return { items: [], nextCursor: 'next' };
      return nextMarketplacePage.promise;
    };
    const originalLocal: Reader = async () => {
      originalLocalCalls++;
      return { items: [{ ...row, plan: 'basic' }], nextCursor: null };
    };
    const replacement: Reader = async () => {
      replacementCalls++;
      return { items: [row], nextCursor: null };
    };
    const options = {
      runId: 'captured-run',
      marketplace: originalMarketplace,
      local: originalLocal,
    };

    const inFlight = marketplaceDriftReport(options);
    options.runId = 'replacement-run';
    options.marketplace = replacement;
    options.local = replacement;
    nextMarketplacePage.resolve({ items: [row], nextCursor: null });

    const result = await inFlight;
    const replay = await marketplaceDriftReport({
      runId: 'captured-run',
      marketplace: async (cursor) =>
        cursor === null ? { items: [], nextCursor: 'next' } : { items: [row], nextCursor: null },
      local: async () => ({ items: [{ ...row, plan: 'basic' }], nextCursor: null }),
    });
    expect(result).toEqual(replay);
    expect(result).toMatchObject({
      kind: 'complete',
      matched: 0,
      proposals: [{ id: proposalId('captured-run', 's1'), reason: 'mismatched' }],
    });
    expect(originalMarketplaceCalls).toBe(2);
    expect(originalLocalCalls).toBe(1);
    expect(replacementCalls).toBe(0);
  });

  it('suppresses proposals when an original reader loses a later page', async () => {
    const nextPage = deferred<Awaited<ReturnType<Reader>>>();
    const originalMarketplace: Reader = async (cursor) =>
      cursor === null ? { items: [], nextCursor: 'next' } : nextPage.promise;
    const options = {
      runId: 'partial-run',
      marketplace: originalMarketplace,
      local: async (): Promise<Awaited<ReturnType<Reader>>> => ({
        items: [{ ...row, subscriptionId: 'local-only' }],
        nextCursor: null,
      }),
    };
    const inFlight = marketplaceDriftReport(options);
    options.marketplace = async () => ({ items: [row], nextCursor: null });
    nextPage.reject(new Error('later page unavailable'));
    await expect(inFlight).resolves.toEqual({ kind: 'unavailable', source: 'marketplace' });
  });

  it('keeps conflicting attribution unscoped after options are replaced', async () => {
    const nextPage = deferred<Awaited<ReturnType<Reader>>>();
    const remote: Subscription = { ...row, tenantId: 'remote-tenant' };
    const originalMarketplace: Reader = async (cursor) =>
      cursor === null ? { items: [], nextCursor: 'next' } : nextPage.promise;
    const originalLocal: Reader = async () => ({ items: [row], nextCursor: null });
    const options = {
      runId: 'ambiguous-run',
      marketplace: originalMarketplace,
      local: originalLocal,
    };
    const inFlight = marketplaceDriftReport(options);
    options.local = async () => ({ items: [{ ...remote }], nextCursor: null });
    nextPage.resolve({ items: [remote], nextCursor: null });

    await expect(inFlight).resolves.toMatchObject({
      kind: 'complete',
      proposals: [
        {
          reason: 'ambiguous',
          scope: { subscriptionId: 's1' },
          quarantine: false,
          alert: true,
        },
      ],
    });
  });

  it('keeps concurrent reports bound to their own run IDs and readers', async () => {
    const pageA = deferred<Awaited<ReturnType<Reader>>>();
    const pageB = deferred<Awaited<ReturnType<Reader>>>();
    const makeMarketplace =
      (page: typeof pageA): Reader =>
      async (cursor) =>
        cursor === null ? { items: [], nextCursor: 'next' } : page.promise;
    const makeLocal =
      (plan: string): Reader =>
      async () => ({
        items: [{ ...row, plan }],
        nextCursor: null,
      });
    const optionsA = {
      runId: 'run-a',
      marketplace: makeMarketplace(pageA),
      local: makeLocal('basic'),
    };
    const optionsB = {
      runId: 'run-b',
      marketplace: makeMarketplace(pageB),
      local: makeLocal('starter'),
    };

    const reportA = marketplaceDriftReport(optionsA);
    const reportB = marketplaceDriftReport(optionsB);
    pageB.resolve({ items: [row], nextCursor: null });
    pageA.resolve({ items: [row], nextCursor: null });

    const [a, b] = await Promise.all([reportA, reportB]);
    expect(a).toMatchObject({
      kind: 'complete',
      proposals: [{ id: proposalId('run-a', 's1'), differences: ['plan'] }],
    });
    expect(b).toMatchObject({
      kind: 'complete',
      proposals: [{ id: proposalId('run-b', 's1'), differences: ['plan'] }],
    });
  });
});
