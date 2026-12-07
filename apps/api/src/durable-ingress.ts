import {
  createWebhookInbox,
  openIngressMetadata,
  openTenantDatabase,
  type IngressDatabaseObserver,
} from '@ctr/db';
import { createLocalQueue, OutboxDispatcher, type OutboxDispatchEvent } from '@ctr/queue';
import { createWebhookAcceptance, validateWebhookAppIds } from './webhook-acceptance.js';
import { WEBHOOK_REQUEST_BOUNDS } from './webhook-ingress.js';
import type { WebhookApp } from './webhook-protocol.js';

/** Engineering reference limits, not observed production demand or a qualification result. */
export const LOCAL_REFERENCE_INGRESS_LIMITS = {
  rateLimit: { max: 1200, timeWindowMs: 60_000, cacheEntries: 10_000 },
  // Shared GitHub sender peers may use all eight global slots. This changes
  // fairness for this reference profile without increasing its raw-body bound.
  requestBounds: {
    ...WEBHOOK_REQUEST_BOUNDS,
    deadlineMs: 9500,
    perPeer: WEBHOOK_REQUEST_BOUNDS.capacity,
  },
  admissionQueue: { capacity: 64, perPeer: 64, timeoutMs: 4000 },
} as const;

export const LOCAL_REFERENCE_DISPATCH_OPTIONS = {
  deadlineMs: 6000,
  concurrency: LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.capacity,
  batchSize: LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.capacity,
} as const;

export const LOCAL_REFERENCE_DATABASE_OPTIONS = {
  maxConnections: LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.capacity,
  transactionTimeoutMs: 4200,
  metadataQueryTimeoutMs: 4200,
} as const;

export type DurableIngressRuntime = ReturnType<typeof createDurableIngress>;

export interface DurableIngressOptions {
  readonly mode: 'local-reference' | 'aws';
  /** Fixed-label operational diagnostics; never receives references, payloads or raw errors. */
  readonly onDispatchEvent?: (event: Readonly<OutboxDispatchEvent>) => void;
  readonly onIngressDatabaseEvent?: IngressDatabaseObserver;
  readonly tenantDatabaseUrl: string;
  readonly metadataDatabaseUrl: string;
  readonly schema?: string;
  readonly appIds: Readonly<Record<WebhookApp, string>>;
  readonly queue: { readonly queueUrl: string; readonly region: string; readonly endpoint: string };
}

/** Joined local-reference runtime. AWS activation awaits deployment capacity evidence. */
export function createDurableIngress(options: DurableIngressOptions) {
  if (options.mode !== 'local-reference') throw new Error('Ingress deployment is not qualified');
  // Validate non-resource configuration before constructing any pools/transports.
  validateWebhookAppIds(options.appIds);
  if (options.schema !== undefined && !/^[a-z_][a-z0-9_]{0,62}$/.test(options.schema))
    throw new Error('Invalid ingress configuration');
  for (const connection of [options.tenantDatabaseUrl, options.metadataDatabaseUrl]) {
    validateLocalIngressDatabaseUrl(connection);
  }
  const local = createLocalQueue({ ...options.queue, timeoutMs: 4000, maxAttempts: 1 });
  // Align pool capacities with active ingress slots to avoid checkout convoy
  // starvation under I/O spikes, and keep transaction/metadata budgets above
  // PostgreSQL's 4000ms statement_timeout so the server can abort cleanly.
  const tenant = openTenantDatabase({
    connectionString: options.tenantDatabaseUrl,
    ...(options.schema ? { schema: options.schema } : {}),
    maxConnections: LOCAL_REFERENCE_DATABASE_OPTIONS.maxConnections,
    transactionTimeoutMs: LOCAL_REFERENCE_DATABASE_OPTIONS.transactionTimeoutMs,
    ...(options.onIngressDatabaseEvent
      ? { onIngressDatabaseEvent: options.onIngressDatabaseEvent }
      : {}),
  });
  const metadata = openIngressMetadata({
    connectionString: options.metadataDatabaseUrl,
    maxConnections: LOCAL_REFERENCE_DATABASE_OPTIONS.maxConnections,
    queryTimeoutMs: LOCAL_REFERENCE_DATABASE_OPTIONS.metadataQueryTimeoutMs,
    ...(options.onIngressDatabaseEvent
      ? { onIngressDatabaseEvent: options.onIngressDatabaseEvent }
      : {}),
    ...(options.schema ? { schema: options.schema } : {}),
  });
  const store = createWebhookInbox(tenant, metadata);
  // Every HTTP sender already occupies a bounded ingress slot; matching dispatch
  // slots avoids rejecting committed work simply because two sends are active.
  const dispatcher = new OutboxDispatcher(store, local.queue, {
    ...LOCAL_REFERENCE_DISPATCH_OPTIONS,
    ...(options.onDispatchEvent ? { onEvent: options.onDispatchEvent } : {}),
  });
  const accept = createWebhookAcceptance({
    appIds: options.appIds,
    store,
    dispatch: async (referenceId, signal) =>
      (
        await dispatcher.dispatchOnce({
          reference: { version: 1, id: referenceId },
          ...(signal ? { signal } : {}),
        })
      ).queued === 1,
  });
  let closing: Promise<void> | undefined;
  return {
    acceptance: (request: Parameters<typeof accept>[0]) =>
      accept({
        ...request,
        signal: request.signal
          ? AbortSignal.any([request.signal, AbortSignal.timeout(8000)])
          : AbortSignal.timeout(8000),
      }),
    dispatcher,
    close(): Promise<void> {
      if (!closing) {
        local.close();
        closing = Promise.allSettled([tenant.close(), metadata.close()]).then((results) => {
          if (results.some((result) => result.status === 'rejected'))
            throw new Error('Ingress shutdown unavailable');
        });
      }
      return closing;
    },
  };
}

/** Local reference targets only; role checks still enforce the database trust boundary. */
export function validateLocalIngressDatabaseUrl(connection: string): void {
  try {
    const url = new URL(connection);
    const loopback = ['localhost', '127.0.0.1', '[::1]'];
    const socketHosts = url.searchParams.getAll('host');
    const socketHost = socketHosts[0];
    const hasSocket =
      socketHost !== undefined &&
      socketHost.startsWith('/') &&
      ![...socketHost].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      });
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      (!loopback.includes(url.hostname) && !(url.hostname === '' && hasSocket)) ||
      socketHosts.length > 1 ||
      (socketHost !== undefined && !hasSocket && !loopback.includes(socketHost)) ||
      [...url.searchParams.keys()].some((key) =>
        ['hostaddr', 'service', 'servicefile', 'connectionstring'].includes(key.toLowerCase()),
      )
    )
      throw new Error();
  } catch {
    throw new Error('Invalid ingress configuration');
  }
}

/** No fallback to migration DATABASE_URL or unrelated application credentials. */
export function durableIngressOptionsFromEnv(
  env: NodeJS.ProcessEnv,
): DurableIngressOptions | undefined {
  const mode = env.INGRESS_MODE;
  if (!mode) return undefined;
  if (mode !== 'local-reference' && mode !== 'aws')
    throw new Error('Invalid ingress configuration');
  const required = (key: string) => {
    const value = env[key];
    if (!value) throw new Error('Incomplete ingress configuration');
    return value;
  };
  return {
    mode,
    tenantDatabaseUrl: required('INGRESS_TENANT_DATABASE_URL'),
    metadataDatabaseUrl: required('INGRESS_METADATA_DATABASE_URL'),
    ...(env.INGRESS_DATABASE_SCHEMA ? { schema: env.INGRESS_DATABASE_SCHEMA } : {}),
    appIds: {
      review: required('INGRESS_REVIEW_APP_ID'),
      planner: required('INGRESS_PLANNER_APP_ID'),
    },
    queue: {
      queueUrl: required('INGRESS_QUEUE_URL'),
      region: required('INGRESS_QUEUE_REGION'),
      endpoint: required('INGRESS_LOCAL_ENDPOINT'),
    },
  };
}
