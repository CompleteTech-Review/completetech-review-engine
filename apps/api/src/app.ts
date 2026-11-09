import Fastify, { type FastifyInstance } from 'fastify';
import type { RuntimeConfig } from '@ctr/config';
import { registerWebhookIngress } from './webhook-ingress.js';

const SERVICE_NAME = 'completetech-review-api';
const SERVICE_VERSION = '0.0.0';

export interface BuildAppOptions {
  readonly config: RuntimeConfig;
}

/**
 * Build the HTTP application without binding a port.
 *
 * Keeping construction separate from `listen` makes the app testable with
 * `fastify.inject` and lets the process entry point own signals and shutdown.
 */
export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: {
      level: options.config.LOG_LEVEL,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-hub-signature-256"]',
          'req.headers["x-hub-signature"]',
        ],
        censor: '[redacted]',
      },
    },
    trustProxy: options.config.TRUST_PROXY,
  });

  app.get('/healthz', async () => ({
    status: 'ok',
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
  }));

  app.get('/readyz', async () => ({
    status: 'ready',
    checks: {
      database: options.config.DATABASE_URL === undefined ? 'not_configured' : 'configured',
    },
  }));

  app.get('/', async () => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    documentation: 'https://github.com/CompleteTech-Review/completetech-review',
  }));

  registerWebhookIngress(app);

  app.setNotFoundHandler(async (request, reply) => {
    await reply.status(404).send({
      error: 'not_found',
      message: `No route for ${request.method} ${request.url}`,
    });
  });

  app.setErrorHandler(async (error, request, reply) => {
    request.log.error({ err: error }, 'request failed');
    const statusCode =
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number'
        ? error.statusCode
        : 500;
    const message = error instanceof Error ? error.message : 'Internal server error';
    await reply.status(statusCode).send({
      error: statusCode >= 500 ? 'internal_error' : 'request_error',
      message: statusCode >= 500 ? 'Internal server error' : message,
    });
  });

  return app;
}
