import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  PaymentEventStoreError,
  type PaymentProviderEventInput,
  type PaymentEventWriteResult,
} from '@ctr/db';

/**
 * Stripe webhook ingress: `Stripe-Signature` verification and idempotent persistence.
 *
 * Stripe signs `<t>.<raw body>` with HMAC-SHA256 under the endpoint secret and sends
 * `t=<unix seconds>,v1=<hex>[,v1=<hex>...]`. Every configured key is compared against
 * every `v1` value with `timingSafeEqual`; the loop never stops early. A timestamp
 * outside the tolerance window, in either direction, is refused so a captured delivery
 * cannot be replayed later. Only a minimized projection of a verified event is stored,
 * never the raw body, and access changes are not made here (see #846 follow-ups).
 *
 * Reference: https://docs.stripe.com/webhooks#verify-manually
 */

export const STRIPE_SIGNATURE_HEADER = 'stripe-signature';
export const STRIPE_WEBHOOK_URL = '/webhooks/stripe';
export const DEFAULT_STRIPE_TOLERANCE_SECONDS = 300;
export const MAX_STRIPE_PAYLOAD_BYTES = 256 * 1024;

const MAX_HEADER_LENGTH = 4096;
const MAX_SIGNATURES = 8;
const DIGEST_BYTES = 32;
const TIMESTAMP = /^\d{1,12}$/;
const V1 = /^[0-9a-f]{64}$/;

export type StripeSignatureResult =
  | { readonly ok: true; readonly keyGeneration: number; readonly timestamp: number }
  | { readonly ok: false; readonly reason: 'malformed' | 'mismatch' | 'stale' };

function parseHeader(value: unknown): { timestamp: string; signatures: Buffer[] } | undefined {
  if (typeof value !== 'string' || value.length > MAX_HEADER_LENGTH) return undefined;
  let timestamp: string | undefined;
  const signatures: Buffer[] = [];
  for (const part of value.split(',')) {
    const separator = part.indexOf('=');
    if (separator <= 0) return undefined;
    const key = part.slice(0, separator).trim();
    const item = part.slice(separator + 1).trim();
    if (key === 't') {
      if (timestamp !== undefined || !TIMESTAMP.test(item)) return undefined;
      timestamp = item;
    } else if (key === 'v1') {
      if (!V1.test(item) || signatures.length >= MAX_SIGNATURES) return undefined;
      signatures.push(Buffer.from(item, 'hex'));
    }
    // Other schemes (for example the test-mode `v0`) are ignored, as Stripe specifies.
  }
  return timestamp === undefined || signatures.length === 0 ? undefined : { timestamp, signatures };
}

/** Verify a raw body against `Stripe-Signature` for every configured key. */
export function verifyStripeSignature(
  keys: readonly string[],
  body: Buffer,
  header: unknown,
  nowSeconds: number,
  toleranceSeconds: number = DEFAULT_STRIPE_TOLERANCE_SECONDS,
): StripeSignatureResult {
  if (!Number.isFinite(nowSeconds) || !Number.isFinite(toleranceSeconds) || toleranceSeconds < 0)
    return { ok: false, reason: 'malformed' };
  const parsed = parseHeader(header);
  // A malformed header still runs every comparison against a zero digest.
  const timestamp = parsed?.timestamp ?? '0';
  const candidates = parsed?.signatures ?? [Buffer.alloc(DIGEST_BYTES)];
  const signed = Buffer.concat([Buffer.from(`${timestamp}.`), body]);
  let matched: number | undefined;
  for (const [index, key] of keys.entries()) {
    const expected = createHmac('sha256', key).update(signed).digest();
    for (const candidate of candidates) {
      if (timingSafeEqual(expected, candidate) && matched === undefined) matched = index;
    }
  }
  if (parsed === undefined) return { ok: false, reason: 'malformed' };
  if (matched === undefined) return { ok: false, reason: 'mismatch' };
  const seconds = Number(timestamp);
  if (Math.abs(nowSeconds - seconds) > toleranceSeconds) return { ok: false, reason: 'stale' };
  return { ok: true, keyGeneration: matched, timestamp: seconds };
}

const EVENT_ID = /^evt_[A-Za-z0-9_]{1,250}$/;
const EVENT_TYPE = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;
const OBJECT_ID = /^[A-Za-z0-9_]{1,255}$/;
const CURRENCY = /^[a-z]{3}$/;
/** Amount fields in preference order: invoices, then checkout sessions, then charges. */
const AMOUNT_FIELDS = ['amount_paid', 'amount_total', 'amount'] as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function objectId(value: unknown): string | null {
  const id = typeof value === 'string' ? value : record(value)?.['id'];
  return typeof id === 'string' && OBJECT_ID.test(id) ? id : null;
}

/** Integer minor units and an upper-case ISO currency, per the 0004 conventions. */
export function extractStripeAmount(
  object: Record<string, unknown>,
): { minor: number; currency: string } | null {
  const currency = object['currency'];
  if (typeof currency !== 'string' || !CURRENCY.test(currency)) return null;
  for (const field of AMOUNT_FIELDS) {
    const amount = object[field];
    if (amount === undefined || amount === null) continue;
    return Number.isSafeInteger(amount) && (amount as number) >= 0
      ? { minor: amount as number, currency: currency.toUpperCase() }
      : null;
  }
  return null;
}

/**
 * The subscription an event object refers to.
 *
 * A webhook body follows the endpoint's API version (reported as the event's
 * `api_version`), not the `Stripe-Version` this service sends on its own API requests, so
 * both invoice shapes must be read. Stripe's `2025-03-31.basil` changelog moved the
 * invoice's subscription from `subscription` to `parent.subscription_details.subscription`;
 * other objects, such as checkout sessions, still carry a top-level `subscription`.
 * Precedence: when `parent.subscription_details.subscription` is present (not
 * null/undefined) it alone decides, and a malformed value projects as `null` rather than
 * falling back to a possibly contradicting legacy field. Otherwise the legacy top-level
 * `subscription` is used. The result does not depend on which shape carried the id.
 *
 * Changing this projection is a breaking change for replay deduplication: stored payloads
 * are immutable (0048) and a retry whose new projection differs is a `conflict` (503).
 */
export function stripeSubscriptionId(object: Record<string, unknown>): string | null {
  const nested = record(record(object['parent'])?.['subscription_details'])?.['subscription'];
  if (nested !== undefined && nested !== null) return objectId(nested);
  return objectId(object['subscription']);
}

/** Parse a verified body into the minimized record that is persisted. */
export function projectStripeEvent(body: Buffer): PaymentProviderEventInput | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
  const event = record(parsed);
  const object = record(record(event?.['data'])?.['object']);
  const id = event?.['id'];
  const type = event?.['type'];
  const created = event?.['created'];
  const livemode = event?.['livemode'];
  if (
    !event ||
    !object ||
    typeof id !== 'string' ||
    !EVENT_ID.test(id) ||
    typeof type !== 'string' ||
    type.length > 128 ||
    !EVENT_TYPE.test(type) ||
    !Number.isSafeInteger(created) ||
    (created as number) < 0 ||
    typeof livemode !== 'boolean'
  )
    return undefined;
  // Recorded, not validated: the endpoint's version is account configuration, and refusing an
  // unrecognized version would drop verified events. The projection reads both known shapes.
  const apiVersion = event['api_version'];
  const kind = object['object'];
  const status = object['status'];
  return {
    provider: 'stripe',
    providerEventId: id,
    eventType: type,
    payload: {
      id,
      type,
      created,
      livemode,
      api_version: typeof apiVersion === 'string' && apiVersion.length <= 32 ? apiVersion : null,
      object: {
        id: objectId(object['id']),
        object: typeof kind === 'string' && OBJECT_ID.test(kind) ? kind : null,
        customer: objectId(object['customer']),
        subscription: stripeSubscriptionId(object),
        status: typeof status === 'string' && OBJECT_ID.test(status) ? status : null,
        amount: extractStripeAmount(object),
      },
    },
  };
}

export interface StripeEventSink {
  recordEvent(input: PaymentProviderEventInput): Promise<PaymentEventWriteResult>;
}

export interface StripeWebhookOptions {
  readonly secrets: {
    readonly current?: string | undefined;
    readonly previous?: string | undefined;
  };
  /** Absent means persistence is not configured; deliveries get 503 so Stripe retries. */
  readonly sink?: StripeEventSink;
  readonly toleranceSeconds?: number;
  readonly nowSeconds?: () => number;
}

function send(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.status(status).send({ error, message });
}

export function registerStripeWebhook(app: FastifyInstance, options: StripeWebhookOptions): void {
  const keys = [options.secrets.current, options.secrets.previous].filter(
    (key): key is string => typeof key === 'string' && key.length > 0,
  );
  const now = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: MAX_STRIPE_PAYLOAD_BYTES },
      (_request, body, done) => done(null, body),
    );
    scope.setErrorHandler(async (error, _request, reply) => {
      const status =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? Number(error.statusCode)
          : 500;
      if (status === 413) return send(reply, 413, 'payload_too_large', 'Payload too large');
      if (status === 415)
        return send(reply, 415, 'unsupported_media_type', 'Unsupported content type');
      if (status >= 400 && status < 500) return send(reply, 400, 'bad_request', 'Bad request');
      return send(reply, 503, 'webhook_unavailable', 'Webhook acceptance is not available');
    });

    scope.post(
      STRIPE_WEBHOOK_URL,
      { config: { authorization: { kind: 'webhook' } }, bodyLimit: MAX_STRIPE_PAYLOAD_BYTES },
      async (request, reply) => {
        if (keys.length === 0 || !options.sink)
          return send(reply, 503, 'webhook_unavailable', 'Webhook acceptance is not available');
        const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        const verified = verifyStripeSignature(
          keys,
          body,
          request.headers[STRIPE_SIGNATURE_HEADER],
          now(),
          options.toleranceSeconds,
        );
        if (!verified.ok) {
          request.log.warn({ reason: verified.reason }, 'stripe webhook rejected');
          return send(reply, 400, 'invalid_signature', 'Webhook signature is missing or invalid');
        }
        const event = projectStripeEvent(body);
        if (!event) {
          request.log.warn({ reason: 'invalid_event' }, 'stripe webhook rejected');
          return send(reply, 400, 'invalid_event', 'Webhook event is malformed');
        }
        let result: PaymentEventWriteResult;
        try {
          result = await options.sink.recordEvent(event);
        } catch (error) {
          // Only the store's fixed reason is logged; any other error stays opaque.
          const reason = error instanceof PaymentEventStoreError ? error.reason : 'unavailable';
          request.log.warn({ reason: `persistence_${reason}` }, 'stripe webhook not stored');
          return send(reply, 503, 'webhook_unavailable', 'Webhook acceptance is not available');
        }
        // A matching delivery key alone cannot establish successful processing.
        if (
          result.outcome !== 'recorded' &&
          !(
            result.outcome === 'duplicate' &&
            (result.status === 'processed' || result.status === 'ignored')
          )
        ) {
          request.log.warn({ reason: 'unconfirmed_replay' }, 'stripe webhook unavailable');
          return send(reply, 503, 'webhook_unavailable', 'Webhook acceptance is not available');
        }
        request.log.info(
          { outcome: result.outcome, keyGeneration: verified.keyGeneration },
          'stripe webhook accepted',
        );
        return reply
          .status(200)
          .send({ received: true, duplicate: result.outcome === 'duplicate' });
      },
    );
  });
}
