import { fileURLToPath } from 'node:url';
import { loadEnvFile } from '@ctr/config';
import { createDurableIngress, durableIngressOptionsFromEnv } from './durable-ingress.js';

loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
const shutdown = new AbortController();
const stop = () => shutdown.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  const options = durableIngressOptionsFromEnv(process.env);
  if (!options) throw new Error('Ingress dispatcher is not configured');
  const runtime = createDurableIngress({
    ...options,
    onDispatchEvent: (event) => {
      if (event.outcome !== 'ok')
        console.warn(JSON.stringify({ component: 'ingress_dispatch', ...event }));
    },
  });
  try {
    await runtime.dispatcher.run(shutdown.signal);
  } finally {
    await runtime.close();
  }
} catch {
  // Configuration, database and queue errors must not expose URLs, credentials or payloads.
  console.error('Ingress dispatcher unavailable');
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
