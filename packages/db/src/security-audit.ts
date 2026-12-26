import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { SECURITY_AUDIT_ROLE_CHECK } from './security-audit-role.js';

const ACQUIRE_TIMEOUT_MS = 2000;
const QUERY_TIMEOUT_MS = 4000;

class AuditConflict extends Error {}

/** Driver errors can contain secrets; only these fixed classifications may escape. */
function sanitizedAuditFailure(error: unknown): Error {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    if (error.code === '55P03') return new Error('Security audit lock timeout');
    if (error.code === '57014') return new Error('Security audit statement canceled');
  }
  return new Error('Security audit unavailable');
}

type GuardedClient = { client: PoolClient; broken: boolean; release: (discard: boolean) => void };

function guardClient(client: PoolClient): GuardedClient {
  const guarded: GuardedClient = {
    client,
    broken: false,
    release: (discard) => {
      client.release(discard || guarded.broken);
      // pg-pool installs its idle error listener synchronously on release. A
      // discarded client retains our guard until its asynchronous end event.
      if (!discard && !guarded.broken) cleanup();
    },
  };
  const onError = () => {
    guarded.broken = true;
  };
  const cleanup = () => {
    client.removeListener('error', onError);
    client.removeListener('end', cleanup);
  };
  client.on('error', onError);
  client.once('end', cleanup);
  return guarded;
}

async function acquire(pool: Pool): Promise<GuardedClient> {
  const configured = pool.options?.connectionTimeoutMillis;
  if (
    typeof configured !== 'number' ||
    !Number.isInteger(configured) ||
    configured < 1 ||
    configured > ACQUIRE_TIMEOUT_MS
  ) {
    throw new Error('Security audit unavailable');
  }
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pending = pool.connect().then((client) => {
      const guarded = guardClient(client);
      if (expired) {
        guarded.release(true);
        throw new Error('Security audit unavailable');
      }
      return guarded;
    });
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error('Security audit unavailable'));
        }, ACQUIRE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    throw new Error('Security audit unavailable');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type SecurityDenial = {
  /** Server-generated once per logical decision, retained for retries. */
  id: string;
  actor:
    | { status: 'unresolved' }
    | { status: 'verified'; type: 'user' | 'github_app' | 'system'; id: string };
  action: 'unknown' | 'review' | 'tech_writer' | 'review_read' | 'workflow_validate' | 'session';
  scope: 'unknown' | 'tenant' | 'repository';
  reason: 'unauthenticated' | 'tenant_unresolved' | 'unknown_action' | 'access_denied';
  correlationId?: string;
  headSha?: string;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const exactKeys = (value: object, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

/** Trusted callers alone supply verified identity; no request data is accepted as attribution. */
export async function writeUnknownTenantDenial(pool: Pool, event: SecurityDenial): Promise<void> {
  if (
    !event ||
    typeof event !== 'object' ||
    !exactKeys(event, ['id', 'actor', 'action', 'scope', 'reason', 'correlationId', 'headSha']) ||
    typeof event.id !== 'string' ||
    !uuid.test(event.id) ||
    !event.actor ||
    typeof event.actor !== 'object' ||
    !['unknown', 'review', 'tech_writer', 'review_read', 'workflow_validate', 'session'].includes(
      event.action,
    ) ||
    !['unknown', 'tenant', 'repository'].includes(event.scope) ||
    !['unauthenticated', 'tenant_unresolved', 'unknown_action', 'access_denied'].includes(
      event.reason,
    ) ||
    (event.correlationId !== undefined &&
      (typeof event.correlationId !== 'string' || !uuid.test(event.correlationId))) ||
    (event.headSha !== undefined &&
      (typeof event.headSha !== 'string' || !/^[0-9a-f]{40}$/.test(event.headSha)))
  )
    throw new Error('Invalid security denial');
  const actor = event.actor;
  if (
    actor.status === 'unresolved'
      ? !exactKeys(actor, ['status'])
      : actor.status !== 'verified' ||
        !exactKeys(actor, ['status', 'type', 'id']) ||
        !['user', 'github_app', 'system'].includes(actor.type) ||
        typeof actor.id !== 'string' ||
        !/^[A-Za-z0-9_.:@-]{1,128}$/.test(actor.id)
  )
    throw new Error('Invalid security denial actor');
  const values = [
    event.id,
    actor.status,
    actor.status === 'verified' ? actor.type : null,
    actor.status === 'verified' ? actor.id : null,
    event.action,
    event.scope,
    event.reason,
    event.correlationId ?? null,
    event.headSha ?? null,
  ];
  const guarded = await acquire(pool);
  const { client } = guarded;
  let released = false;
  let discard = false;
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
            guarded.release(true);
            reject(new Error('Security audit unavailable'));
          }, QUERY_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  try {
    const role = await query<{ safe: boolean }>(SECURITY_AUDIT_ROLE_CHECK);
    if (!role.rows[0]?.safe) throw new Error('Security audit unavailable');
    await query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await query("SET LOCAL lock_timeout = '1500ms'");
    await query("SET LOCAL statement_timeout = '3000ms'");
    await query(
      "SELECT set_config('synchronous_commit', CASE WHEN current_setting('synchronous_commit') = 'off' THEN 'local' ELSE current_setting('synchronous_commit') END, true)",
    );
    await query(
      `INSERT INTO security_audit_events
      (id, actor_status, actor_type, actor_id, action, scope, reason, correlation_id, head_sha)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
      values,
    );
    const result = await query<{ matches: boolean }>(
      `SELECT
      actor_status = $2 AND actor_type IS NOT DISTINCT FROM $3 AND actor_id IS NOT DISTINCT FROM $4
      AND action = $5 AND scope = $6 AND reason = $7 AND correlation_id IS NOT DISTINCT FROM $8::uuid
      AND head_sha IS NOT DISTINCT FROM $9 AS matches FROM security_audit_events WHERE id = $1`,
      values,
    );
    if (!result.rows[0]?.matches) throw new AuditConflict('Conflicting security denial id');
    await query('COMMIT');
  } catch (error) {
    if (!released && !guarded.broken) {
      try {
        await query('ROLLBACK');
      } catch {
        discard = true;
      }
    }
    if (error instanceof AuditConflict) throw error;
    throw sanitizedAuditFailure(error);
  } finally {
    if (!released) guarded.release(discard);
  }
}
