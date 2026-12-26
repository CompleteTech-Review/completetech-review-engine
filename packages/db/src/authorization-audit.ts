import { Pool, type PoolClient } from 'pg';
import { writeUnknownTenantDenial, type SecurityDenial } from './security-audit.js';
import { openTenantDatabase, type TenantDatabase } from './tenant-database.js';

const tenantActions = [
  'review',
  'tech_writer',
  'review_read',
  'workflow_validate',
  'session',
  'provider_connection_test',
] as const;

export interface TenantAuthorizationEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly actor: { readonly type: 'user' | 'github_app' | 'system'; readonly id: string };
  readonly action: (typeof tenantActions)[number];
  readonly scope: 'tenant' | 'repository';
  readonly outcome: 'allow' | 'deny';
  readonly reason: 'permitted' | 'access_denied' | 'tenant_mismatch';
  readonly headSha?: string;
}

export interface AuthorizationAuditStore {
  writeTenant(event: TenantAuthorizationEvent, signal?: AbortSignal): Promise<void>;
  writeSecurity(event: SecurityDenial, signal?: AbortSignal): Promise<void>;
}

export interface AuthorizationAuditOptions {
  readonly tenantConnectionString: string;
  readonly securityConnectionString: string;
  /** Both stores use this trusted application schema; requests cannot select it. */
  readonly schema?: string;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const schemaName = /^[a-z_][a-z0-9_]{0,62}$/;
const unavailable = () => new Error('Authorization audit unavailable');

/** The tenant factory alone owns transaction control, tenant binding and commit confirmation. */
export async function writeTenantAuthorization(
  database: TenantDatabase,
  event: TenantAuthorizationEvent,
  signal?: AbortSignal,
): Promise<void> {
  if (
    !event ||
    typeof event.id !== 'string' ||
    !uuid.test(event.id) ||
    typeof event.tenantId !== 'string' ||
    !uuid.test(event.tenantId) ||
    !event.actor ||
    !['user', 'github_app', 'system'].includes(event.actor.type) ||
    typeof event.actor.id !== 'string' ||
    !/^[A-Za-z0-9_.:@-]{1,128}$/.test(event.actor.id) ||
    !tenantActions.includes(event.action) ||
    !['tenant', 'repository'].includes(event.scope) ||
    !['allow', 'deny'].includes(event.outcome) ||
    !['permitted', 'access_denied', 'tenant_mismatch'].includes(event.reason) ||
    (event.outcome === 'allow') !== (event.reason === 'permitted') ||
    (event.headSha !== undefined && !/^[0-9a-f]{40}$/.test(event.headSha))
  )
    throw new Error('Invalid tenant authorization event');
  // Snapshot trusted identity before waiting for a pooled connection.
  const tenantId = event.tenantId;
  const values = [
    event.id,
    tenantId,
    event.actor.type,
    event.actor.id,
    `authorization.${event.action}.${event.outcome}`,
    event.scope,
    event.headSha ?? null,
    JSON.stringify({ outcome: event.outcome, reason: event.reason }),
  ];
  try {
    await database.transaction(
      tenantId,
      async (queries) => {
        await queries.query("SET LOCAL lock_timeout = '1500ms'");
        // Both id and (id, tenant_id) are unique. Arbitrate either insertion race;
        // the persisted payload check below still rejects conflicting retries.
        await queries.query(
          `INSERT INTO audit_events (id, tenant_id, actor_type, actor_id, action, scope, head_sha, details)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT DO NOTHING`,
          values,
        );
        const result = await queries.query<{ matches: boolean }>(
          `SELECT tenant_id = $2 AND actor_type = $3 AND actor_id = $4 AND action = $5
            AND scope = $6 AND head_sha IS NOT DISTINCT FROM $7 AND details = $8::jsonb AS matches
            FROM audit_events WHERE id = $1`,
          values,
        );
        if (!result.rows[0]?.matches) throw unavailable();
      },
      signal,
    );
  } catch {
    throw unavailable();
  }
}

/** Reset the private global pool before each fixed-operation writer checkout. */
function securityCheckout(pool: Pool, schema: string, signal?: AbortSignal): Pool {
  return new Proxy(pool, {
    get(target, property) {
      if (property !== 'connect') {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async () => {
        if (signal?.aborted) throw unavailable();
        const client = await target.connect();
        let released = false;
        const ignoreError = () => {};
        const cleanup = () => {
          client.removeListener('error', ignoreError);
          client.removeListener('end', cleanup);
        };
        client.on('error', ignoreError);
        client.once('end', cleanup);
        const release = (discard = false) => {
          if (released) return;
          released = true;
          signal?.removeEventListener('abort', abort);
          client.release(discard);
          if (!discard) cleanup();
        };
        const abort = () => release(true);
        signal?.addEventListener('abort', abort, { once: true });
        try {
          if (signal?.aborted) throw unavailable();
          await client.query('DISCARD ALL');
          await client.query("SELECT set_config('search_path', $1, false)", [
            `pg_catalog, "${schema}", pg_temp`,
          ]);
          if (released || signal?.aborted) throw unavailable();
          return new Proxy(client, {
            get(owned, key) {
              if (key === 'release') return release;
              if (key === 'query')
                return (...args: Parameters<PoolClient['query']>) => {
                  if (released) return Promise.reject(unavailable());
                  return Reflect.apply(owned.query, owned, args);
                };
              const value: unknown = Reflect.get(owned, key, owned);
              return typeof value === 'function' ? value.bind(owned) : value;
            },
          });
        } catch {
          release(true);
          throw unavailable();
        }
      };
    },
  });
}

/** Separate credentials are checked by the tenant and global writer role guards at use. */
export function openAuthorizationAuditStore(
  options: AuthorizationAuditOptions,
): AuthorizationAuditStore & {
  close(): Promise<void>;
} {
  if (!options || typeof options !== 'object') throw unavailable();
  const schema = options.schema ?? 'public';
  if (!schemaName.test(schema)) throw unavailable();
  let securityUrl: URL;
  try {
    securityUrl = new URL(options.securityConnectionString);
    if (!['postgres:', 'postgresql:'].includes(securityUrl.protocol)) throw unavailable();
    // pg connection-string options override Pool settings. Never inherit a URI namespace override.
    securityUrl.searchParams.set('options', `-c search_path=pg_catalog,${schema},pg_temp`);
  } catch {
    throw unavailable();
  }
  const tenant = openTenantDatabase({
    connectionString: options.tenantConnectionString,
    schema,
    transactionTimeoutMs: 4500,
  });
  const security = new Pool({
    connectionString: securityUrl.toString(),
    connectionTimeoutMillis: 1500,
    query_timeout: 4000,
    max: 10,
    application_name: 'ctr-authorization-security-audit',
  });
  security.on('error', () => {});
  let closed = false;
  let closing: Promise<void> | undefined;
  return {
    async writeTenant(event, signal) {
      if (closed) throw unavailable();
      await writeTenantAuthorization(tenant, event, signal);
    },
    async writeSecurity(event, signal) {
      if (closed) throw unavailable();
      try {
        await writeUnknownTenantDenial(securityCheckout(security, schema, signal), event);
      } catch {
        throw unavailable();
      }
    },
    close() {
      closed = true;
      closing ??= Promise.allSettled([tenant.close(), security.end()]).then((results) => {
        if (results.some((result) => result.status === 'rejected')) throw unavailable();
      });
      return closing;
    },
  };
}
