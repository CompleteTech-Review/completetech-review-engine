import { Pool, type PoolClient } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;

export interface ConsumerRouting {
  resolve(
    referenceId: string,
    signal?: AbortSignal,
  ): Promise<Readonly<{ tenantId: string; app: 'review' | 'planner' }> | undefined>;
  close(): Promise<void>;
}

export class ConsumerRoutingError extends Error {
  constructor(readonly reason: 'configuration' | 'input' | 'unavailable') {
    super(`Workflow consumer routing ${reason}`);
    this.name = 'ConsumerRoutingError';
  }
}

/** Only this global metadata relation may be read by the routing credential. */
export const CONSUMER_ROUTING_ROLE_CHECK = `WITH target AS (
  SELECT c.oid,c.relowner FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname=$1 AND c.relname='webhook_consumer_routes' AND c.relkind='r'
)
SELECT current_user=session_user
  AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)
  AND NOT pg_catalog.has_database_privilege(current_user,current_database(),'CREATE')
  AND EXISTS (SELECT 1 FROM target)
  AND EXISTS (SELECT 1 FROM target c WHERE pg_catalog.has_table_privilege(current_user,c.oid,'SELECT'))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n
    WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
      AND pg_catalog.has_schema_privilege(current_user,n.oid,'CREATE'))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
      AND c.relkind IN ('r','p','v','m','f') AND
      (c.relowner=r.oid OR pg_catalog.has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR pg_catalog.has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
        OR (c.oid NOT IN (SELECT oid FROM target) AND
          (pg_catalog.has_table_privilege(current_user,c.oid,'SELECT') OR pg_catalog.has_any_column_privilege(current_user,c.oid,'SELECT')))))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
      AND p.prosecdef AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')) AS safe
FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`;

/** A separately provisioned metadata capability, never the tenant or migration pool. */
export function openWorkflowConsumerRouting(options: {
  readonly connectionString: string;
  readonly schema?: string;
}): ConsumerRouting {
  const schema = options?.schema ?? 'public';
  const connectionString = options?.connectionString;
  if (!connectionString || !SCHEMA.test(schema)) throw new ConsumerRoutingError('configuration');
  try {
    const url = new URL(connectionString);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw 0;
  } catch {
    throw new ConsumerRoutingError('configuration');
  }
  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 1000 });
  pool.on('error', () => {});
  let closed = false;
  return Object.freeze({
    async resolve(referenceId: string, signal?: AbortSignal) {
      if (typeof referenceId !== 'string' || !UUID.test(referenceId))
        throw new ConsumerRoutingError('input');
      if (closed || signal?.aborted) throw new ConsumerRoutingError('unavailable');
      let client: PoolClient | undefined;
      let released = false;
      let stopped = false;
      let rejectStop: ((error: ConsumerRoutingError) => void) | undefined;
      const release = (discard: boolean) => {
        if (client && !released) {
          released = true;
          client.release(discard);
        }
      };
      const stop = () => {
        stopped = true;
        release(true);
        rejectStop?.(new ConsumerRoutingError('unavailable'));
      };
      const timer = setTimeout(stop, 2000);
      signal?.addEventListener('abort', stop, { once: true });
      const check = () => {
        if (stopped || closed || signal?.aborted) throw new ConsumerRoutingError('unavailable');
      };
      try {
        return await Promise.race([
          (async () => {
            client = await pool.connect();
            client.on('error', stop);
            if (stopped || closed) {
              release(true);
              throw new ConsumerRoutingError('unavailable');
            }
            await client.query('DISCARD ALL');
            check();
            await client.query('BEGIN READ ONLY');
            await client.query("SET LOCAL statement_timeout='1000ms'");
            await client.query('SET LOCAL search_path=pg_catalog');
            check();
            const checked = await client.query<{ safe: boolean }>(CONSUMER_ROUTING_ROLE_CHECK, [
              schema,
            ]);
            check();
            if (!checked.rows[0]?.safe) throw new ConsumerRoutingError('unavailable');
            const result = await client.query<{ tenantId: string; app: string }>(
              `SELECT routing_tenant AS "tenantId",app_namespace AS app FROM "${schema}".webhook_consumer_routes WHERE reference_id=$1::uuid`,
              [referenceId],
            );
            check();
            if ((await client.query('COMMIT')).command !== 'COMMIT')
              throw new ConsumerRoutingError('unavailable');
            await client.query('DISCARD ALL');
            check();
            const row = result.rows[0];
            if (
              result.rows.length > 1 ||
              (row && (!UUID.test(row.tenantId) || !['review', 'planner'].includes(row.app)))
            )
              throw new ConsumerRoutingError('unavailable');
            client.removeListener('error', stop);
            release(false);
            return row
              ? Object.freeze({ tenantId: row.tenantId, app: row.app as 'review' | 'planner' })
              : undefined;
          })(),
          new Promise<never>((_, reject) => {
            rejectStop = reject;
            if (signal?.aborted || stopped) stop();
          }),
        ]);
      } catch {
        release(true);
        throw new ConsumerRoutingError('unavailable');
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      }
    },
    async close() {
      closed = true;
      await pool.end();
    },
  });
}
