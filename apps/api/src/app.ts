import Fastify, { type FastifyInstance } from 'fastify';
import type { RuntimeMeasurements } from '@ctr/observability';
import {
  registerProviderConnectionTest,
  type ProviderConnectionTestPorts,
} from './provider-connection-test.js';
import { registerReviewQuote, type ReviewQuotePorts } from './review-quote-route.js';
import { registerApiTelemetry } from './telemetry.js';
import type { RuntimeConfig } from '@ctr/config';
import { registerWebhookIngress } from './webhook-ingress.js';
import { openAuthorizationAuditStore } from '@ctr/db';
import { registerAuthorization, type AuthorizationOptions } from './authorization.js';
import { registerStripeWebhook, type StripeEventSink } from './stripe-webhook.js';
import { registerEvidenceUploads, type EvidenceUploadOptions } from './evidence-upload.js';
import { registerSqliteDevelopment } from './sqlite-drafts.js';
import { registerWorkflowValidation, type WorkflowPolicyReader } from './workflow-validation.js';
import { LOCAL_REFERENCE_INGRESS_LIMITS, type DurableIngressRuntime } from './durable-ingress.js';

const SERVICE_NAME = 'completetech-review-api';
const SERVICE_VERSION = '0.0.0';

function requestPath(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}

/** A log sink that receives serialized JSON lines. Used by tests to capture output. */
export interface LogSink {
  write(chunk: string): void;
}

export interface BuildAppOptions {
  readonly config: RuntimeConfig;
  /** Isolated single-user development composition; never combines with production services. */
  readonly sqliteDevelopment?: { readonly databasePath: string };
  readonly telemetry?: RuntimeMeasurements;
  readonly authorization?: AuthorizationOptions;
  readonly providerConnectionTest?: ProviderConnectionTestPorts;
  readonly reviewQuote?: ReviewQuotePorts;
  /** Server-constructed durable runtime; absent means webhook acceptance stays unavailable. */
  readonly durableIngress?: Pick<DurableIngressRuntime, 'acceptance' | 'close'>;
  /**
   * Payment event persistence for the Stripe route. The route exists only when
   * `BILLING_MODE=stripe`; without a sink or secret it answers 503 so Stripe retries.
   */
  readonly paymentEvents?: StripeEventSink;
  /** Trusted server composition. No upload route exists without verification and storage. */
  readonly evidenceUploads?: EvidenceUploadOptions;
  /** Trusted tenant policy source used only for workflow diagnostics. */
  readonly workflowPolicyReader?: WorkflowPolicyReader;
  /**
   * Optional log destination. When omitted, Fastify writes to its default
   * destination. The sink receives log output only and cannot change request
   * handling.
   */
  readonly logStream?: LogSink;
}

/**
 * Build the HTTP application without binding a port.
 *
 * Keeping construction separate from `listen` makes the app testable with
 * `fastify.inject` and lets the process entry point own signals and shutdown.
 */
export function buildApp(options: BuildAppOptions): FastifyInstance {
  if (
    options.sqliteDevelopment &&
    (options.config.NODE_ENV !== 'development' ||
      options.config.HOST !== '127.0.0.1' ||
      options.config.BILLING_MODE !== 'disabled' ||
      options.config.DATABASE_URL !== undefined ||
      options.telemetry ||
      options.authorization ||
      options.providerConnectionTest ||
      options.reviewQuote ||
      options.durableIngress ||
      options.paymentEvents ||
      options.evidenceUploads ||
      options.workflowPolicyReader)
  )
    throw new Error('SQLite API mode requires isolated development configuration');
  const app = Fastify({
    ...(options.sqliteDevelopment ? { bodyLimit: 16 * 1024 } : {}),
    // Defense in depth. The request serializer omits the headers object but logs
    // host and accept-version as request fields. This list still censors
    // these fields in any log call, or any serializer, that carries them.
    // Tests exercise it through a header-preserving child logger.
    logger: {
      level: options.config.LOG_LEVEL,
      ...(options.logStream === undefined ? {} : { stream: options.logStream }),
      serializers: {
        // Preserve Fastify's standard request fields while withholding queries on
        // every route, including unmatched callbacks and wrong-method requests.
        req: (request) => {
          const version = request.headers['accept-version'];
          const remotePort = request.socket?.remotePort;
          return {
            method: request.method,
            url: requestPath(request.url),
            ...(typeof version === 'string' ? { version } : {}),
            host: request.host,
            remoteAddress: request.ip,
            ...(remotePort !== undefined ? { remotePort } : {}),
          };
        },
      },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-hub-signature-256"]',
          'req.headers["x-hub-signature"]',
          'req.headers["stripe-signature"]',
        ],
        censor: '[redacted]',
      },
    },
    clientErrorHandler(error, socket) {
      if (error.code === 'ECONNRESET' || socket.destroyed) return;
      const classification =
        error.code === 'ERR_HTTP_REQUEST_TIMEOUT'
          ? 'timeout'
          : error.code === 'HPE_HEADER_OVERFLOW'
            ? 'header_overflow'
            : 'bad_request';
      const [status, reason, message] =
        classification === 'timeout'
          ? [408, 'Request Timeout', 'Client Timeout']
          : classification === 'header_overflow'
            ? [431, 'Request Header Fields Too Large', 'Exceeded maximum allowed HTTP header size']
            : [400, 'Bad Request', 'Client Error'];
      // Node parser errors may contain the entire wire packet. Log only a fixed category.
      app.log.trace({ classification }, 'client transport error');
      const body = JSON.stringify({ error: reason, message, statusCode: status });
      if (socket.writable) {
        socket.write(
          `HTTP/1.1 ${status} ${reason}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nContent-Type: application/json\r\n\r\n${body}`,
        );
      }
      socket.destroy(error);
    },
    routerOptions: {
      // Router decoding can fail before onRequest runs; never reflect the target.
      onBadUrl: (_path, _request, response) => {
        const body = JSON.stringify({ error: 'bad_request', message: 'Malformed request target' });
        response.writeHead(400, { 'content-type': 'application/json', connection: 'close' });
        response.end(body);
      },
    },
    trustProxy: options.sqliteDevelopment ? false : options.config.TRUST_PROXY,
  });

  const sqliteReady = options.sqliteDevelopment
    ? registerSqliteDevelopment(app, options.sqliteDevelopment.databasePath)
    : undefined;

  if (!options.sqliteDevelopment) {
    if (options.telemetry) registerApiTelemetry(app, options.telemetry);

    const audit =
      options.authorization === undefined &&
      options.config.AUTHORIZATION_TENANT_DATABASE_URL !== undefined &&
      options.config.AUTHORIZATION_SECURITY_DATABASE_URL !== undefined
        ? openAuthorizationAuditStore({
            tenantConnectionString: options.config.AUTHORIZATION_TENANT_DATABASE_URL,
            securityConnectionString: options.config.AUTHORIZATION_SECURITY_DATABASE_URL,
            schema: options.config.AUTHORIZATION_DATABASE_SCHEMA,
          })
        : undefined;
    const authorization = options.authorization ?? (audit ? { audit } : undefined);
    registerAuthorization(app, authorization);
    if (audit) app.addHook('onClose', () => audit.close());
    if (options.evidenceUploads) registerEvidenceUploads(app, options.evidenceUploads);
    registerWorkflowValidation(app, options.workflowPolicyReader);
    if (options.reviewQuote) registerReviewQuote(app, options.reviewQuote);
    if (options.providerConnectionTest)
      registerProviderConnectionTest(app, options.providerConnectionTest, authorization?.audit);
  }

  const publicRoute = { config: { authorization: { kind: 'public' as const } } };
  app.get('/healthz', publicRoute, async () => ({
    status: 'ok',
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
  }));

  app.get('/readyz', publicRoute, async () => {
    sqliteReady?.();
    return {
      status: 'ready',
      checks: {
        database: sqliteReady
          ? 'sqlite'
          : options.config.DATABASE_URL === undefined
            ? 'not_configured'
            : 'configured',
      },
    };
  });

  if (options.sqliteDevelopment) return app;

  app.get('/', publicRoute, async () => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    documentation: 'https://github.com/CompleteTech-Review/completetech-review',
  }));

  registerWebhookIngress(app, {
    ...(options.durableIngress
      ? {
          ...LOCAL_REFERENCE_INGRESS_LIMITS,
          acceptance: options.durableIngress.acceptance,
        }
      : {}),
    secrets: {
      review: {
        current: options.config.GITHUB_WEBHOOK_SECRET,
        previous: options.config.GITHUB_WEBHOOK_SECRET_PREVIOUS,
      },
      planner: {
        current: options.config.GITHUB_PLANNER_WEBHOOK_SECRET,
        previous: options.config.GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS,
      },
    },
  });

  if (options.config.BILLING_MODE === 'stripe') {
    registerStripeWebhook(app, {
      secrets: {
        current: options.config.STRIPE_WEBHOOK_SECRET,
        previous: options.config.STRIPE_WEBHOOK_SECRET_PREVIOUS,
      },
      ...(options.paymentEvents ? { sink: options.paymentEvents } : {}),
    });
  }

  if (options.durableIngress) {
    const ingress = options.durableIngress;
    app.addHook('onClose', () => ingress.close());
  }

  app.setNotFoundHandler(async (request, reply) => {
    await reply.status(404).send({
      error: 'not_found',
      message: `No route for ${request.method} ${requestPath(request.url)}`,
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
