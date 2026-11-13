import { Pool, type PoolClient, type QueryResultRow } from 'pg';

export interface IngressMetadata {
  resolve(
    app: string,
    appId: string,
    installationId: string,
    signal?: AbortSignal,
  ): Promise<{ tenantId: string; installationId: string } | undefined>;
  due(
    limit: number,
    referenceId?: string,
    signal?: AbortSignal,
  ): Promise<Array<{ tenantId: string; referenceId: string }>>;
  close(): Promise<void>;
}

/** Separate, read-only metadata credential: never grant tenant payload access. */
export function openIngressMetadata(options: {
  connectionString: string;
  schema?: string;
}): IngressMetadata {
  const schema = options.schema ?? 'public';
  if (!options.connectionString || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema))
    throw new Error('Invalid ingress metadata configuration');
  const pool = new Pool({
    connectionString: options.connectionString,
    max: 2,
    connectionTimeoutMillis: 1000,
  });
  pool.on('error', () => {});
  let closed = false;
  async function query<R extends QueryResultRow>(
    sql: string,
    values: unknown[],
    signal?: AbortSignal,
  ): Promise<R[]> {
    if (closed || signal?.aborted) throw new Error('Ingress metadata unavailable');
    let client: PoolClient | undefined;
    let released = false;
    let stopped = false;
    const release = (discard: boolean) => {
      if (client && !released) {
        released = true;
        client.release(discard);
      }
    };
    let rejectStop: ((e: Error) => void) | undefined;
    const stop = () => {
      stopped = true;
      release(true);
      rejectStop?.(new Error('Ingress metadata unavailable'));
    };
    const timer = setTimeout(stop, 2000);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      return await Promise.race([
        (async () => {
          client = await pool.connect();
          client.on('error', stop);
          if (stopped) {
            release(true);
            throw new Error();
          }
          await client.query('DISCARD ALL');
          await client.query('BEGIN READ ONLY');
          await client.query("SET LOCAL statement_timeout = '1000ms'");
          const checked = await client.query<{ safe: boolean }>(
            `SELECT current_user = session_user
            AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)
            AND NOT pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE')
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=current_database() AND pg_catalog.pg_has_role(r.oid,d.datdba,'MEMBER'))
            AND EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname = $1)
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND (pg_catalog.pg_has_role(r.oid,n.nspowner,'MEMBER') OR pg_catalog.has_schema_privilege(current_user,n.oid,'CREATE')))
            AND (SELECT count(*) = 2 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname IN ('webhook_installation_routes','webhook_dispatch_routes') AND c.relkind='r' AND pg_catalog.has_table_privilege(current_user,c.oid,'SELECT'))
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND c.relkind IN ('r','p','v','m','f') AND
              (c.relowner=r.oid OR pg_catalog.has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR pg_catalog.has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
              OR ((n.nspname<>$1 OR c.relname NOT IN ('webhook_installation_routes','webhook_dispatch_routes')) AND (pg_catalog.has_table_privilege(current_user,c.oid,'SELECT') OR pg_catalog.has_any_column_privilege(current_user,c.oid,'SELECT')))))
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prosecdef AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')) AS safe
            FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`,
            [schema],
          );
          if (!checked.rows[0]?.safe) throw new Error();
          const result = await client.query<R>(sql, values);
          if ((await client.query('COMMIT')).command !== 'COMMIT') throw new Error();
          await client.query('DISCARD ALL');
          client.removeListener('error', stop);
          release(false);
          return result.rows;
        })(),
        new Promise<never>((_, reject) => {
          rejectStop = reject;
          if (signal?.aborted || stopped) stop();
        }),
      ]);
    } catch {
      release(true);
      throw new Error('Ingress metadata unavailable');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
  return {
    async resolve(app, appId, installationId, signal) {
      const rows = await query<{ tenantId: string; installationId: string }>(
        `SELECT routing_tenant AS "tenantId", installation_id AS "installationId" FROM "${schema}".webhook_installation_routes WHERE app_namespace=$1 AND github_app_id=$2 AND github_installation_id=$3`,
        [app, appId, installationId],
        signal,
      );
      return rows.length === 1 ? rows[0] : undefined;
    },
    async due(limit, referenceId, signal) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new Error('Invalid ingress metadata request');
      return query<{ tenantId: string; referenceId: string }>(
        `SELECT routing_tenant AS "tenantId", reference_id AS "referenceId" FROM "${schema}".webhook_dispatch_routes WHERE due_at <= clock_timestamp() AND ($2::uuid IS NULL OR reference_id=$2) ORDER BY due_at,reference_id LIMIT $1`,
        [limit, referenceId ?? null],
        signal,
      );
    },
    async close() {
      closed = true;
      await pool.end();
    },
  };
}
