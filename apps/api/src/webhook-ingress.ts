import { performance } from 'node:perf_hooks';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { VerifiedWebhookRequest, WebhookAcceptanceOutcome } from './webhook-acceptance.js';
import { WEBHOOK_APPS, type WebhookApp } from './webhook-protocol.js';
export { WEBHOOK_APPS } from './webhook-protocol.js';
export type { WebhookApp } from './webhook-protocol.js';
import rateLimit, { normalizeIP } from '@fastify/rate-limit';
import { SIGNATURE_256_HEADER, verifyWebhookSignatureKey } from './webhook-signature.js';

/**
 * Bounded raw transport, admission rate limiting and signature verification for GitHub App
 * webhook deliveries.
 *
 * This module admits, rate-limits, bounds and verifies requests before invoking an
 * explicitly configured durable acceptance adapter. Without that adapter, a valid
 * signature still answers 503. Only a committed queued result may answer 202.
 */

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

/**
 * Admission rate limit for the POST route, applied before the body is read or hashed.
 *
 * Counted per app and per client. The client is the request IP as Fastify derives it
 * (honouring `TRUST_PROXY`), normalized for IPv6 with a /64 mask and IPv4-mapped
 * addresses folded to IPv4. The state is in process memory, bounded by `cacheEntries`
 * least-recently-used clients. It is a per-process limit, not a distributed one.
 */
export interface WebhookRateLimit {
  readonly max: number;
  readonly timeWindowMs: number;
  readonly cacheEntries: number;
}

/**
 * Conservative defaults. Per app and client: at most 60 POSTs a minute. Each admitted
 * body with two configured keys costs roughly 50 ms of synchronous HMAC at the 25 MB
 * ceiling, so this bounds that work per client. Tune these values here, with the evidence
 * from `docs/architecture/webhook-signatures.md`.
 */
export const WEBHOOK_RATE_LIMIT: WebhookRateLimit = {
  max: 60,
  timeWindowMs: 60_000,
  cacheEntries: 10_000,
};

/** Per-process engineering bounds, not a measured production capacity. */
export const WEBHOOK_REQUEST_BOUNDS = { deadlineMs: 30_000, capacity: 8, perPeer: 4 } as const;

export interface WebhookRequestBounds {
  readonly deadlineMs: number;
  readonly capacity: number;
  readonly perPeer: number;
}

export interface WebhookAdmissionQueue {
  readonly capacity: number;
  readonly perPeer: number;
  readonly timeoutMs: number;
}

export interface WebhookIngressOptions {
  readonly secrets: Readonly<Record<WebhookApp, WebhookAppSecrets>>;
  /** Defaults to `WEBHOOK_RATE_LIMIT`. Tests pass a small window to exercise resets. */
  readonly rateLimit?: WebhookRateLimit;
  readonly requestBounds?: WebhookRequestBounds;
  /** Disabled by default. Waiters remain before the body parser and use fixed peer budgets. */
  readonly admissionQueue?: WebhookAdmissionQueue;
  /** Called only after bounded-body HMAC verification. Unconfigured stays unavailable. */
  readonly acceptance?: (request: VerifiedWebhookRequest) => Promise<WebhookAcceptanceOutcome>;
}

const NO_SECRETS: WebhookAppSecrets = { current: undefined, previous: undefined };

/** Default for callers that register the routes without configuration: every route is unavailable. */
const UNCONFIGURED: WebhookIngressOptions = {
  secrets: { review: NO_SECRETS, planner: NO_SECRETS },
};

/** Fixed 429 body. It names no client, key, header or limit value. */
const RATE_LIMITED_STATUS = 429;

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
 * signature answers 401, and a valid signature reaches durable acceptance when configured.
 */
export function registerWebhookIngress(
  app: FastifyInstance,
  options: WebhookIngressOptions = UNCONFIGURED,
): void {
  const arrivals = new WeakMap<FastifyRequest, number>();
  app.addHook('onRequest', async (request, reply) => {
    arrivals.set(request, performance.now());
    return guardWebhookPaths(request, reply);
  });

  const keysByApp: Readonly<Record<WebhookApp, readonly string[]>> = {
    review: signingKeys(options.secrets.review),
    planner: signingKeys(options.secrets.planner),
  };

  const limits = options.rateLimit ?? WEBHOOK_RATE_LIMIT;
  const bounds = options.requestBounds ?? WEBHOOK_REQUEST_BOUNDS;
  for (const value of [bounds.deadlineMs, bounds.capacity, bounds.perPeer]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
      throw new Error('Invalid webhook request bounds');
    }
  }
  const queue = options.admissionQueue;
  if (
    queue &&
    (!Number.isSafeInteger(queue.capacity) ||
      queue.capacity < 1 ||
      queue.capacity > 64 ||
      !Number.isSafeInteger(queue.perPeer) ||
      queue.perPeer < 1 ||
      queue.perPeer > queue.capacity ||
      !Number.isSafeInteger(queue.timeoutMs) ||
      queue.timeoutMs < 1 ||
      queue.timeoutMs > 5000)
  )
    throw new Error('Invalid webhook admission queue');

  interface Entry {
    request: FastifyRequest;
    reply: FastifyReply;
    peer: string;
    controller: AbortController;
    generation?: 'current' | 'previous';
    deadline: number;
    waitDeadline: number;
    status: 'new' | 'waiting' | 'active' | 'released';
    handlerPending: boolean;
    transportDone: boolean;
    cancel(reason: 'deadline' | 'shutdown'): void;
    resolve?: (value?: FastifyReply) => void;
    timer?: ReturnType<typeof setTimeout>;
    waitTimer?: ReturnType<typeof setTimeout>;
    onClose(): void;
    onFinish(): void;
  }
  const requestStates = new WeakMap<FastifyRequest, Entry>();
  const peers = new Map<string, number>();
  const waitingPeers = new Map<string, number>();
  const active = new Set<Entry>();
  const waiting: Entry[] = [];
  let shuttingDown = false;

  function count(map: Map<string, number>, peer: string, change: number): void {
    const value = (map.get(peer) ?? 0) + change;
    if (value === 0) map.delete(peer);
    else map.set(peer, value);
  }
  function settle(entry: Entry, value?: FastifyReply): void {
    const resolve = entry.resolve;
    delete entry.resolve;
    resolve?.(value);
  }
  function removeWaiter(entry: Entry): void {
    waiting.splice(waiting.indexOf(entry), 1);
    count(waitingPeers, entry.peer, -1);
    clearTimeout(entry.waitTimer);
    delete entry.waitTimer;
  }
  function release(entry: Entry): void {
    if (entry.status === 'released') return;
    entry.transportDone = true;
    clearTimeout(entry.timer);
    clearTimeout(entry.waitTimer);
    entry.request.raw.off('aborted', entry.onClose);
    entry.reply.raw.off('finish', entry.onFinish);
    entry.reply.raw.off('close', entry.onClose);
    // A trusted adapter may ignore cancellation. Its raw body and promise are
    // still retained, so keep its active allowance until that promise settles.
    // Closed sockets must never manufacture capacity for more unresolved work.
    if (entry.handlerPending) return;
    if (entry.status === 'waiting') removeWaiter(entry);
    if (entry.status === 'active') {
      active.delete(entry);
      count(peers, entry.peer, -1);
    }
    entry.status = 'released';
    settle(entry);
    promote();
  }
  function overloaded(request: FastifyRequest, reply: FastifyReply, reason: string): FastifyReply {
    request.log.warn({ reason }, 'webhook request bounded');
    return reply.code(503).header('connection', 'close').send({
      error: 'webhook_overloaded',
      message: 'Webhook capacity unavailable',
    });
  }
  function expireWaiter(entry: Entry): void {
    if (entry.status !== 'waiting') return;
    if (performance.now() >= entry.deadline) {
      entry.cancel('deadline');
      return;
    }
    entry.controller.abort();
    // Keep unread bodies out of the parser, including when a sender transmitted
    // bytes before its admission decision. The response itself stays fixed.
    entry.reply.raw.once('finish', () => {
      if (!entry.request.raw.complete) entry.request.raw.destroy();
    });
    const response = overloaded(entry.request, entry.reply, 'queue_timeout');
    settle(entry, response);
    release(entry);
  }
  function activate(entry: Entry): void {
    if (entry.status === 'waiting') removeWaiter(entry);
    entry.status = 'active';
    active.add(entry);
    count(peers, entry.peer, 1);
    settle(entry);
  }
  function promote(): void {
    if (shuttingDown) return;
    while (active.size < bounds.capacity) {
      const now = performance.now();
      const expired = waiting.find((entry) => now >= Math.min(entry.deadline, entry.waitDeadline));
      if (expired) {
        expireWaiter(expired);
        continue;
      }
      const entry = waiting.find((candidate) => (peers.get(candidate.peer) ?? 0) < bounds.perPeer);
      if (!entry) return;
      activate(entry);
    }
  }

  app.addHook('preClose', async () => {
    shuttingDown = true;
    for (const entry of [...active, ...waiting]) entry.cancel('shutdown');
  });

  async function boundRequest(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | undefined> {
    // Only the connection peer is trustworthy; forwarded claims never enlarge budgets.
    const peer = normalizeIP(request.raw.socket.remoteAddress ?? 'unknown', 64);
    promote();
    const immediate = active.size < bounds.capacity && (peers.get(peer) ?? 0) < bounds.perPeer;
    if (
      shuttingDown ||
      (!immediate &&
        (!queue ||
          waiting.length >= queue.capacity ||
          (waitingPeers.get(peer) ?? 0) >= queue.perPeer))
    ) {
      return overloaded(
        request,
        reply,
        shuttingDown
          ? 'shutdown'
          : !queue
            ? active.size >= bounds.capacity
              ? 'capacity'
              : 'peer'
            : waiting.length >= queue.capacity
              ? 'queue_capacity'
              : 'queue_peer',
      );
    }
    const started = arrivals.get(request) ?? performance.now();
    const entry: Entry = {
      request,
      reply,
      peer,
      controller: new AbortController(),
      deadline: started + bounds.deadlineMs,
      waitDeadline: performance.now() + (queue?.timeoutMs ?? 0),
      status: 'new',
      handlerPending: false,
      transportDone: false,
      cancel(reason) {
        if (entry.status === 'released') return;
        request.log.warn({ reason }, 'webhook request bounded');
        entry.controller.abort();
        if (entry.status === 'waiting') reply.hijack();
        request.raw.destroy();
        request.raw.socket.destroy?.();
        release(entry);
      },
      onClose() {
        entry.controller.abort();
        if (entry.status === 'waiting') reply.hijack();
        release(entry);
      },
      onFinish() {
        if (!request.raw.complete) request.raw.destroy();
        release(entry);
      },
    };
    requestStates.set(request, entry);
    request.raw.once('aborted', entry.onClose);
    reply.raw.once('finish', entry.onFinish);
    reply.raw.once('close', entry.onClose);
    const remaining = entry.deadline - performance.now();
    if (remaining <= 0) {
      entry.cancel('deadline');
      return reply;
    }
    entry.timer = setTimeout(() => entry.cancel('deadline'), remaining);
    entry.timer.unref();
    if (immediate) {
      activate(entry);
      return undefined;
    }
    // No body reader is installed until this onRequest promise resolves. These
    // bounded records retain headers/lifecycle only, not application body Buffers.
    entry.status = 'waiting';
    waiting.push(entry);
    count(waitingPeers, peer, 1);
    entry.waitTimer = setTimeout(() => expireWaiter(entry), Math.min(queue!.timeoutMs, remaining));
    entry.waitTimer.unref();
    return new Promise<FastifyReply | undefined>((resolve) => {
      entry.resolve = resolve;
    });
  }

  void app.register(async (scope) => {
    // `global: false` attaches no limiter to any route. Only the POST route below uses it.
    await scope.register(rateLimit, { global: false });
    const admissionLimit = scope.rateLimit({
      max: limits.max,
      timeWindow: limits.timeWindowMs,
      cache: limits.cacheEntries,
      keyGenerator: webhookClientKey,
      errorResponseBuilder: rateLimitedError,
    });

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
      config: { authorization: { kind: 'webhook' } },
      bodyLimit: MAX_WEBHOOK_PAYLOAD_BYTES,
      // Count attempts with the existing limiter before reserving a buffering slot.
      onRequest: [admissionLimit, boundRequest, admitWebhookRequest],
      preHandler: [
        async (request: FastifyRequest<WebhookParams>, reply: FastifyReply) =>
          verifyWebhookRequest(request, reply, keysByApp, requestStates.get(request)),
      ],
      handler: async (request, reply) => {
        const state = requestStates.get(request);
        if (!options.acceptance || !state?.generation || !isWebhookApp(request.params.app))
          return sendUnavailable(reply);
        if (performance.now() >= state.deadline) {
          state.cancel('deadline');
          return reply;
        }
        let outcome: WebhookAcceptanceOutcome;
        state.handlerPending = true;
        try {
          outcome = await options.acceptance({
            app: request.params.app,
            rawBody: request.body as Buffer,
            headers: request.headers,
            keyGeneration: state.generation,
            signal: state.controller.signal,
          });
        } catch {
          // Adapter/provider exceptions may contain raw bodies or credentials.
          // Keep the boundary fixed even if an implementation violates its contract.
          if (state.controller.signal.aborted) return reply;
          request.log.warn({ reason: 'acceptance_unavailable' }, 'webhook acceptance unavailable');
          return sendUnavailable(reply);
        } finally {
          state.handlerPending = false;
          if (state.transportDone) release(state);
        }
        if (performance.now() >= state.deadline) {
          state.cancel('deadline');
          return reply;
        }
        if (state.controller.signal.aborted) return reply;
        switch (outcome.outcome) {
          case 'queued':
            return reply.code(202).send({ status: 'queued' });
          case 'invalid':
            return reply
              .code(400)
              .send({ error: 'invalid_delivery', message: 'Webhook delivery is invalid' });
          case 'conflict':
            return reply.code(409).send({
              error: 'delivery_conflict',
              message: 'Webhook delivery conflicts with persisted data',
            });
          case 'unavailable':
            return sendUnavailable(reply);
        }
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

/**
 * The limiter key: app name and the normalized client address. The app is part of the key so
 * a flood against one app does not spend the other app's budget. An unknown app name shares
 * one bucket. The key lives only in process memory and is never returned.
 */
function webhookClientKey(request: FastifyRequest): string {
  const app = (request.params as { app?: unknown }).app;
  const label = typeof app === 'string' && isWebhookApp(app) ? app : 'unknown-app';
  return `${label}|${normalizeIP(request.ip, 64)}`;
}

/** The error the limiter throws. The status is mapped to a fixed body by `sendIngressError`. */
function rateLimitedError(): Error {
  return Object.assign(new Error('Webhook rate limit exceeded'), {
    statusCode: RATE_LIMITED_STATUS,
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
  state: { controller: AbortController; generation?: 'current' | 'previous' } | undefined,
): Promise<FastifyReply | undefined> {
  const app = request.params.app;
  const keys = isWebhookApp(app) ? keysByApp[app] : [];
  if (keys.length === 0) {
    return sendUnavailable(reply);
  }

  // Admission guarantees a Content-Type, so the buffer parser always runs and leaves a Buffer,
  // even for an empty body. Anything else fails closed rather than being hashed as bytes.
  const body: unknown = request.body;
  const matched = Buffer.isBuffer(body)
    ? verifyWebhookSignatureKey(keys, body, request.headers[SIGNATURE_256_HEADER])
    : undefined;
  if (matched === undefined) {
    request.log.warn({ statusCode: 401 }, 'webhook signature rejected');
    return reply.code(401).send({
      error: 'invalid_signature',
      message: 'Webhook signature is missing or invalid',
    });
  }
  if (state) state.generation = matched === 0 ? 'current' : 'previous';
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
    request.log.error({ statusCode: 500 }, 'webhook ingress failed');
    return reply.code(500).send({
      error: 'internal_error',
      message: 'Internal server error',
    });
  }

  request.log.warn({ code: details.code, statusCode }, 'webhook request rejected');

  if (statusCode === RATE_LIMITED_STATUS) {
    // Refused before the body was read, so the unread body makes this a closing response.
    return reply.code(429).header('connection', 'close').send({
      error: 'rate_limited',
      message: 'Too many webhook requests',
    });
  }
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
