import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Bounded raw transport for GitHub App webhook deliveries.
 *
 * This module only admits and bounds requests. It never verifies signatures,
 * persists, enqueues or acknowledges a delivery. Known app routes therefore
 * answer 503 until signature verification (CTR-E04-F01-T02) and durable
 * acceptance (CTR-E04-F01-T03) are installed. Do not add a success response or
 * any side effect here; the next tasks replace the handler.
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

const NON_POST_METHODS = ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
const WEBHOOK_URL = '/github/webhooks/:app';

interface WebhookParams {
  Params: { app: string };
}

/**
 * Register `POST /github/webhooks/:app` and the webhook route method guard.
 *
 * Content-type parsers are scoped to this plugin, so the default JSON parser
 * never reads these bodies. Each accepted body reaches the handler as the exact
 * bytes received, in `request.body`, as a Buffer.
 */
export function registerWebhookIngress(app: FastifyInstance): void {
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
      handler: async (_request, reply) => {
        return reply.code(503).send({
          error: 'webhook_unavailable',
          message: 'Webhook acceptance is not available yet',
        });
      },
    });

    // Rejected in onRequest so that a body sent with the wrong method is never read.
    scope.route<WebhookParams>({
      method: [...NON_POST_METHODS],
      url: WEBHOOK_URL,
      onRequest: [rejectNonPostMethod],
      handler: async (_request, reply) => {
        return reply.code(405).header('allow', 'POST').send({
          error: 'method_not_allowed',
          message: 'Webhook routes accept POST only',
        });
      },
    });
  });
}

async function rejectNonPostMethod(
  request: FastifyRequest<WebhookParams>,
  reply: FastifyReply,
): Promise<FastifyReply> {
  if (!isWebhookApp(request.params.app)) {
    return sendUnknownApp(reply);
  }
  return reply.code(405).header('allow', 'POST').send({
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
 * Admission runs before Fastify reads the body. It rejects unknown apps, any
 * content encoding (the signature covers the wire bytes, so a decoded body is
 * never verified), and any content type outside the allow list.
 */
async function admitWebhookRequest(
  request: FastifyRequest<WebhookParams>,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  if (!isWebhookApp(request.params.app)) {
    return sendUnknownApp(reply);
  }

  const encoding = request.headers['content-encoding'];
  if (encoding !== undefined && encoding.trim().toLowerCase() !== 'identity') {
    return reply.code(415).send({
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
    return reply.code(415).send({
      error: 'unsupported_media_type',
      message: 'Webhook requests must use application/json or application/x-www-form-urlencoded',
    });
  }
  return undefined;
}

function sendUnknownApp(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({
    error: 'not_found',
    message: 'Unknown webhook app',
  });
}

/**
 * Map body and transport errors to fixed messages. Responses never echo the
 * request body, a header value or the requested URL.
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
  if (statusCode === 415) {
    return reply.code(415).send({
      error: 'unsupported_media_type',
      message: 'Webhook requests must use application/json or application/x-www-form-urlencoded',
    });
  }
  return reply.code(statusCode).send({
    error: 'bad_request',
    message: 'Malformed webhook request',
  });
}
