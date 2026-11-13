import Fastify from 'fastify';
import { createWebhookInbox, openIngressMetadata, openTenantDatabase } from '@ctr/db';
import { createDurableIngress, durableIngressOptionsFromEnv } from '../../src/durable-ingress.js';
import { createWebhookAcceptance } from '../../src/webhook-acceptance.js';
import { registerWebhookIngress } from '../../src/webhook-ingress.js';

const options = durableIngressOptionsFromEnv(process.env);
if (!options) throw new Error('Missing synthetic ingress configuration');

function checkpointRuntime() {
  if (!options) throw new Error('Missing synthetic ingress configuration');
  const tenant = openTenantDatabase({
    connectionString: options.tenantDatabaseUrl,
    ...(options.schema ? { schema: options.schema } : {}),
    maxConnections: 2,
    transactionTimeoutMs: 2000,
  });
  const metadata = openIngressMetadata({
    connectionString: options.metadataDatabaseUrl,
    ...(options.schema ? { schema: options.schema } : {}),
  });
  const store = createWebhookInbox(tenant, metadata);
  return {
    acceptance: createWebhookAcceptance({
      appIds: options.appIds,
      store: {
        async accept(record, signal) {
          const committed = await store.accept(record, signal);
          if (committed.kind === 'ready') {
            process.send?.({
              committedReference: committed.referenceId,
              deliveryId: record.deliveryId,
            });
            // Test-only crash checkpoint: store.accept has COMMITted; dispatch has
            // never been invoked. SIGKILL deliberately prevents this from returning.
            await new Promise<never>(() => {});
          }
          return committed;
        },
      },
      dispatch: async () => {
        throw new Error('Crash checkpoint must never dispatch');
      },
    }),
    async close() {
      await Promise.all([tenant.close(), metadata.close()]);
    },
  };
}
const runtime =
  process.env.TEST_PAUSE_AFTER_COMMIT === '1' ? checkpointRuntime() : createDurableIngress(options);
const server = Fastify({ logger: false });
registerWebhookIngress(server, {
  secrets: {
    review: { current: process.env.TEST_REVIEW_SECRET, previous: undefined },
    planner: { current: process.env.TEST_PLANNER_SECRET, previous: undefined },
  },
  acceptance: runtime.acceptance,
});
await server.listen({ host: '127.0.0.1', port: 0 });
const address = server.server.address();
if (!address || typeof address === 'string') throw new Error('Missing synthetic address');
process.send?.({ port: address.port });
const shutdown = async () => {
  await server.close();
  await runtime.close();
};
process.once('SIGTERM', () => {
  void shutdown();
});
process.once('SIGINT', () => {
  void shutdown();
});
