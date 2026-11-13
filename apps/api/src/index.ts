import { fileURLToPath } from 'node:url';
import { loadEnvFile, parseConfig } from '@ctr/config';
import { buildApp } from './app.js';
import { createDurableIngress, durableIngressOptionsFromEnv } from './durable-ingress.js';

loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

const config = parseConfig();
const ingressOptions = durableIngressOptionsFromEnv(process.env);
const durableIngress = ingressOptions ? createDurableIngress(ingressOptions) : undefined;
const app = buildApp({ config, ...(durableIngress ? { durableIngress } : {}) });

const shutdown = async (signal: string): Promise<void> => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ host: config.HOST, port: config.PORT });
} catch (error) {
  app.log.error({ err: error }, 'failed to start');
  process.exit(1);
}
