import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  parseObservabilityConfiguration,
  startRuntimeTelemetry,
  type RuntimeTelemetry,
} from '@ctr/observability';
import { loadEnvFile, parseConfig } from '@ctr/config';
import { openPaymentEventStore } from '@ctr/db';
import { buildApp } from './app.js';
import { buildSqliteDevelopmentApp } from './dev-sqlite.js';
import { createDurableIngress, durableIngressOptionsFromEnv } from './durable-ingress.js';
import { resolveWebhookSecretReferences } from './webhook-secret-references.js';

const sqliteDevelopment = process.env['CTR_API_SQLITE_DEVELOPMENT'] !== undefined;
if (!sqliteDevelopment) loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

let app: FastifyInstance | undefined;
let sqliteDirectory: string | undefined;
let telemetry: RuntimeTelemetry | undefined;
let shuttingDown: Promise<void> | undefined;
const shutdown = (signal: string): Promise<void> => {
  if (shuttingDown) return shuttingDown;
  shuttingDown = (async () => {
    app?.log.info({ signal }, 'shutting down');
    try {
      await app?.close();
    } finally {
      if (sqliteDirectory) await rm(sqliteDirectory, { recursive: true, force: true });
      const exported = await telemetry?.shutdown();
      if (exported === false)
        app?.log.warn(
          { classification: 'telemetry_export_failed' },
          'telemetry shutdown incomplete',
        );
    }
  })();
  return shuttingDown;
};
try {
  let listen: { host: string; port: number };
  if (sqliteDevelopment) {
    if (
      process.env['CTR_API_SQLITE_DEVELOPMENT'] !== '1' ||
      process.env.NODE_ENV !== 'development'
    ) {
      throw new Error('SQLite API mode requires explicit development configuration');
    }
    sqliteDirectory = await mkdtemp(join(tmpdir(), 'ctr-api-sqlite-'));
    app = buildSqliteDevelopmentApp(join(sqliteDirectory, 'development.sqlite'));
    listen = { host: '127.0.0.1', port: 0 };
  } else {
    const config = parseConfig(await resolveWebhookSecretReferences(process.env));
    listen = { host: config.HOST, port: config.PORT };
    telemetry = await startRuntimeTelemetry(parseObservabilityConfiguration('api'));
    const ingressOptions = durableIngressOptionsFromEnv(process.env);
    const durableIngress = ingressOptions ? createDurableIngress(ingressOptions) : undefined;
    const paymentEvents =
      config.BILLING_MODE === 'stripe' && config.PAYMENT_EVENTS_DATABASE_URL !== undefined
        ? openPaymentEventStore({
            connectionString: config.PAYMENT_EVENTS_DATABASE_URL,
            schema: config.AUTHORIZATION_DATABASE_SCHEMA,
          })
        : undefined;
    app = buildApp({
      config,
      ...(durableIngress ? { durableIngress } : {}),
      ...(paymentEvents ? { paymentEvents } : {}),
      ...(telemetry.enabled ? { telemetry: telemetry.measurements } : {}),
    });
    if (paymentEvents) app.addHook('onClose', () => paymentEvents.close());
  }
  process.once('SIGINT', () => {
    void shutdown('SIGINT').then(
      () => {
        process.exitCode = 0;
      },
      () => {
        process.exitCode = 1;
      },
    );
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM').then(
      () => {
        process.exitCode = 0;
      },
      () => {
        process.exitCode = 1;
      },
    );
  });
  const address = await app.listen(listen);
  if (sqliteDevelopment) process.stdout.write(`SQLite development API listening at ${address}\n`);
} catch {
  // Startup failures may contain an endpoint, credential or environment value.
  // Fixed diagnostics preserve the established privacy boundary.
  if (sqliteDevelopment)
    process.stderr.write('SQLite development API startup failed (requires NODE_ENV=development)\n');
  else if (app) app.log.error({ classification: 'startup_failed' }, 'failed to start');
  else process.stderr.write('API startup failed\n');
  await shutdown('startup_failure').catch(() => undefined);
  process.exitCode = 1;
}
