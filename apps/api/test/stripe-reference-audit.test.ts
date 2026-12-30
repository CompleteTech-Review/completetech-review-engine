import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import type { PaymentProviderEventInput } from '@ctr/db';
import { buildApp, type LogSink } from '../src/app.js';
import { STRIPE_WEBHOOK_URL, type StripeEventSink } from '../src/stripe-webhook.js';

const SECRET = 'whsec_synthetic-audit-secret';
const NOW = Math.floor(Date.now() / 1000);
const SENTINELS = [
  'sentinel_payment_card_nested',
  'sentinel_customer_expanded_record',
  'sentinel_metadata_private_value',
  'sentinel_unrelated_event_field',
  'sentinel_sink_failure_detail',
];

function sign(body: Buffer): string {
  const digest = createHmac('sha256', SECRET)
    .update(Buffer.concat([Buffer.from(`${NOW}.`), body]))
    .digest('hex');
  return `t=${NOW},v1=${digest}`;
}

function invoiceBody(shape: 'legacy' | 'basil'): Buffer {
  const subscription =
    shape === 'legacy'
      ? { subscription: 'sub_legacy_42' }
      : {
          parent: {
            type: 'subscription_details',
            subscription_details: {
              subscription: {
                id: 'sub_basil_42',
                metadata: { private: SENTINELS[2] },
                payment_method_details: { note: SENTINELS[0] },
              },
              metadata: { private: SENTINELS[2] },
            },
          },
        };
  return Buffer.from(
    JSON.stringify({
      id: `evt_audit_${shape}`,
      object: 'event',
      type: 'invoice.paid',
      created: NOW,
      livemode: false,
      api_version: shape === 'legacy' ? '2024-06-20' : '2025-03-31.basil',
      metadata: { private: SENTINELS[2] },
      unrelated_event_detail: SENTINELS[3],
      data: {
        object: {
          id: `in_${shape}_42`,
          object: 'invoice',
          customer: {
            id: `cus_${shape}_42`,
            name: SENTINELS[1],
            email: SENTINELS[1],
            address: { line1: SENTINELS[1] },
            metadata: { private: SENTINELS[2] },
          },
          ...subscription,
          status: 'paid',
          amount_paid: 4200,
          currency: 'usd',
          metadata: { private: SENTINELS[2] },
          payment_method_details: {
            card: { last4: '0000', note: SENTINELS[0] },
          },
          unrelated_invoice_detail: SENTINELS[3],
        },
      },
    }),
  );
}

describe('Stripe webhook stored-reference audit', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  function build(sink: StripeEventSink, logs: string[]) {
    const logStream: LogSink = { write: (chunk) => void logs.push(chunk) };
    const app = buildApp({
      config: parseConfig({
        LOG_LEVEL: 'info',
        BILLING_MODE: 'stripe',
        STRIPE_WEBHOOK_SECRET: SECRET,
      }),
      logStream,
      paymentEvents: sink,
    });
    apps.push(app);
    return app;
  }

  async function deliver(app: FastifyInstance, body: Buffer) {
    return app.inject({
      method: 'POST',
      url: STRIPE_WEBHOOK_URL,
      payload: body,
      headers: { 'content-type': 'application/json', 'stripe-signature': sign(body) },
    });
  }

  it.each(['legacy', 'basil'] as const)(
    'stores the complete minimized input for %s invoice data and repeated delivery',
    async (shape) => {
      const captured: PaymentProviderEventInput[] = [];
      const sink: StripeEventSink = {
        async recordEvent(input) {
          captured.push(structuredClone(input));
          return captured.length === 1
            ? { outcome: 'recorded', id: 'stored-row' }
            : { outcome: 'duplicate', id: 'stored-row', status: 'processed' };
        },
      };
      const logs: string[] = [];
      const app = build(sink, logs);
      const body = invoiceBody(shape);
      const first = await deliver(app, body);
      const replay = await deliver(app, body);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({ received: true, duplicate: false });
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toEqual({ received: true, duplicate: true });

      const subscription = shape === 'legacy' ? 'sub_legacy_42' : 'sub_basil_42';
      const expected: PaymentProviderEventInput = {
        provider: 'stripe',
        providerEventId: `evt_audit_${shape}`,
        eventType: 'invoice.paid',
        payload: {
          id: `evt_audit_${shape}`,
          type: 'invoice.paid',
          created: NOW,
          livemode: false,
          api_version: shape === 'legacy' ? '2024-06-20' : '2025-03-31.basil',
          object: {
            id: `in_${shape}_42`,
            object: 'invoice',
            customer: `cus_${shape}_42`,
            subscription,
            status: 'paid',
            amount: { minor: 4200, currency: 'USD' },
          },
        },
      };
      expect(captured).toEqual([expected, expected]);
      const exposed = `${first.body}\n${replay.body}\n${logs.join('')}\n${JSON.stringify(captured)}`;
      for (const sentinel of SENTINELS.slice(0, 4)) expect(exposed).not.toContain(sentinel);
    },
  );

  it('keeps sink failure details out of the response and application logs', async () => {
    const logs: string[] = [];
    const app = build(
      {
        async recordEvent() {
          throw new Error(SENTINELS[4]);
        },
      },
      logs,
    );
    const response = await deliver(app, invoiceBody('basil'));
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: 'webhook_unavailable',
      message: 'Webhook acceptance is not available',
    });
    expect(`${response.body}\n${logs.join('')}`).not.toContain(SENTINELS[4]);
    for (const sentinel of SENTINELS.slice(0, 4))
      expect(`${response.body}\n${logs.join('')}`).not.toContain(sentinel);
  });
});
