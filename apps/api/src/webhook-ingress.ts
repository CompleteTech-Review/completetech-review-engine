import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { SIGNATURE_256_HEADER, verifyWebhookSignature } from './webhook-signature.js';

/**
 * Bounded raw transport and signature verification for GitHub App webhook deliveries.
 *
 * This module admits, bounds and verifies requests. It never persists, enqueues or
 * acknowledges a delivery. A valid signature still answers 503 until durable
 * acceptance (CTR-E04-F01-T03) is installed. Do not add a success response or any
 * side effect here; that task replaces the handler.
 */

/** Fixed app identifiers. Any other `:app` value is rejected with 404. */
export const WEBHOOK_APPS = ['review', 'planner'] as const;
export type WebhookApp = (typeof WEBHOOK_APPS)[number];

/**
 * Explicit engineering cap on the raw request body, in bytes. It is informed by
 * GitHub's documented 25 MB webhook payload cap; it is not a copy of that limit.
 */
export const MAX_WEBHOOK_PAYLOAD_BYTES = 25_000_000;

/** GitHub documents these two webhook content types. Bodies are never decoded. */
export const ACCEPTED_WEBHOOK_CONTENT_TYPES = [
  'application/json',
  'application/x-www-form-urlencoded',
] as const;

const WEBHOOK_PREFIX = '/github/webhooks/';
const WEBHOOK_URL = '/github/webhooks/:app';

interface WebhookParams {
  Params: { app: string };
}

/**
 * Webhook secrets for one app. Both values are used byte-for-byte. `previous` is honoured
 * only while `current` is set; with no `current`, the route stays unavailable.
 */
export interface WebhookAppSecrets {
  readonly current: string | undefined;
  readonly previous: string | undefined;
}

export interface WebhookIngressOptions {
  readonly secrets: Readonly<Record<WebhookApp, WebhookAppSecrets>>;
}

const NO_SECRETS: WebhookAppSecrets = { current: undefined, previous: undefined };

/** Default for callers that register the routes without configuration: every route is unavailable. */
const UNCONFIGURED: WebhookIngressOptions = {
  secrets: { review: NO_SECRETS, planner: NO_SECRETS },
};

const EMPTY_BODY = Buffer.alloc(0);

/**
 * Register the webhook ingress on the root instance.
 *
 * A root `onRequest` guard covers every method and every path under
 * `/github/webhooks/`, including methods Fastify has no route for (TRACE, SEARCH,
 * PROPFIND) and near-miss paths. It answers with fixed bodies and never reads the
 * request body. Content-type parsers are scoped to this plugin, so the default
 * JSON parser never reads these bodies. Each accepted body reaches the verifier and
 * the handler as the exact bytes received, in `request.body`, as a Buffer.
 *
 * Verification runs in `preHandler`, after the body is read. Without a configured
 * current secret, the route answers 503. With one, a missing, malformed or wrong
 * signature answers 401, and a valid signature reaches the 503 handler.
 */
export function registerWebhookIngress(
  app: FastifyInstance,
  options: WebhookIngressOptions = UNCONFIGURED,
): void {
  app.addHook('onRequest', guardWebhookPaths);

  const keysByApp: Readonly<Record<WebhookApp, readonly string[]>> = {
    review: signingKeys(options.secrets.review),
    planner: signingKeys(options.secrets.planner),
  };

  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    for (const contentType of ACCEPTED_WEBHOOK_CONTENT_TYPES) {
      scope.addContentTypeParser(
        contentType,
        { parseAs: 'buffer', bodyLimit: MAX_WEBHOOK_PAYLOAD_BYTES },
        rawWebhookBodyParser,
      );
    }

    scope.setErrorHandler(async (error, request, reply) => {
      return sendIngressError(error, request, reply);
    });

    scope.route<WebhookParams>({
      method: 'POST',
      url: WEBHOOK_URL,
      bodyLimit: MAX_WEBHOOK_PAYLOAD_BYTES,
      onRequest: [admitWebhookRequest],
      preHandler: [
        async (request: FastifyRequest<WebhookParams>, reply: FastifyReply) =>
          verifyWebhookRequest(request, reply, keysByApp),
      ],
      handler: async (_request, reply) => {
        return sendUnavailable(reply);
      },
    });
  });
}

function sendUnavailable(reply: FastifyReply): FastifyReply {
  return reply.code(503).send({
    error: 'webhook_unavailable',
    message: 'Webhook acceptance is not available yet',
  });
}

/** Current first, then previous, and only when the current secret exists. */
function signingKeys(secrets: WebhookAppSecrets): readonly string[] {
  if (secrets.current === undefined) {
    return [];
  }
  return secrets.previous === undefined ? [secrets.current] : [secrets.current, secrets.previous];
}

/**
 * Verify `X-Hub-Signature-256` over the exact body bytes with the app's own keys.
 *
 * An app without a current secret answers 503 without inspecting the signature, so no
 * other app's key and no default key can make it verifiable. A failed check answers a
 * fixed 401 that echoes neither the header nor the body, and is logged without either.
 */
async function verifyWebhookRequest(
  request: FastifyRequest<WebhookParams>,
  reply: FastifyReply,
  keysByApp: Readonly<Record<WebhookApp, readonly string[]>>,
): Promise<FastifyReply | undefined> {
  const app = request.params.app;
  const keys = isWebhookApp(app) ? keysByApp[app] : [];
  if (keys.length === 0) {
    return sendUnavailable(reply);
  }

  // Fastify leaves the body undefined when the request carries no body bytes; the
  // signature of an empty body is then the HMAC of zero bytes.
  const raw: unknown = request.body;
  const body: unknown = raw === undefined ? EMPTY_BODY : raw;
  const verified =
    Buffer.isBuffer(body) &&
    verifyWebhookSignature(keys, body, request.headers[SIGNATURE_256_HEADER]);
  if (!verified) {
    request.log.warn({ statusCode: 401 }, 'webhook signature rejected');
    return reply.code(401).send({
      error: 'invalid_signature',
      message: 'Webhook signature is missing or invalid',
    });
  }
  return undefined;
}

/**
 * Root guard for every request whose path starts with `/github/webhooks/`.
 *
 * The POST route for a known app is the only request that continues. Every other
 * request is answered here, before any body is read: a known app with another
 * method gets 405 with `Allow: POST`; anything else gets a fixed 404. The path is
 * matched without its query string, and no part of the URL is echoed back.
 */
async function guardWebhookPaths(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  // Extract absolute-form paths without resolving dot segments.
  const target = request.url;
  const origin = target.startsWith('/') ? target : target.replace(/^[^:]+:\/\/[^/]+/, '');
  const rawPath = origin.split(/[?#]/, 1)[0] ?? '';
  let path: string;
  try {
    path = decodeURI(rawPath.replace(/%25/gi, '%2525'));
  } catch {
    return reply.code(400).header('connection', 'close').send({
      error: 'bad_request',
      message: 'Malformed webhook request',
    });
  }
  if (!path.startsWith(WEBHOOK_PREFIX)) {
    return undefined;
  }

  const segment = path.slice(WEBHOOK_PREFIX.length);
  const rawSegment = rawPath.slice(rawPath.lastIndexOf('/') + 1);
  if (!isWebhookApp(segment) || rawSegment !== segment) {
    return reply.code(404).header('connection', 'close').send({
      error: 'not_found',
      message: 'Unknown webhook app',
    });
  }
  if (request.method === 'POST') {
    return undefined;
  }
  return reply.code(405).header('allow', 'POST').header('connection', 'close').send({
    error: 'method_not_allowed',
    message: 'Webhook routes accept POST only',
  });
}

/** Identity function: the body is already the exact bytes received. */
function rawWebhookBodyParser(
  _request: FastifyRequest,
  body: Buffer,
  done: (error: Error | null, body?: Buffer) => void,
): void {
  done(null, body);
}

function isWebhookApp(value: string): value is WebhookApp {
  return (WEBHOOK_APPS as readonly string[]).includes(value);
}

/**
 * Admission runs on the POST route before Fastify reads the body. It rejects any
 * content encoding (the signature covers the wire bytes, so a decoded body is
 * never verified) and any content type outside the allow list. Rejections close
 * the connection because the body is left unread.
 */
async function admitWebhookRequest(
  request: FastifyRequest<WebhookParams>,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  if (!isWebhookApp(request.params.app)) {
    return reply.code(404).header('connection', 'close').send({
      error: 'not_found',
      message: 'Unknown webhook app',
    });
  }
  const encoding = request.headers['content-encoding'];
  if (encoding !== undefined && encoding.trim().toLowerCase() !== 'identity') {
    return reply.code(415).header('connection', 'close').send({
      error: 'unsupported_content_encoding',
      message: 'Webhook requests must not use a content encoding',
    });
  }

  const contentType = request.headers['content-type'];
  const mediaType = contentType?.split(';')[0]?.trim().toLowerCase();
  if (
    mediaType === undefined ||
    !(ACCEPTED_WEBHOOK_CONTENT_TYPES as readonly string[]).includes(mediaType)
  ) {
    return reply.code(415).header('connection', 'close').send({
      error: 'unsupported_media_type',
      message: 'Webhook requests must use application/json or application/x-www-form-urlencoded',
    });
  }
  return undefined;
}

/**
 * Map body and transport errors to fixed messages. Responses never echo the
 * request body, a header value or the requested URL. After admission, the only
 * client-side error the parser can raise is the byte ceiling (413) or a malformed
 * body (400), so no other status is mapped.
 */
function sendIngressError(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  const details = (
    typeof error === 'object' && error !== null ? error : {}
  ) as Partial<FastifyError>;
  const statusCode = typeof details.statusCode === 'number' ? details.statusCode : 500;

  if (statusCode >= 500) {
    request.log.error({ err: error }, 'webhook ingress failed');
    return reply.code(500).send({
      error: 'internal_error',
      message: 'Internal server error',
    });
  }

  request.log.warn({ code: details.code, statusCode }, 'webhook request rejected');

  if (statusCode === 413) {
    return reply.code(413).send({
      error: 'payload_too_large',
      message: `Webhook payload exceeds ${MAX_WEBHOOK_PAYLOAD_BYTES} bytes`,
    });
  }
  return reply.code(400).send({
    error: 'bad_request',
    message: 'Malformed webhook request',
  });
}
