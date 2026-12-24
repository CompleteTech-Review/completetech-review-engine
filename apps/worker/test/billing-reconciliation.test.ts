import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { PaymentEventStoreError, type ReconciliationRecordInput } from '@ctr/db';
import {
  createStripeSubscriptionClient,
  localStatusForStripe,
  STRIPE_API_VERSION,
  reconcileStripeSubscriptions,
  type LocalSubscriptionState,
  type ProcessorSubscription,
  type ReconciliationSink,
} from '../src/billing-reconciliation.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const OTHER_ACCOUNT = '33333333-3333-4333-8333-333333333333';

const local = (overrides: Partial<LocalSubscriptionState> = {}): LocalSubscriptionState => ({
  tenantId: TENANT,
  billingAccountId: ACCOUNT,
  processorSubscriptionId: 'sub_1',
  status: 'active',
  quantity: 3,
  ...overrides,
});

/** Retains outcomes by key, as the reconciliation_records unique key does. */
function fakeSink() {
  const records = new Map<string, ReconciliationRecordInput>();
  const sink: ReconciliationSink = {
    async recordReconciliation(input) {
      if (records.has(input.reconciliationKey)) {
        if (!isDeepStrictEqual(records.get(input.reconciliationKey), input))
          throw new PaymentEventStoreError('conflict');
        return { outcome: 'duplicate', id: 'x' };
      }
      records.set(input.reconciliationKey, input);
      return { outcome: 'recorded', id: 'x' };
    },
  };
  return { sink, records };
}

function processor(subscriptions: Record<string, ProcessorSubscription | Error>) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      async retrieveSubscription(id: string) {
        calls.push(id);
        const found = subscriptions[id];
        if (found instanceof Error) throw found;
        return found;
      },
    },
  };
}

describe('reconcileStripeSubscriptions', () => {
  it('records matched, drifted, missing and duplicate claims without changing local state', async () => {
    const { sink, records } = fakeSink();
    const { client, calls } = processor({
      sub_1: { id: 'sub_1', status: 'active', quantity: 3 },
      sub_2: { id: 'sub_2', status: 'canceled', quantity: 5 },
      sub_4: { id: 'sub_4', status: 'active', quantity: 1 },
    });
    const subscriptions = [
      local(),
      local({ processorSubscriptionId: 'sub_2', status: 'active', quantity: 3 }),
      local({ processorSubscriptionId: 'sub_3' }),
      local({ processorSubscriptionId: 'sub_4', status: 'pending_change', quantity: 1 }),
      local({ billingAccountId: OTHER_ACCOUNT }),
    ];
    const frozen = JSON.stringify(subscriptions);
    const summary = await reconcileStripeSubscriptions({
      runId: 'run-1',
      subscriptions,
      processor: client,
      sink,
    });
    expect(summary).toEqual({
      matched: 1,
      mismatched: 1,
      missing: 1,
      duplicate: 1,
      failed: 0,
      replayed: 0,
      sinkFailed: { conflict: 0, invalid: 0, unsafe_role: 0, unavailable: 0 },
    });
    expect(calls).toEqual(['sub_2', 'sub_3', 'sub_4']);
    expect(records.get('stripe:subscription:sub_2:run-1')).toMatchObject({
      outcome: 'mismatched',
      tenantId: TENANT,
      details: {
        local: { status: 'active', quantity: 3 },
        processor: { status: 'canceled', quantity: 5 },
        differences: ['status', 'quantity'],
      },
    });
    expect(records.get('stripe:subscription:sub_3:run-1')?.outcome).toBe('missing');
    expect(records.get('stripe:subscription:sub_1:run-1')).toEqual({
      provider: 'stripe',
      reconciliationKey: 'stripe:subscription:sub_1:run-1',
      objectType: 'subscription',
      objectId: 'sub_1',
      outcome: 'duplicate',
      details: {
        runId: 'run-1',
        claimCount: 2,
        claimDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
    expect(JSON.stringify(subscriptions)).toBe(frozen);
  });

  it('records the same unattributed outcome for reordered claims and replays it once', async () => {
    const { client, calls } = processor({});
    const subscriptions = [
      local(),
      local({
        tenantId: '44444444-4444-4444-8444-444444444444',
        billingAccountId: OTHER_ACCOUNT,
        quantity: 8,
      }),
    ];
    const run = (claims: LocalSubscriptionState[], sink: ReconciliationSink) =>
      reconcileStripeSubscriptions({
        runId: 'ambiguous',
        subscriptions: claims,
        processor: client,
        sink,
      });
    const first = fakeSink();
    const second = fakeSink();
    const reversed = [...subscriptions].reverse();

    await expect(run(subscriptions, first.sink)).resolves.toMatchObject({ duplicate: 1 });
    await expect(run(reversed, second.sink)).resolves.toMatchObject({ duplicate: 1 });
    expect(first.records).toEqual(second.records);
    await expect(run(reversed, first.sink)).resolves.toMatchObject({ duplicate: 0, replayed: 1 });
    expect(first.records.size).toBe(1);
    expect(calls).toEqual([]);
  });

  it('does not silently replay a changed observation or same-count changed claims', async () => {
    const { sink, records } = fakeSink();
    const { client } = processor({ sub_1: { id: 'sub_1', status: 'active', quantity: 3 } });
    const run = (subscriptions: LocalSubscriptionState[], runId: string) =>
      reconcileStripeSubscriptions({ runId, subscriptions, processor: client, sink });
    await run([local()], 'snapshot');
    const stored = structuredClone(records.get('stripe:subscription:sub_1:snapshot'));
    await expect(run([local({ quantity: 4 })], 'snapshot')).resolves.toMatchObject({
      mismatched: 0,
      replayed: 0,
      sinkFailed: { conflict: 1 },
    });
    expect(records.get('stripe:subscription:sub_1:snapshot')).toEqual(stored);
    await run([local(), local({ billingAccountId: OTHER_ACCOUNT })], 'claims');
    await expect(
      run([local(), local({ billingAccountId: OTHER_ACCOUNT, quantity: 4 })], 'claims'),
    ).resolves.toMatchObject({ duplicate: 0, replayed: 0, sinkFailed: { conflict: 1 } });
    expect(records.size).toBe(2);
  });

  it('counts sink failures per subscription and keeps reconciling the rest', async () => {
    const written: string[] = [];
    const failures: Record<string, unknown> = {
      sub_2: new PaymentEventStoreError('conflict'),
      sub_3: new PaymentEventStoreError('unavailable'),
      sub_4: new Error('driver detail with secret'),
      sub_5: new PaymentEventStoreError('invalid'),
    };
    const sink: ReconciliationSink = {
      async recordReconciliation(input) {
        const failure = failures[input.objectId];
        if (failure) throw failure;
        written.push(input.objectId);
        return { outcome: 'recorded', id: input.objectId };
      },
    };
    const ids = ['sub_1', 'sub_2', 'sub_3', 'sub_4', 'sub_5', 'sub_6'];
    const { client, calls } = processor(
      Object.fromEntries(ids.map((id) => [id, { id, status: 'active', quantity: 3 }])),
    );
    const summary = await reconcileStripeSubscriptions({
      runId: 'sink-mid-run',
      subscriptions: ids.map((id) => local({ processorSubscriptionId: id })),
      processor: client,
      sink,
    });
    expect(summary).toEqual({
      matched: 2,
      mismatched: 0,
      missing: 0,
      duplicate: 0,
      failed: 0,
      replayed: 0,
      sinkFailed: { conflict: 1, invalid: 1, unsafe_role: 0, unavailable: 2 },
    });
    expect(calls).toEqual(ids);
    expect(written).toEqual(['sub_1', 'sub_6']);
    expect(JSON.stringify(summary)).not.toContain('secret');
  });

  it('still stops on abort raised while the sink is writing', async () => {
    const controller = new AbortController();
    const { client, calls } = processor({
      sub_1: { id: 'sub_1', status: 'active', quantity: 3 },
      sub_2: { id: 'sub_2', status: 'active', quantity: 3 },
    });
    await expect(
      reconcileStripeSubscriptions({
        runId: 'abort-in-sink',
        subscriptions: [local(), local({ processorSubscriptionId: 'sub_2' })],
        processor: client,
        sink: {
          async recordReconciliation() {
            controller.abort();
            throw new PaymentEventStoreError('unavailable');
          },
        },
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(calls).toEqual(['sub_1']);
  });

  it('converges on a retried run and skips subscriptions the processor could not answer', async () => {
    const { sink, records } = fakeSink();
    const flaky = processor({ sub_1: new Error('timeout with secret detail') });
    const first = await reconcileStripeSubscriptions({
      runId: 'run-2',
      subscriptions: [local(), local({ processorSubscriptionId: 'sub_2' })],
      processor: flaky.client,
      sink,
    });
    expect(first).toMatchObject({ failed: 1, missing: 1 });
    const healthy = processor({ sub_1: { id: 'sub_1', status: 'active', quantity: 3 } });
    const retry = await reconcileStripeSubscriptions({
      runId: 'run-2',
      subscriptions: [local(), local({ processorSubscriptionId: 'sub_2' })],
      processor: healthy.client,
      sink,
    });
    expect(retry).toMatchObject({ matched: 1, replayed: 1, failed: 0 });
    expect(records.size).toBe(2);
  });

  it('rejects an unsafe run id and stops when aborted', async () => {
    const { sink } = fakeSink();
    const { client } = processor({});
    await expect(
      reconcileStripeSubscriptions({ runId: 'bad id', subscriptions: [], processor: client, sink }),
    ).rejects.toThrow('Invalid reconciliation run id');
    const controller = new AbortController();
    controller.abort();
    await expect(
      reconcileStripeSubscriptions({
        runId: 'run-3',
        subscriptions: [local()],
        processor: client,
        sink,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it('rejects malformed custom processor responses instead of recording drift or matches', async () => {
    for (const remote of [
      null,
      { id: 'sub_other', status: 'active', quantity: 3 },
      { id: 'sub_1', status: 'active', quantity: -1 },
      { id: 'sub_1', status: 'private-marker', quantity: 3 },
    ]) {
      const { sink, records } = fakeSink();
      const summary = await reconcileStripeSubscriptions({
        runId: 'bad-remote',
        subscriptions: [local()],
        sink,
        processor: { retrieveSubscription: async () => remote as ProcessorSubscription },
      });
      expect(summary.failed).toBe(1);
      expect(records.size).toBe(0);
    }
  });

  it('validates all local claims before any processor lookup or persistence', async () => {
    const { sink, records } = fakeSink();
    const { client, calls } = processor({});
    for (const invalid of [
      local({ quantity: 0 }),
      local({ quantity: -1 }),
      local({ quantity: NaN }),
      local({ processorSubscriptionId: '../private' }),
      local({ tenantId: '' }),
    ]) {
      await expect(
        reconcileStripeSubscriptions({
          runId: 'local',
          subscriptions: [local(), invalid],
          processor: client,
          sink,
        }),
      ).rejects.toThrow('Invalid local subscription');
    }
    expect(records.size).toBe(0);
    expect(calls).toEqual([]);
  });

  it('records zero processor quantity as drift against a positive local quantity', async () => {
    const { sink, records } = fakeSink();
    const { client } = processor({ sub_1: { id: 'sub_1', status: 'active', quantity: 0 } });
    const summary = await reconcileStripeSubscriptions({
      runId: 'zero-remote',
      subscriptions: [local({ quantity: 1 })],
      processor: client,
      sink,
    });
    expect(summary).toMatchObject({ mismatched: 1, failed: 0 });
    expect(records.get('stripe:subscription:sub_1:zero-remote')).toMatchObject({
      outcome: 'mismatched',
      details: { differences: ['quantity'] },
    });
  });

  it('maps Stripe statuses onto local statuses and leaves unknown ones unmapped', () => {
    expect(localStatusForStripe('unpaid')).toBe('past_due');
    expect(localStatusForStripe('canceled')).toBe('cancelled');
    expect(localStatusForStripe('incomplete_expired')).toBe('expired');
    expect(localStatusForStripe('incomplete')).toBeUndefined();
    expect(localStatusForStripe('paused')).toBeUndefined();
    expect(localStatusForStripe('constructor')).toBeUndefined();
  });
});

describe('createStripeSubscriptionClient', () => {
  const respond = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('reads status and summed item quantity with the bearer key, and maps 404 to missing', async () => {
    const requests: { url: string; auth: string | null; version: string | null }[] = [];
    const client = createStripeSubscriptionClient({
      apiKey: 'sk_test_fake',
      baseUrl: 'https://stripe.invalid',
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        requests.push({
          url: String(url),
          auth: headers.get('authorization'),
          version: headers.get('stripe-version'),
        });
        return String(url).endsWith('sub_gone')
          ? respond(404, {
              error: {
                code: 'resource_missing',
                param: 'id',
                type: 'invalid_request_error',
                message: "No such subscription: 'sub_gone'",
              },
            })
          : respond(200, {
              id: 'sub_1',
              status: 'active',
              items: { has_more: false, data: [{ quantity: 2 }, { quantity: 1 }] },
            });
      },
    });
    await expect(client.retrieveSubscription('sub_1')).resolves.toEqual({
      id: 'sub_1',
      status: 'active',
      quantity: 3,
    });
    await expect(client.retrieveSubscription('sub_gone')).resolves.toBeUndefined();
    // Every request pins the API version whose response shape the parser assumes.
    expect(STRIPE_API_VERSION).toBe('2025-03-31.basil');
    expect(requests).toEqual([
      {
        url: 'https://stripe.invalid/v1/subscriptions/sub_1',
        auth: 'Bearer sk_test_fake',
        version: '2025-03-31.basil',
      },
      {
        url: 'https://stripe.invalid/v1/subscriptions/sub_gone',
        auth: 'Bearer sk_test_fake',
        version: '2025-03-31.basil',
      },
    ]);
  });

  it('refuses unsafe ids, error statuses and mismatched responses without echoing bodies', async () => {
    const client = createStripeSubscriptionClient({
      apiKey: 'sk_test_fake',
      fetch: async (url) =>
        String(url).endsWith('sub_err')
          ? respond(500, { error: { message: 'leak-marker' } })
          : respond(200, { id: 'sub_other', status: 'active' }),
    });
    await expect(client.retrieveSubscription('../charges')).rejects.toThrow('Invalid');
    const failure = await client.retrieveSubscription('sub_err').catch((error: unknown) => error);
    expect(String(failure)).toContain('status 500');
    expect(String(failure)).not.toContain('leak-marker');
    await expect(client.retrieveSubscription('sub_1')).rejects.toThrow('malformed');
  });
  it('treats only a Stripe resource_missing 404 as missing and other 404s as failures', async () => {
    for (const response of [
      () => respond(404, { error: {} }),
      () => respond(404, { error: { code: 'url_invalid', message: 'leak-marker' } }),
      () => respond(404, { code: 'resource_missing' }),
      () => new Response('<html>leak-marker not found</html>', { status: 404 }),
      () => new Response(null, { status: 404 }),
      () => new Response(new Uint8Array(256 * 1024 + 1), { status: 404 }),
    ]) {
      const client = createStripeSubscriptionClient({
        apiKey: 'sk_test_fake',
        fetch: async () => response(),
      });
      const failure = await client.retrieveSubscription('sub_1').catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).not.toContain('leak-marker');
    }
    const client = createStripeSubscriptionClient({
      apiKey: 'sk_test_fake',
      fetch: async () => respond(404, { error: { code: 'resource_missing', param: 'id' } }),
    });
    await expect(client.retrieveSubscription('sub_1')).resolves.toBeUndefined();
  });

  it('fails closed on missing, paginated, malformed and overflowing quantities', async () => {
    const valid = {
      id: 'sub_1',
      status: 'active',
      items: { has_more: false, data: [{ quantity: 3 }] },
    };
    for (const body of [
      { ...valid, items: undefined },
      null,
      [],
      { ...valid, status: '' },
      { ...valid, items: { data: [{ quantity: 3 }] } },
      ...[
        null,
        {},
        [],
        [null],
        [{}],
        [{ quantity: '3' }],
        [{ quantity: -1 }],
        [{ quantity: 0.5 }],
        [{ quantity: Number.MAX_SAFE_INTEGER }, { quantity: 1 }],
      ].map((data) => ({ ...valid, items: { has_more: false, data } })),
      { ...valid, items: { has_more: true, data: [{ quantity: 3 }] } },
    ]) {
      const client = createStripeSubscriptionClient({
        apiKey: 'sk_test_fake',
        fetch: async () => respond(200, body),
      });
      await expect(client.retrieveSubscription('sub_1')).rejects.toThrow('malformed');
    }
  });

  it('refuses redirects, bounds response bytes and redacts transport and parser failures', async () => {
    let requested: RequestInit | undefined;
    const cancellation = vi.fn();
    const oversized = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(256 * 1024 + 1));
        },
        cancel: cancellation,
      }),
    );
    for (const response of [
      new Response(null, { status: 302, headers: { location: 'https://other.invalid' } }),
      new Response('private-body-marker'),
      oversized,
    ]) {
      const client = createStripeSubscriptionClient({
        apiKey: 'private-key-marker',
        fetch: async (_url, init) => {
          requested = init;
          return response;
        },
      });
      const error = await client.retrieveSubscription('sub_1').catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain('private-');
      expect(requested?.redirect).toBe('error');
      expect(requested?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(cancellation).toHaveBeenCalledOnce();
    const client = createStripeSubscriptionClient({
      apiKey: 'private-key-marker',
      fetch: async () => {
        throw new Error('private-key-marker private-body-marker');
      },
    });
    await expect(client.retrieveSubscription('sub_1')).rejects.toThrow(
      'Processor request unavailable',
    );
    for (const baseUrl of [
      'http://stripe.invalid',
      'https://user:private@stripe.invalid',
      'https://stripe.invalid/path',
    ])
      expect(() =>
        createStripeSubscriptionClient({
          apiKey: 'fake',
          fetch: async () => respond(200, {}),
          baseUrl,
        }),
      ).toThrow('Invalid processor client configuration');
  });
});
