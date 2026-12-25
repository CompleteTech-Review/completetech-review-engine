import { describe, expect, it } from 'vitest';
import {
  billingChannelForProvider,
  createPaymentEventStore,
  paymentProviderForChannel,
  PaymentEventStoreError,
  type PaymentQueryable,
} from '../src/index.js';

import { assertPaymentIngestionRole } from '../src/payment-events.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';

/** In-memory stand-in for the two 0006 unique keys. */
function fakeDatabase() {
  const rows = new Map<string, Record<string, unknown>>();
  const statements: string[] = [];
  let next = 0;
  const db: PaymentQueryable = {
    async query(sql, values) {
      statements.push(sql);
      const events = sql.includes('payment_provider_events');
      if (sql.startsWith('INSERT')) {
        const key = `${events ? 'e' : 'r'}:${String(values[2])}:${String(values[3])}`;
        if (rows.has(key)) return { rows: [] };
        const id = `row-${++next}`;
        rows.set(
          key,
          events
            ? {
                id,
                status: 'received',
                event_type: values[4],
                tenant_id: values[0],
                billing_account_id: values[1],
                payload: JSON.parse(String(values[5])),
              }
            : {
                id,
                tenant_id: values[0],
                billing_account_id: values[1],
                object_type: values[4],
                object_id: values[5],
                outcome: values[6],
                details: JSON.parse(String(values[7])),
              },
        );
        return { rows: [{ id }] };
      }
      const row = rows.get(`${events ? 'e' : 'r'}:${String(values[0])}:${String(values[1])}`);
      return { rows: row ? [row] : [] };
    },
  };
  return { db, rows, statements };
}

const event = {
  provider: 'stripe' as const,
  providerEventId: 'evt_1',
  eventType: 'invoice.paid',
  payload: { id: 'evt_1' },
};

describe('payment event store', () => {
  it('records an event once and reports a replay as a duplicate of the retained row', async () => {
    const { db, rows } = fakeDatabase();
    const store = createPaymentEventStore(db, { schema: 'billing_test' });
    const first = await store.recordEvent(event);
    expect(first.outcome).toBe('recorded');
    await expect(store.recordEvent(event)).resolves.toEqual({
      outcome: 'duplicate',
      id: first.id,
      status: 'received',
    });
    expect(rows.size).toBe(1);
  });

  it('returns each retained replay status and refuses an absent or unknown status', async () => {
    const { db, rows } = fakeDatabase();
    const store = createPaymentEventStore(db);
    const { id } = await store.recordEvent(event);
    const row = rows.get('e:stripe:evt_1')!;
    for (const status of ['received', 'processing', 'processed', 'ignored', 'failed']) {
      row['status'] = status;
      await expect(store.recordEvent(event)).resolves.toEqual({ outcome: 'duplicate', id, status });
    }
    for (const status of [undefined, null, 'unknown', 1]) {
      row['status'] = status;
      await expect(store.recordEvent(event)).rejects.toMatchObject({ reason: 'unavailable' });
    }
    delete row['status'];
    await expect(store.recordEvent(event)).rejects.toMatchObject({ reason: 'unavailable' });
    await expect(store.recordEvent({ ...event, eventType: 'different' })).rejects.toMatchObject({
      reason: 'conflict',
    });
  });

  it('rejects a reused event id that carries another event type', async () => {
    const { db } = fakeDatabase();
    const store = createPaymentEventStore(db);
    await store.recordEvent(event);
    await expect(
      store.recordEvent({ ...event, eventType: 'customer.subscription.deleted' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
  });

  it('binds the entire event claim while ignoring JSON object key order', async () => {
    const { db } = fakeDatabase();
    const store = createPaymentEventStore(db);
    const input = {
      ...event,
      tenantId: TENANT,
      billingAccountId: ACCOUNT,
      payload: { nested: { x: 1, y: [2, 3] } },
    };
    await store.recordEvent(input);
    await expect(
      store.recordEvent({ ...input, payload: { nested: { y: [2, 3], x: 1 } } }),
    ).resolves.toMatchObject({ outcome: 'duplicate' });
    for (const changed of [
      { ...input, tenantId: '33333333-3333-4333-8333-333333333333' },
      { ...input, billingAccountId: '44444444-4444-4444-8444-444444444444' },
      { ...input, payload: { nested: { x: 1, y: [3, 2] } } },
      event,
    ])
      await expect(store.recordEvent(changed)).rejects.toMatchObject({ reason: 'conflict' });
  });

  it('rejects lossy and unserializable JSON without leaking exception text', async () => {
    const { db, statements } = fakeDatabase();
    const store = createPaymentEventStore(db);
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    for (const payload of [
      circular,
      { x: NaN },
      { x: undefined },
      { x: 1n },
      {
        toJSON() {
          throw new Error('private-payment-marker');
        },
      },
    ]) {
      const error = await store.recordEvent({ ...event, payload }).catch((error: unknown) => error);
      expect(error).toMatchObject({ reason: 'invalid' });
      expect(String(error)).not.toContain('private-payment-marker');
    }
    expect(statements).toEqual([]);
  });

  it('validates input before any query and mirrors the attribution check', async () => {
    const { db, statements } = fakeDatabase();
    const store = createPaymentEventStore(db);
    for (const input of [
      { ...event, providerEventId: '' },
      { ...event, provider: 'paypal' as never },
      { ...event, payload: [] as never },
      { ...event, tenantId: 'not-a-uuid' },
      { ...event, billingAccountId: ACCOUNT },
    ])
      await expect(store.recordEvent(input)).rejects.toMatchObject({ reason: 'invalid' });
    expect(statements).toHaveLength(0);
    await expect(
      store.recordEvent({ ...event, tenantId: TENANT, billingAccountId: ACCOUNT }),
    ).resolves.toMatchObject({ outcome: 'recorded' });
    expect(() => createPaymentEventStore(db, { schema: 'bad"schema' })).toThrow(
      PaymentEventStoreError,
    );
  });

  it('keeps driver errors out of the thrown error', async () => {
    const store = createPaymentEventStore({
      async query() {
        throw new Error('connection to postgres://user:secret@host failed with $6 payload');
      },
    });
    const error = await store.recordEvent(event).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PaymentEventStoreError);
    expect(String(error)).not.toContain('secret');
    expect((error as PaymentEventStoreError).reason).toBe('unavailable');
  });

  it('records a reconciliation outcome once per key and rejects a key reused for another object', async () => {
    const { db } = fakeDatabase();
    const store = createPaymentEventStore(db);
    const record = {
      provider: 'stripe' as const,
      reconciliationKey: 'stripe:subscription:sub_1:run-1',
      objectType: 'subscription' as const,
      objectId: 'sub_1',
      outcome: 'mismatched' as const,
      details: { differences: ['status'] },
    };
    const first = await store.recordReconciliation(record);
    expect(first.outcome).toBe('recorded');
    await expect(store.recordReconciliation(record)).resolves.toEqual({
      outcome: 'duplicate',
      id: first.id,
    });
    await expect(
      store.recordReconciliation({ ...record, objectId: 'sub_2' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      store.recordReconciliation({ ...record, outcome: 'unknown' as never }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('retains the result on replay and rejects changes to the attributed identity', async () => {
    const { db, rows } = fakeDatabase();
    const store = createPaymentEventStore(db);
    const record = {
      provider: 'stripe' as const,
      reconciliationKey: 'stripe:subscription:sub_1:retry',
      objectType: 'subscription' as const,
      objectId: 'sub_1',
      outcome: 'matched' as const,
      details: {},
    };
    const attributed = { ...record, tenantId: TENANT, billingAccountId: ACCOUNT };
    const { id } = await store.recordReconciliation(attributed);

    await expect(
      store.recordReconciliation({ ...attributed, outcome: 'missing' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    for (const input of [
      { ...record, outcome: 'duplicate' as const },
      { ...attributed, details: { drift: true } },
      { ...attributed, tenantId: '33333333-3333-4333-8333-333333333333' },
      { ...attributed, billingAccountId: '44444444-4444-4444-8444-444444444444' },
    ]) {
      await expect(store.recordReconciliation(input)).rejects.toMatchObject({ reason: 'conflict' });
    }
    expect([...rows.values()]).toEqual([
      {
        id,
        object_type: 'subscription',
        object_id: 'sub_1',
        outcome: 'matched',
        details: {},
        tenant_id: TENANT,
        billing_account_id: ACCOUNT,
      },
    ]);

    const ambiguous = { ...record, reconciliationKey: 'stripe:subscription:sub_1:ambiguous' };
    await store.recordReconciliation({ ...ambiguous, outcome: 'duplicate' });
    await expect(
      store.recordReconciliation({ ...attributed, reconciliationKey: ambiguous.reconciliationKey }),
    ).rejects.toMatchObject({ reason: 'conflict' });
  });
});

describe('payment credential guard', () => {
  it('requires an explicit true capability result', async () => {
    for (const safe of [false, undefined, null, 'true', 1]) {
      await expect(
        assertPaymentIngestionRole({ query: async () => ({ rows: [{ safe }] }) }, 'public'),
      ).rejects.toMatchObject({ reason: 'unsafe_role' });
    }
    await expect(
      assertPaymentIngestionRole({ query: async () => ({ rows: [] }) }, 'public'),
    ).rejects.toMatchObject({ reason: 'unsafe_role' });
    await expect(
      assertPaymentIngestionRole({ query: async () => ({ rows: [{ safe: true }] }) }, 'public'),
    ).resolves.toBeUndefined();
  });
});

describe('billing channel and payment provider mapping', () => {
  it('maps the marketplace channel to the github_marketplace provider and back', () => {
    expect(paymentProviderForChannel('marketplace')).toBe('github_marketplace');
    expect(paymentProviderForChannel('stripe')).toBe('stripe');
    expect(paymentProviderForChannel('invoice')).toBe('invoice');
    expect(paymentProviderForChannel('disabled')).toBeUndefined();
    expect(billingChannelForProvider('github_marketplace')).toBe('marketplace');
    expect(billingChannelForProvider('stripe')).toBe('stripe');
    expect(billingChannelForProvider('invoice')).toBe('invoice');
  });
});
