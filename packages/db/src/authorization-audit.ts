import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { writeUnknownTenantDenial, type SecurityDenial } from './security-audit.js';

export interface TenantAuthorizationEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly actor: { readonly type: 'user' | 'github_app' | 'system'; readonly id: string };
  readonly action: 'review' | 'tech_writer';
  readonly scope: 'tenant' | 'repository';
  readonly outcome: 'allow' | 'deny';
  readonly reason: 'permitted' | 'access_denied' | 'tenant_mismatch';
  readonly headSha?: string;
}

export interface AuthorizationAuditStore {
  writeTenant(event: TenantAuthorizationEvent): Promise<void>;
  writeSecurity(event: SecurityDenial): Promise<void>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The pool is server-owned and points at the trusted application schema. */
export async function writeTenantAuthorization(
  pool: Pool,
  event: TenantAuthorizationEvent,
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
    !['review', 'tech_writer'].includes(event.action) ||
    !['tenant', 'repository'].includes(event.scope) ||
    !['allow', 'deny'].includes(event.outcome) ||
    !['permitted', 'access_denied', 'tenant_mismatch'].includes(event.reason) ||
    (event.outcome === 'allow') !== (event.reason === 'permitted') ||
    (event.headSha !== undefined && !/^[0-9a-f]{40}$/.test(event.headSha))
  )
    throw new Error('Invalid tenant authorization event');
  // connectionTimeoutMillis bounds queued pool acquisition as well as connection setup.
  const timeout = pool.options.connectionTimeoutMillis;
  if (!Number.isInteger(timeout) || !timeout || timeout < 1 || timeout > 2000)
    throw new Error('Authorization audit unavailable');
  let acquisitionExpired = false;
  let acquisitionTimer: ReturnType<typeof setTimeout> | undefined;
  let client: PoolClient;
  try {
    client = await Promise.race([
      pool.connect().then((connected) => {
        if (acquisitionExpired) {
          connected.release(true);
          throw new Error('Authorization audit unavailable');
        }
        return connected;
      }),
      new Promise<never>((_, reject) => {
        acquisitionTimer = setTimeout(() => {
          acquisitionExpired = true;
          reject(new Error('Authorization audit unavailable'));
        }, 2000);
      }),
    ]);
  } catch {
    throw new Error('Authorization audit unavailable');
  } finally {
    if (acquisitionTimer) clearTimeout(acquisitionTimer);
  }
  let broken = false;
  const onError = () => {
    broken = true;
  };
  const cleanup = () => {
    client.removeListener('error', onError);
    client.removeListener('end', cleanup);
  };
  client.on('error', onError);
  client.once('end', cleanup);
  let released = false;
  const values = [
    event.id,
    event.tenantId,
    event.actor.type,
    event.actor.id,
    `authorization.${event.action}.${event.outcome}`,
    event.scope,
    event.headSha ?? null,
    JSON.stringify({ outcome: event.outcome, reason: event.reason }),
  ];
  const query = async <T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        client.query<T>(text, values),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            released = true;
            broken = true;
            client.release(true);
            reject(new Error('Authorization audit unavailable'));
          }, 4000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  try {
    await query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await query("SET LOCAL lock_timeout = '1500ms'");
    await query("SET LOCAL statement_timeout = '3000ms'");
    await query(
      "SELECT set_config('synchronous_commit', CASE WHEN current_setting('synchronous_commit') = 'off' THEN 'local' ELSE current_setting('synchronous_commit') END, true)",
    );
    await query(
      `INSERT INTO audit_events (id, tenant_id, actor_type, actor_id, action, scope, head_sha, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT (id) DO NOTHING`,
      values,
    );
    const result = await query<{ matches: boolean }>(
      `SELECT tenant_id = $2 AND actor_type = $3 AND actor_id = $4 AND action = $5
        AND scope = $6 AND head_sha IS NOT DISTINCT FROM $7 AND details = $8::jsonb AS matches
        FROM audit_events WHERE id = $1`,
      values,
    );
    if (!result.rows[0]?.matches) throw new Error('Conflicting authorization event id');
    await query('COMMIT');
  } catch {
    broken = true;
    throw new Error('Authorization audit unavailable');
  } finally {
    // A failed/ambiguous transaction is never returned to the pool. Equal retries use the same id.
    if (!released) client.release(broken);
    if (!broken) cleanup();
  }
}

/** No credentials or request content is copied into an audit event. */
export function openAuthorizationAuditStore(connectionString: string): AuthorizationAuditStore & {
  close(): Promise<void>;
} {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 1500,
    query_timeout: 4000,
    max: 10,
    application_name: 'ctr-authorization-audit',
  });
  // pg emits idle-client failures on the pool; requests still observe their own write failures.
  pool.on('error', () => {});
  return {
    writeTenant: (event) => writeTenantAuthorization(pool, event),
    writeSecurity: (event) => writeUnknownTenantDenial(pool, event),
    close: () => pool.end(),
  };
}
