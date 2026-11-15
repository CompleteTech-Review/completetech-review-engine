import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

export interface LifecycleControlBinding {
  readonly tenantId: string;
  readonly organizationId: string;
  readonly organizationGithubId: string;
  readonly installationId: string;
  readonly githubInstallationId: string;
  readonly app: 'review' | 'planner';
  readonly githubAppId: string;
  readonly revision: string;
  readonly state: 'active' | 'suspended' | 'deleted';
}
export interface LifecycleControlObservation {
  readonly state: 'active' | 'suspended' | 'deleted';
  readonly installationId: string;
  readonly appId: string;
  readonly accountId: string;
  readonly suspendedAt: string | null;
  readonly repositories: readonly Readonly<{
    id: string;
    ownerId: string;
    fullName: string;
    defaultBranch: string;
    archived: boolean;
  }>[];
}
export interface LifecycleControlResult {
  readonly status: 'applied' | 'replayed';
  readonly revision: string;
  readonly state: 'active' | 'suspended' | 'deleted';
}
export interface InstallationControlDatabase {
  read(signal?: AbortSignal): Promise<LifecycleControlBinding>;
  apply(
    input: Readonly<{
      deliveryId: string;
      expectedRevision: string;
      expectedBinding: LifecycleControlBinding;
      observation: LifecycleControlObservation;
    }>,
    signal?: AbortSignal,
  ): Promise<LifecycleControlResult>;
  close(): Promise<void>;
}
export class InstallationControlDatabaseError extends Error {
  constructor(
    readonly reason: 'invalid_options' | 'invalid_input' | 'unsafe_role' | 'unavailable',
  ) {
    super(`Installation control database ${reason}`);
    this.name = 'InstallationControlDatabaseError';
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
const ID = /^[1-9][0-9]{0,15}$/;
const REVISION = /^(?:0|[1-9][0-9]{0,18})$/;
const states = new Set(['active', 'suspended', 'deleted']);
type Queries = {
  query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
};
const fail = (reason: InstallationControlDatabaseError['reason']): never => {
  throw new InstallationControlDatabaseError(reason);
};

async function assertControlRole(q: Queries, schema: string): Promise<void> {
  const result = await q.query<{ safe: boolean }>(
    `WITH capabilities AS (
      SELECT p.oid,p.proowner,p.prosecdef,p.proconfig FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=$1 AND (
        (p.proname='installation_lifecycle_read' AND pg_catalog.pg_get_function_identity_arguments(p.oid)='target_schema text') OR
        (p.proname='installation_lifecycle_apply' AND pg_catalog.pg_get_function_identity_arguments(p.oid)='target_schema text, delivery uuid, expected_revision bigint, expected_binding jsonb, observation jsonb'))
    ) SELECT current_user=session_user
      AND NOT(r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)
      AND NOT pg_catalog.has_database_privilege(current_user,current_database(),'CREATE')
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=current_database() AND pg_catalog.pg_has_role(current_user,d.datdba,'USAGE'))
      AND EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname=$1)
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
        AND (pg_catalog.pg_has_role(current_user,n.nspowner,'USAGE') OR pg_catalog.has_schema_privilege(current_user,n.oid,'CREATE')))
      AND (SELECT count(*) FROM capabilities)=2
      AND NOT EXISTS(SELECT 1 FROM capabilities p WHERE NOT p.prosecdef OR p.proowner=r.oid OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[] OR NOT pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
          AND ((p.proowner=r.oid) OR (p.prosecdef AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE') AND NOT EXISTS(SELECT 1 FROM capabilities c WHERE c.oid=p.oid))))
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND c.relkind IN ('r','p','v','m','f','S')
          AND (c.relowner=r.oid OR CASE WHEN c.relkind='S' THEN pg_catalog.has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE') ELSE
            pg_catalog.has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR pg_catalog.has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') END)) AS safe
    FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`,
    [schema],
  );
  if (!result.rows[0]?.safe) fail('unsafe_role');
}

function binding(value: unknown): LifecycleControlBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('unavailable');
  const b = value as Record<string, unknown>;
  if (
    Object.keys(b).sort().join(',') !==
      'app,githubAppId,githubInstallationId,installationId,organizationGithubId,organizationId,revision,state,tenantId' ||
    ![b.tenantId, b.organizationId, b.installationId].every(
      (v) => typeof v === 'string' && UUID.test(v),
    ) ||
    ![b.githubAppId, b.githubInstallationId, b.organizationGithubId].every(
      (v) => typeof v === 'string' && ID.test(v) && Number.isSafeInteger(Number(v)),
    ) ||
    (b.app !== 'review' && b.app !== 'planner') ||
    typeof b.revision !== 'string' ||
    !REVISION.test(b.revision) ||
    BigInt(b.revision) > 9223372036854775807n ||
    typeof b.state !== 'string' ||
    !states.has(b.state)
  )
    return fail('unavailable');
  return Object.freeze({ ...b }) as unknown as LifecycleControlBinding;
}

function prepare(input: Parameters<InstallationControlDatabase['apply']>[0]) {
  try {
    if (!input || typeof input !== 'object') return fail('invalid_input');
    const deliveryId = input.deliveryId;
    const expectedRevision = input.expectedRevision;
    if (
      typeof deliveryId !== 'string' ||
      !UUID.test(deliveryId) ||
      typeof expectedRevision !== 'string' ||
      !REVISION.test(expectedRevision) ||
      BigInt(expectedRevision) >= 9223372036854775807n
    )
      return fail('invalid_input');
    // Snapshot known fields once before asynchronous checkout. No caller-supplied
    // SQL, tenant, credential, hash or mutable object is passed to the capability.
    const expected = binding(input.expectedBinding);
    if (expected.revision !== expectedRevision) return fail('invalid_input');
    const scope = JSON.stringify({
      tenantId: expected.tenantId,
      organizationId: expected.organizationId,
      organizationGithubId: expected.organizationGithubId,
      installationId: expected.installationId,
      githubInstallationId: expected.githubInstallationId,
      app: expected.app,
      githubAppId: expected.githubAppId,
      state: expected.state,
    });
    const o = input.observation;
    if (
      !o ||
      typeof o !== 'object' ||
      !Array.isArray(o.repositories) ||
      o.repositories.length > 200
    )
      return fail('invalid_input');
    const observation: LifecycleControlObservation = {
      state: o.state,
      installationId: o.installationId,
      appId: o.appId,
      accountId: o.accountId,
      suspendedAt: o.suspendedAt,
      repositories: o.repositories.map((r) => ({
        id: r.id,
        ownerId: r.ownerId,
        fullName: r.fullName,
        defaultBranch: r.defaultBranch,
        archived: r.archived,
      })),
    };
    if (
      !states.has(observation.state) ||
      ![observation.installationId, observation.appId, observation.accountId].every(
        (id) => typeof id === 'string' && ID.test(id) && Number.isSafeInteger(Number(id)),
      ) ||
      (observation.state === 'active' && observation.suspendedAt !== null) ||
      (observation.state === 'suspended' &&
        (typeof observation.suspendedAt !== 'string' ||
          !Number.isFinite(Date.parse(observation.suspendedAt)))) ||
      (observation.state === 'deleted' && observation.suspendedAt !== null) ||
      (observation.state !== 'active' && observation.repositories.length !== 0)
    )
      return fail('invalid_input');
    const seen = new Set<string>();
    for (const r of observation.repositories) {
      if (
        typeof r.id !== 'string' ||
        !ID.test(r.id) ||
        !Number.isSafeInteger(Number(r.id)) ||
        r.ownerId !== observation.accountId ||
        seen.has(r.id) ||
        typeof r.fullName !== 'string' ||
        !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(r.fullName) ||
        typeof r.defaultBranch !== 'string' ||
        Buffer.byteLength(r.defaultBranch) < 1 ||
        Buffer.byteLength(r.defaultBranch) > 255 ||
        Array.from(r.defaultBranch).some(
          (character) => character.codePointAt(0)! <= 31 || character.codePointAt(0) === 127,
        ) ||
        typeof r.archived !== 'boolean'
      )
        return fail('invalid_input');
      seen.add(r.id);
    }
    const json = JSON.stringify(observation);
    if (Buffer.byteLength(json) > 524288) return fail('invalid_input');
    return { deliveryId, expectedRevision, scope, json };
  } catch {
    return fail('invalid_input');
  }
}

export function openInstallationControlDatabase(options: {
  connectionString: string;
  schema?: string;
  maxConnections?: number;
  transactionTimeoutMs?: number;
}): InstallationControlDatabase {
  let connectionString: string;
  let schema: string;
  let max: number;
  let deadline: number;
  let pool: Pool;
  try {
    if (!options || typeof options !== 'object') return fail('invalid_options');
    connectionString = options.connectionString;
    schema = options.schema ?? 'public';
    max = options.maxConnections ?? 1;
    deadline = options.transactionTimeoutMs ?? 10000;
    if (
      typeof connectionString !== 'string' ||
      !connectionString ||
      connectionString.length > 4096 ||
      typeof schema !== 'string' ||
      !SCHEMA.test(schema) ||
      !Number.isInteger(max) ||
      max < 1 ||
      max > 2 ||
      !Number.isInteger(deadline) ||
      deadline < 100 ||
      deadline > 30000
    )
      return fail('invalid_options');
    const url = new URL(connectionString);
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      !url.username ||
      url.hash
    )
      return fail('invalid_options');
    pool = new Pool({ connectionString, max, connectionTimeoutMillis: 2000 });
  } catch {
    return fail('invalid_options');
  }
  pool.on('error', () => {});
  let closed = false;
  let closing: Promise<void> | undefined;
  async function transaction<T>(
    operation: (q: Queries) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (closed || signal?.aborted) return fail('unavailable');
    let client: PoolClient | undefined;
    let released = false;
    let stopped = false;
    let broken = false;
    const onError = () => {
      broken = true;
      stop();
    };
    const onEnd = () => client?.removeListener('error', onError);
    let rejectStopped: ((error: InstallationControlDatabaseError) => void) | undefined;
    const release = (discard: boolean) => {
      if (client && !released) {
        released = true;
        client.release(discard || broken);
      }
    };
    const stop = () => {
      stopped = true;
      release(true);
      rejectStopped?.(new InstallationControlDatabaseError('unavailable'));
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = async () => {
      try {
        client = await pool.connect();
        client.on('error', onError);
        client.once('end', onEnd);
        if (stopped) {
          release(true);
          return fail('unavailable');
        }
        const q: Queries = {
          query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
            if (stopped || released || !client)
              return Promise.reject(new InstallationControlDatabaseError('unavailable'));
            return client.query<R>(sql, values);
          },
        };
        await q.query('DISCARD ALL');
        await assertControlRole(q, schema);
        await q.query('BEGIN');
        await q.query(
          "SELECT set_config('search_path','pg_catalog,pg_temp',true),set_config('statement_timeout','4000ms',true),set_config('lock_timeout','2000ms',true),set_config('idle_in_transaction_session_timeout','5000ms',true),set_config('synchronous_commit',CASE WHEN current_setting('synchronous_commit')='off' THEN 'local' ELSE current_setting('synchronous_commit') END,true)",
        );
        const result = await operation(q);
        const committed = await q.query('COMMIT');
        if (committed.command !== 'COMMIT' || stopped) return fail('unavailable');
        await q.query('DISCARD ALL');
        release(false);
        client.removeListener('error', onError);
        client.removeListener('end', onEnd);
        return result;
      } catch (error) {
        release(true);
        if (error instanceof InstallationControlDatabaseError) throw error;
        return fail('unavailable');
      }
    };
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          rejectStopped = reject;
          timer = setTimeout(stop, deadline);
          signal?.addEventListener('abort', stop, { once: true });
          if (signal?.aborted) stop();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
  return {
    read(signal) {
      return transaction(async (q) => {
        const result = await q.query<{ value: unknown }>(
          `SELECT "${schema}".installation_lifecycle_read($1) AS value`,
          [schema],
        );
        return binding(result.rows[0]?.value);
      }, signal);
    },
    apply(input, signal) {
      const prepared = prepare(input);
      return transaction(async (q) => {
        const result = await q.query<{ value: unknown }>(
          `SELECT "${schema}".installation_lifecycle_apply($1,$2::uuid,$3::bigint,$4::jsonb,$5::jsonb) AS value`,
          [schema, prepared.deliveryId, prepared.expectedRevision, prepared.scope, prepared.json],
        );
        const value = result.rows[0]?.value;
        if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('unavailable');
        const r = value as Record<string, unknown>;
        if (
          Object.keys(r).sort().join(',') !== 'revision,state,status' ||
          (r.status !== 'applied' && r.status !== 'replayed') ||
          typeof r.revision !== 'string' ||
          !REVISION.test(r.revision) ||
          BigInt(r.revision) < 1n ||
          BigInt(r.revision) > 9223372036854775807n ||
          typeof r.state !== 'string' ||
          !states.has(r.state)
        )
          return fail('unavailable');
        return Object.freeze({ ...r }) as unknown as LifecycleControlResult;
      }, signal);
    },
    close() {
      closed = true;
      closing ??= pool.end();
      return closing;
    },
  };
}
