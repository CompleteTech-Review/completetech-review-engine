import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { PaymentEventStoreError, type ReconciliationRecordInput } from '@ctr/db';
import {
  reconcileStripeSubscriptions,
  type LocalSubscriptionState,
  type ProcessorSubscriptionClient,
  type ProcessorSubscription,
  type ReconciliationSink,
} from '../src/billing-reconciliation.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const OTHER_TENANT = '33333333-3333-4333-8333-333333333333';
const OTHER_ACCOUNT = '44444444-4444-4444-8444-444444444444';

const local = (id: string, overrides: Partial<LocalSubscriptionState> = {}) =>
  ({
    tenantId: TENANT,
    billingAccountId: ACCOUNT,
    processorSubscriptionId: id,
    status: 'active',
    quantity: 3,
    ...overrides,
  }) satisfies LocalSubscriptionState;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('reconciliation run binding', () => {
  it('keeps run scope and bound clients through deferred work and replays original inputs', async () => {
    const processorPause = deferred<ProcessorSubscription | undefined>();
    const sinkPause = deferred<{ outcome: 'recorded'; id: string }>();
    const processorCalls: string[] = [];
    const writes: ReconciliationRecordInput[] = [];
    const processor = {
      marker: 'original-processor',
      async retrieveSubscription(this: { marker: string }, id: string, signal?: AbortSignal) {
        expect(this.marker).toBe('original-processor');
        expect(signal).toBe(originalController.signal);
        processorCalls.push(id);
        return id === 'sub_1' ? processorPause.promise : { id, status: 'active', quantity: 3 };
      },
    };
    const persisted = new Map<string, ReconciliationRecordInput>();
    const sink = {
      marker: 'original-sink',
      async recordReconciliation(this: { marker: string }, input: ReconciliationRecordInput) {
        expect(this.marker).toBe('original-sink');
        writes.push(structuredClone(input));
        if (input.objectId === 'sub_1' && writes.length === 1) {
          const result = await sinkPause.promise;
          persisted.set(input.reconciliationKey, structuredClone(input));
          return result;
        }
        const prior = persisted.get(input.reconciliationKey);
        if (prior) {
          if (!isDeepStrictEqual(prior, input)) throw new PaymentEventStoreError('conflict');
          return { outcome: 'duplicate' as const, id: 'replayed' };
        }
        persisted.set(input.reconciliationKey, structuredClone(input));
        return { outcome: 'recorded' as const, id: input.objectId };
      },
    };
    const replacementProcessor = {
      async retrieveSubscription() {
        throw new Error('replacement processor used');
      },
    };
    const replacementSink: ReconciliationSink = {
      async recordReconciliation() {
        throw new Error('replacement sink used');
      },
    };
    const originalController = new AbortController();
    const replacementController = new AbortController();
    const originalSubscriptions = [
      local('sub_1'),
      local('sub_2', { tenantId: OTHER_TENANT, billingAccountId: OTHER_ACCOUNT }),
      local('sub_3'),
      local('sub_3', { tenantId: OTHER_TENANT, billingAccountId: OTHER_ACCOUNT, quantity: 8 }),
    ];
    const options: {
      runId: string;
      subscriptions: readonly LocalSubscriptionState[];
      processor: ProcessorSubscriptionClient;
      sink: ReconciliationSink;
      signal?: AbortSignal;
    } = {
      runId: 'bound-run',
      subscriptions: originalSubscriptions,
      processor,
      sink,
      signal: originalController.signal,
    };

    const running = reconcileStripeSubscriptions(options);
    await Promise.resolve();
    options.runId = 'replacement-run';
    options.processor = replacementProcessor;
    options.sink = replacementSink;
    options.signal = replacementController.signal;
    options.subscriptions = [local('sub_replacement')];
    replacementController.abort();
    processorPause.resolve({ id: 'sub_1', status: 'active', quantity: 3 });

    await Promise.resolve();
    await Promise.resolve();
    expect(writes[0]?.reconciliationKey).toBe('stripe:subscription:sub_1:bound-run');
    options.runId = 'third-run';
    options.processor = replacementProcessor;
    options.sink = replacementSink;
    options.signal = replacementController.signal;
    options.subscriptions = [];
    sinkPause.resolve({ outcome: 'recorded', id: 'sub_1' });

    await expect(running).resolves.toMatchObject({ matched: 2, duplicate: 1, failed: 0 });
    expect(processorCalls).toEqual(['sub_1', 'sub_2']);
    expect(writes.map(({ reconciliationKey }) => reconciliationKey)).toEqual([
      'stripe:subscription:sub_1:bound-run',
      'stripe:subscription:sub_2:bound-run',
      'stripe:subscription:sub_3:bound-run',
    ]);
    expect(writes[0]).toMatchObject({ tenantId: TENANT, billingAccountId: ACCOUNT });
    expect(writes[1]).toMatchObject({ tenantId: OTHER_TENANT, billingAccountId: OTHER_ACCOUNT });
    expect(writes[2]).toMatchObject({
      outcome: 'duplicate',
      details: { runId: 'bound-run', claimCount: 2 },
    });

    const replay = await reconcileStripeSubscriptions({
      runId: 'bound-run',
      subscriptions: originalSubscriptions,
      processor,
      sink,
      signal: originalController.signal,
    });
    expect(replay).toMatchObject({ matched: 0, duplicate: 0, replayed: 3, failed: 0 });
    expect(writes.slice(3)).toEqual(writes.slice(0, 3));
  });

  it('honors the originally captured signal when it aborts during a deferred lookup', async () => {
    const pause = deferred<ProcessorSubscription | undefined>();
    const originalController = new AbortController();
    const replacementController = new AbortController();
    const writes: ReconciliationRecordInput[] = [];
    const options = {
      runId: 'abort-bound',
      subscriptions: [local('sub_1')],
      processor: {
        async retrieveSubscription(_id: string, signal?: AbortSignal) {
          expect(signal).toBe(originalController.signal);
          return pause.promise;
        },
      },
      sink: {
        async recordReconciliation(input: ReconciliationRecordInput) {
          writes.push(input);
          return { outcome: 'recorded' as const, id: input.objectId };
        },
      },
      signal: originalController.signal,
    };
    const running = reconcileStripeSubscriptions(options);
    await Promise.resolve();
    options.signal = replacementController.signal;
    originalController.abort();
    pause.resolve({ id: 'sub_1', status: 'active', quantity: 3 });
    await expect(running).rejects.toThrow();
    expect(writes).toEqual([]);
  });
});
