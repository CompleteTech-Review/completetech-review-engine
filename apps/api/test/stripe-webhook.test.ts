import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import { PaymentEventStoreError, type PaymentProviderEventInput } from '@ctr/db';
import { buildApp, type LogSink } from '../src/app.js';
import {
  extractStripeAmount,
  projectStripeEvent,
  stripeSubscriptionId,
  STRIPE_WEBHOOK_URL,
  verifyStripeSignature,
  type StripeEventSink,
} from '../src/stripe-webhook.js';

/** Signatures are computed here with node:crypto, independently of the verifier. */
const CURRENT = 'whsec_current-stripe-secret-01';
const PREVIOUS = 'whsec_previous-stripe-secret-02';
const RETIRED = 'whsec_retired-stripe-secret-03';
const NOW = 1_794_900_000;

function sign(secret: string, body: Buffer, timestamp = NOW): string {
  const digest = createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), body]))
    .digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

const event = (overrides: Record<string, unknown> = {}) =>
  Buffer.from(
    JSON.stringify({
      id: 'evt_1Abc',
      object: 'event',
      type: 'invoice.paid',
      created: NOW,
      livemode: false,
      api_version: '2026-01-01',
      data: {
        object: {
          id: 'in_1',
          object: 'invoice',
          customer: 'cus_1',
          subscription: 'sub_1',
          status: 'paid',
          amount_paid: 4200,
          currency: 'usd',
          customer_email: 'payer@example.test',
        },
      },
      ...overrides,
    }),
  );

describe('verifyStripeSignature', () => {
  const body = event();

  it('accepts the current and previous secrets and reports which matched', () => {
    expect(verifyStripeSignature([CURRENT, PREVIOUS], body, sign(CURRENT, body), NOW)).toEqual({
      ok: true,
      keyGeneration: 0,
      timestamp: NOW,
    });
    expect(verifyStripeSignature([CURRENT, PREVIOUS], body, sign(PREVIOUS, body), NOW)).toEqual({
      ok: true,
      keyGeneration: 1,
      timestamp: NOW,
    });
  });

  it('accepts any matching v1 among several and ignores other schemes', () => {
    const valid = sign(CURRENT, body).split(',')[1];
    const header = `t=${NOW},v0=${'0'.repeat(64)},v1=${'a'.repeat(64)},${valid}`;
    expect(verifyStripeSignature([CURRENT], body, header, NOW)).toMatchObject({ ok: true });
  });

  it('rejects a wrong secret, a modified body or timestamp, and no keys', () => {
    const header = sign(CURRENT, body);
    expect(verifyStripeSignature([RETIRED], body, header, NOW)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(verifyStripeSignature([CURRENT], Buffer.from(`${body} `), header, NOW)).toMatchObject({
      reason: 'mismatch',
    });
    const shifted = header.replace(`t=${NOW}`, `t=${NOW + 1}`);
    expect(verifyStripeSignature([CURRENT], body, shifted, NOW)).toMatchObject({
      reason: 'mismatch',
    });
    expect(verifyStripeSignature([], body, header, NOW)).toMatchObject({ reason: 'mismatch' });
  });

  it('rejects timestamps outside the tolerance in either direction', () => {
    const old = sign(CURRENT, body, NOW - 301);
    const future = sign(CURRENT, body, NOW + 301);
    expect(verifyStripeSignature([CURRENT], body, old, NOW)).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(verifyStripeSignature([CURRENT], body, future, NOW)).toMatchObject({ reason: 'stale' });
    expect(
      verifyStripeSignature([CURRENT], body, sign(CURRENT, body, NOW - 300), NOW),
    ).toMatchObject({ ok: true });
    expect(verifyStripeSignature([CURRENT], body, old, NOW, 600)).toMatchObject({ ok: true });
  });

  it('fails closed for invalid clock and tolerance configuration', () => {
    for (const now of [NaN, Infinity, -Infinity])
      expect(verifyStripeSignature([CURRENT], body, sign(CURRENT, body), now).ok).toBe(false);
    for (const tolerance of [NaN, Infinity, -1])
      expect(verifyStripeSignature([CURRENT], body, sign(CURRENT, body), NOW, tolerance).ok).toBe(
        false,
      );
  });

  it('rejects malformed headers', () => {
    const valid = sign(CURRENT, body);
    for (const header of [
      undefined,
      ['a', 'b'],
      '',
      `v1=${'a'.repeat(64)}`,
      `t=${NOW}`,
      `t=${NOW},t=${NOW},${valid.split(',')[1]}`,
      `t=abc,${valid.split(',')[1]}`,
      `t=${NOW},v1=${'A'.repeat(64)}`,
      `t=${NOW},v1=abc`,
      `${valid},junk`,
      `${valid},${'x'.repeat(5000)}`,
    ])
      expect(verifyStripeSignature([CURRENT], body, header, NOW)).toEqual({
        ok: false,
        reason: 'malformed',
      });
  });
});

describe('projectStripeEvent', () => {
  it('keeps only the allowlisted fields and integer minor units with an upper-case currency', () => {
    const projected = projectStripeEvent(event());
    expect(projected).toEqual({
      provider: 'stripe',
      providerEventId: 'evt_1Abc',
      eventType: 'invoice.paid',
      payload: {
        id: 'evt_1Abc',
        type: 'invoice.paid',
        created: NOW,
        livemode: false,
        api_version: '2026-01-01',
        object: {
          id: 'in_1',
          object: 'invoice',
          customer: 'cus_1',
          subscription: 'sub_1',
          status: 'paid',
          amount: { minor: 4200, currency: 'USD' },
        },
      },
    });
    expect(JSON.stringify(projected)).not.toContain('payer@example.test');
  });

  describe('subscription id across invoice API versions', () => {
    const invoice = (fields: Record<string, unknown>, apiVersion = '2025-03-31.basil') =>
      event({
        api_version: apiVersion,
        data: {
          object: {
            id: 'in_1',
            object: 'invoice',
            customer: 'cus_1',
            status: 'paid',
            amount_paid: 4200,
            currency: 'usd',
            ...fields,
          },
        },
      });
    const subscriptionOf = (body: Buffer) =>
      (projectStripeEvent(body)?.payload['object'] as Record<string, unknown>)['subscription'];

    it('reads the basil parent.subscription_details.subscription field', () => {
      const body = invoice({
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription: 'sub_basil', metadata: { owner: 'x@y.test' } },
        },
      });
      expect(subscriptionOf(body)).toBe('sub_basil');
      expect(JSON.stringify(projectStripeEvent(body))).not.toContain('x@y.test');
      // An expanded subscription object contributes only its id.
      expect(
        subscriptionOf(
          invoice({ parent: { subscription_details: { subscription: { id: 'sub_exp' } } } }),
        ),
      ).toBe('sub_exp');
    });

    it('falls back to the legacy top-level field for older versions and other objects', () => {
      expect(subscriptionOf(invoice({ subscription: 'sub_legacy' }, '2024-06-20'))).toBe(
        'sub_legacy',
      );
      expect(
        subscriptionOf(invoice({ parent: null, subscription: 'sub_legacy' }, '2024-06-20')),
      ).toBe('sub_legacy');
      expect(
        subscriptionOf(
          invoice({ parent: { subscription_details: null }, subscription: 'sub_legacy' }),
        ),
      ).toBe('sub_legacy');
      expect(
        subscriptionOf(
          invoice({
            parent: { subscription_details: { subscription: null } },
            subscription: 'sub_l',
          }),
        ),
      ).toBe('sub_l');
      expect(subscriptionOf(invoice({ parent: null }))).toBeNull();
    });

    it('lets a present basil field decide over the legacy field, even when malformed', () => {
      expect(
        subscriptionOf(
          invoice({
            parent: { subscription_details: { subscription: 'sub_basil' } },
            subscription: 'sub_legacy',
          }),
        ),
      ).toBe('sub_basil');
      expect(
        subscriptionOf(
          invoice({
            parent: { subscription_details: { subscription: 'not a valid id!' } },
            subscription: 'sub_legacy',
          }),
        ),
      ).toBeNull();
      expect(stripeSubscriptionId({ parent: [], subscription: 'sub_x' })).toBe('sub_x');
    });

    it('projects the same id identically from either shape, so replays stay stable', () => {
      const basil = projectStripeEvent(
        invoice({ parent: { subscription_details: { subscription: 'sub_1' } } }),
      );
      const legacy = projectStripeEvent(invoice({ subscription: 'sub_1' }));
      expect(basil?.payload['object']).toEqual(legacy?.payload['object']);
      expect(basil?.payload['api_version']).toBe('2025-03-31.basil');
    });
  });

  it('refuses events without the required envelope', () => {
    for (const body of [
      Buffer.from('not json'),
      Buffer.from('[]'),
      event({ id: 'ch_1' }),
      event({ type: 'Invoice Paid' }),
      event({ created: '1' }),
      event({ created: -1 }),
      event({ livemode: 'false' }),
      event({ data: {} }),
    ])
      expect(projectStripeEvent(body)).toBeUndefined();
  });

  it('extracts amounts only as safe non-negative integers with a valid currency', () => {
    expect(extractStripeAmount({ amount_total: 999, currency: 'eur' })).toEqual({
      minor: 999,
      currency: 'EUR',
    });
    expect(extractStripeAmount({ amount: 12.5, currency: 'usd' })).toBeNull();
    expect(extractStripeAmount({ amount: -1, currency: 'usd' })).toBeNull();
    expect(extractStripeAmount({ amount: 100, currency: 'US' })).toBeNull();
    expect(extractStripeAmount({ currency: 'usd' })).toBeNull();
    expect(extractStripeAmount({ customer: { id: 'cus_1' } })).toBeNull();
  });
});

describe('Stripe webhook route', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  function fakeSink() {
    const seen = new Set<string>();
    const recorded: PaymentProviderEventInput[] = [];
    const sink: StripeEventSink = {
      async recordEvent(input) {
        if (seen.has(input.providerEventId))
          return { outcome: 'duplicate', id: 'row-1', status: 'processed' };
        seen.add(input.providerEventId);
        recorded.push(input);
        return { outcome: 'recorded', id: 'row-1' };
      },
    };
    return { sink, recorded };
  }

  function build(env: Record<string, string>, sink?: StripeEventSink, logs: string[] = []) {
    const logStream: LogSink = { write: (chunk) => void logs.push(chunk) };
    const app = buildApp({
      config: parseConfig({ LOG_LEVEL: 'info', ...env }),
      logStream,
      ...(sink ? { paymentEvents: sink } : {}),
    });
    apps.push(app);
    return app;
  }

  const stripeEnv = {
    BILLING_MODE: 'stripe',
    STRIPE_WEBHOOK_SECRET: CURRENT,
    STRIPE_WEBHOOK_SECRET_PREVIOUS: PREVIOUS,
  };
  const post = (
    app: FastifyInstance,
    body: Buffer,
    signature?: string,
    type = 'application/json',
  ) =>
    app.inject({
      method: 'POST',
      url: STRIPE_WEBHOOK_URL,
      payload: body,
      headers: {
        'content-type': type,
        ...(signature === undefined ? {} : { 'stripe-signature': signature }),
      },
    });
  const nowSigned = (secret: string, body: Buffer) =>
    sign(secret, body, Math.floor(Date.now() / 1000));

  it('persists a verified event once and acknowledges a processed replay', async () => {
    const { sink, recorded } = fakeSink();
    const app = build(stripeEnv, sink);
    const body = event();
    const first = await post(
      app,
      body,
      nowSigned(CURRENT, body),
      'application/json; charset=utf-8',
    );
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ received: true, duplicate: false });
    const replay = await post(app, body, nowSigned(PREVIOUS, body));
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ received: true, duplicate: true });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.payload).not.toHaveProperty('data');
  });

  it.each(['received', 'processing', 'failed'] as const)(
    'keeps a %s replay unavailable without exposing the retained event',
    async (status) => {
      const logs: string[] = [];
      const app = build(
        stripeEnv,
        {
          async recordEvent() {
            return { outcome: 'duplicate', id: 'retained-event-id', status };
          },
        },
        logs,
      );
      const body = event();
      const replay = await post(app, body, nowSigned(CURRENT, body));
      expect(replay.statusCode).toBe(503);
      expect(replay.json()).toEqual({
        error: 'webhook_unavailable',
        message: 'Webhook acceptance is not available',
      });
      expect(logs.join('')).not.toContain('stripe webhook accepted');
      expect(logs.join('')).not.toContain('retained-event-id');
    },
  );

  it('acknowledges an ignored replay without exposing processing status', async () => {
    const app = build(stripeEnv, {
      async recordEvent() {
        return { outcome: 'duplicate', id: 'row-1', status: 'ignored' };
      },
    });
    const body = event();
    const replay = await post(app, body, nowSigned(CURRENT, body));
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ received: true, duplicate: true });
  });

  it('rejects a legacy duplicate response without retained status', async () => {
    const app = build(stripeEnv, {
      async recordEvent() {
        return { outcome: 'duplicate', id: 'row-1' };
      },
    } as unknown as StripeEventSink);
    const body = event();
    expect((await post(app, body, nowSigned(CURRENT, body))).statusCode).toBe(503);
  });

  it('rejects unsigned, mis-signed and stale deliveries without storing them', async () => {
    const { sink, recorded } = fakeSink();
    const logs: string[] = [];
    const app = build(stripeEnv, sink, logs);
    const body = event();
    const signature = nowSigned(RETIRED, body);
    for (const header of [undefined, signature, sign(CURRENT, body, 1_000_000)]) {
      const response = await post(app, body, header);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'invalid_signature' });
    }
    expect(recorded).toHaveLength(0);
    const output = logs.join('');
    expect(output).toContain('"reason":"stale"');
    expect(output).not.toContain(signature.slice(13));
    expect(output).not.toContain(CURRENT);
  });

  it('rejects a verified body that is not a Stripe event, and non-JSON content', async () => {
    const { sink, recorded } = fakeSink();
    const app = build(stripeEnv, sink);
    const body = Buffer.from('{"id":"nope"}');
    expect((await post(app, body, nowSigned(CURRENT, body))).json()).toMatchObject({
      error: 'invalid_event',
    });
    expect((await post(app, body, nowSigned(CURRENT, body), 'text/plain')).statusCode).toBe(415);
    expect(recorded).toHaveLength(0);
  });

  it('answers 503 when persistence or the secret is missing, or the store fails', async () => {
    const body = event();
    const noSink = build(stripeEnv);
    expect((await post(noSink, body, nowSigned(CURRENT, body))).statusCode).toBe(503);
    const noSecret = build({ BILLING_MODE: 'stripe' }, fakeSink().sink);
    expect((await post(noSecret, body, nowSigned(CURRENT, body))).statusCode).toBe(503);
    const failing = build(stripeEnv, {
      async recordEvent() {
        throw new PaymentEventStoreError('unavailable');
      },
    });
    const response = await post(failing, body, nowSigned(CURRENT, body));
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: 'webhook_unavailable' });
  });

  it('rejects conflicting claims and oversized bodies without exposing event data', async () => {
    const logs: string[] = [];
    let calls = 0;
    const app = build(
      stripeEnv,
      {
        async recordEvent() {
          calls += 1;
          throw new PaymentEventStoreError('conflict');
        },
      },
      logs,
    );
    const body = event();
    expect((await post(app, body, nowSigned(CURRENT, body))).statusCode).toBe(503);
    const large = Buffer.alloc(256 * 1024 + 1, 'x');
    expect((await post(app, large, nowSigned(CURRENT, large))).statusCode).toBe(413);
    expect(calls).toBe(1);
    expect(logs.join('')).toContain('persistence_conflict');
    expect(logs.join('')).not.toContain('payer@example.test');
  });

  it('does not expose the route unless BILLING_MODE is stripe', async () => {
    const body = event();
    const app = build({ STRIPE_WEBHOOK_SECRET: CURRENT }, fakeSink().sink);
    expect((await post(app, body, nowSigned(CURRENT, body))).statusCode).toBe(404);
  });
});
