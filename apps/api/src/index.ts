import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  parseObservabilityConfiguration,
  startRuntimeTelemetry,
  type RuntimeTelemetry,
} from '@ctr/observability';
import { loadEnvFile, parseConfig } from '@ctr/config';
import { buildApp } from './app.js';
import { createDurableIngress, durableIngressOptionsFromEnv } from './durable-ingress.js';

loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

let app: FastifyInstance | undefined;
let telemetry: RuntimeTelemetry | undefined;
let shuttingDown: Promise<void> | undefined;
const shutdown = (signal: string): Promise<void> => {
  if (shuttingDown) return shuttingDown;
  shuttingDown = (async () => {
    app?.log.info({ signal }, 'shutting down');
    try {
      await app?.close();
    } finally {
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
  const config = parseConfig();
  telemetry = await startRuntimeTelemetry(parseObservabilityConfiguration('api'));
  const ingressOptions = durableIngressOptionsFromEnv(process.env);
  const durableIngress = ingressOptions ? createDurableIngress(ingressOptions) : undefined;
  app = buildApp({
    config,
    ...(durableIngress ? { durableIngress } : {}),
    ...(telemetry.enabled ? { telemetry: telemetry.measurements } : {}),
  });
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
  await app.listen({ host: config.HOST, port: config.PORT });
} catch {
  // Startup failures may contain an endpoint, credential or environment value.
  // Fixed diagnostics preserve the established privacy boundary.
  if (app) app.log.error({ classification: 'startup_failed' }, 'failed to start');
  else process.stderr.write('API startup failed\n');
  await shutdown('startup_failure').catch(() => undefined);
  process.exitCode = 1;
}
