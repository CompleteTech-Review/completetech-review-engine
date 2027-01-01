import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { PaymentEventStoreError, type ReconciliationRecordInput } from '@ctr/db';
import {
  createStripeSubscriptionClient,
  type LocalSubscriptionState,
  type ReconciliationSink,
} from '../src/billing-reconciliation.js';
import {
  reconcileStripeSubscriptionInventory,
  type SubscriptionInventoryPage,
  type SubscriptionInventorySource,
} from '../src/subscription-inventory-reconciliation.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const local = (
  id: string,
  overrides: Partial<LocalSubscriptionState> = {},
): LocalSubscriptionState => ({
  tenantId: TENANT,
  billingAccountId: ACCOUNT,
  processorSubscriptionId: id,
  status: 'active',
  quantity: 2,
  ...overrides,
});

function source(pages: SubscriptionInventoryPage[]): SubscriptionInventorySource {
  let index = 0;
  return {
    async readPage() {
      const page = pages[index++];
      if (!page) throw new Error('unexpected page request');
      return page;
    },
  };
}

function memorySink() {
  const records = new Map<string, ReconciliationRecordInput>();
  const sink: ReconciliationSink = {
    async recordReconciliation(input) {
      const current = records.get(input.reconciliationKey);
      if (current) {
        if (!isDeepStrictEqual(current, input)) throw new PaymentEventStoreError('conflict');
        return { outcome: 'duplicate', id: 'memory' };
      }
      records.set(input.reconciliationKey, structuredClone(input));
      return { outcome: 'recorded', id: 'memory' };
    },
  };
  return { sink, records };
}

const page = (
  subscriptions: LocalSubscriptionState[],
  overrides: Partial<SubscriptionInventoryPage> = {},
): SubscriptionInventoryPage => ({
  snapshotId: 'snapshot-a',
  subscriptions,
  nextCursor: null,
  complete: true,
  ...overrides,
});

describe('reconcileStripeSubscriptionInventory', () => {
  it('collects all pages before processor or sink activity and retains cross-page duplicates', async () => {
    const calls: string[] = [];
    const { sink, records } = memorySink();
    const processor = createStripeSubscriptionClient({
      apiKey: 'sk_test_fake',
      baseUrl: 'https://stripe.invalid',
      fetch: async (url) => {
        calls.push(String(url));
        return new Response(
          JSON.stringify({
            id: 'sub_unique',
            status: 'active',
            items: { has_more: false, data: [{ quantity: 2 }] },
          }),
        );
      },
    });
    const result = await reconcileStripeSubscriptionInventory({
      runId: 'inventory-run',
      source: source([
        page([local('sub_ambiguous'), local('sub_unique')], {
          nextCursor: 'next',
          complete: false,
        }),
        page([local('sub_ambiguous', { quantity: 9 })]),
      ]),
      processor,
      sink,
    });
    expect(result).toMatchObject({ duplicate: 1, matched: 1 });
    expect(calls).toHaveLength(1);
    expect(records.get('stripe:subscription:sub_ambiguous:inventory-run')).toMatchObject({
      outcome: 'duplicate',
      details: { claimCount: 2 },
    });
  });

  it('does not look up or write anything when a later page fails', async () => {
    let processorCalls = 0;
    const { sink, records } = memorySink();
    const badSource: SubscriptionInventorySource = {
      async readPage(cursor) {
        if (!cursor) return page([local('sub_1')], { nextCursor: 'later', complete: false });
        throw new Error('late failure');
      },
    };
    await expect(
      reconcileStripeSubscriptionInventory({
        runId: 'late-failure',
        source: badSource,
        processor: {
          async retrieveSubscription() {
            processorCalls++;
            return undefined;
          },
        },
        sink,
      }),
    ).rejects.toThrow();
    expect(processorCalls).toBe(0);
    expect(records.size).toBe(0);
  });

  it('rejects cursor cycles, incomplete pages, and changed snapshot identity before side effects', async () => {
    const variants: SubscriptionInventorySource[] = [
      source([
        page([], { nextCursor: 'again', complete: false }),
        page([], { nextCursor: 'again', complete: false }),
      ]),
      source([page([], { complete: false })]),
      source([
        page([], { nextCursor: 'next', complete: false }),
        page([], { snapshotId: 'snapshot-b' }),
      ]),
    ];
    for (const inventory of variants) {
      let processorCalls = 0;
      const { sink, records } = memorySink();
      await expect(
        reconcileStripeSubscriptionInventory({
          runId: 'invalid-inventory',
          source: inventory,
          processor: {
            async retrieveSubscription() {
              processorCalls++;
              return undefined;
            },
          },
          sink,
        }),
      ).rejects.toThrow();
      expect(processorCalls).toBe(0);
      expect(records.size).toBe(0);
    }
  });

  it('stops a cancelled read before processor lookup or persistence', async () => {
    const controller = new AbortController();
    const inventory: SubscriptionInventorySource = {
      async readPage() {
        controller.abort();
        return page([local('sub_1')]);
      },
    };
    let processorCalls = 0;
    const { sink, records } = memorySink();
    await expect(
      reconcileStripeSubscriptionInventory({
        runId: 'cancelled-read',
        source: inventory,
        processor: {
          async retrieveSubscription() {
            processorCalls++;
            return undefined;
          },
        },
        sink,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(processorCalls).toBe(0);
    expect(records.size).toBe(0);
  });

  it('replays an exact run and rejects changed state under the same run id', async () => {
    const { sink, records } = memorySink();
    const processor = {
      async retrieveSubscription(id: string) {
        return { id, status: 'active', quantity: 2 };
      },
    };
    const run = (quantity: number) =>
      reconcileStripeSubscriptionInventory({
        runId: 'stable-run',
        source: source([page([local('sub_1', { quantity })])]),
        processor,
        sink,
      });
    await expect(run(2)).resolves.toMatchObject({ matched: 1, replayed: 0 });
    await expect(run(2)).resolves.toMatchObject({ matched: 0, replayed: 1 });
    await expect(run(3)).resolves.toMatchObject({ replayed: 0, sinkFailed: { conflict: 1 } });
    expect(records.size).toBe(1);
  });
});
