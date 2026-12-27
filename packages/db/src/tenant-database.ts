import dns from 'node:dns';
import fs from 'node:fs';
import { promisify } from 'node:util';
import pgpass from 'pgpass/lib/helper.js';
import { Socket, type LookupFunction, type SocketConnectOpts } from 'node:net';
import { observeIngressDatabase, type IngressDatabaseObserver } from './ingress-observer.js';
import * as pg from 'pg';
import type { Client, ClientConfig, PoolClient, QueryResult, QueryResultRow } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
export const TENANT_COMMIT_ACK_GRACE_MS = 1_000;
export const TENANT_POST_COMMIT_RESET_TIMEOUT_MS = 500;

export class TenantDatabaseError extends Error {
  constructor(
    readonly reason: 'invalid_tenant' | 'invalid_options' | 'unsafe_role' | 'unavailable',
  ) {
    super(`Tenant database ${reason}`);
    this.name = 'TenantDatabaseError';
  }
}

export interface TenantDatabaseOptions {
  connectionString: string;
  schema?: string;
  maxConnections?: number;
  transactionTimeoutMs?: number;
  onIngressDatabaseEvent?: IngressDatabaseObserver;
}

/** SQL and parameters are server-owned; never pass untrusted SQL or transaction control. */
export interface TenantQueries {
  query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

/** Registers completion before checkout. A thrown error prevents the transaction from starting. */
export type TrackTransactionCompletion = (completion: Promise<void>) => void;

export interface TenantDatabase {
  /** tenantId must come from verified server authorization, not a request claim. */
  transaction<T>(
    tenantId: string,
    operation: (queries: TenantQueries) => Promise<T>,
    signal?: AbortSignal,
    trackCompletion?: TrackTransactionCompletion,
  ): Promise<T>;
  close(): Promise<void>;
}

/**
 * Refuse credentials that can escape the RLS boundary. Checked on each checkout,
 * after DISCARD ALL, so a pooled session cannot retain a previous role or tenant.
 * This is a runtime guard, not a substitute for administrator-owned provisioning.
 */
export async function assertTenantRole(queries: TenantQueries, schema: string): Promise<void> {
  return assertTenantRoleForCapability(queries, schema, 'none');
}

type TenantCapability = 'none' | 'subscription' | 'evidence_upload' | 'decision_votes';

async function assertTenantRoleForCapability(
  queries: TenantQueries,
  schema: string,
  capability: TenantCapability,
): Promise<void> {
  const result = await queries.query<{ safe: boolean }>(
    `WITH protected AS (
      SELECT c.* FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
        AND (c.relname = 'tenants' OR EXISTS (
          SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid
            AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped))
    )
    SELECT current_user = session_user
      AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)
      AND NOT pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d
        WHERE d.datname = pg_catalog.current_database()
          AND pg_catalog.pg_has_role(current_user, d.datdba, 'USAGE'))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname !~ '^pg_(toast|temp)'
          AND pg_catalog.pg_has_role(current_user, n.nspowner, 'USAGE'))
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname = $1)
      AND NOT pg_catalog.has_schema_privilege(current_user, $1, 'CREATE')
      AND EXISTS (SELECT 1 FROM protected WHERE relname = 'tenants')
      AND NOT EXISTS (SELECT 1 FROM protected c
        WHERE $2::text = 'decision_votes' AND (
          pg_catalog.has_table_privilege(current_user, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'INSERT,UPDATE,REFERENCES')
          OR (c.relname NOT IN ('review_runs','review_run_agents','finding_votes')
            AND pg_catalog.has_any_column_privilege(current_user, c.oid, 'SELECT'))))
      AND NOT EXISTS (SELECT 1 FROM protected c
        WHERE $2::text = 'subscription' AND c.relname IN ('subscription_connector_configurations', 'subscription_terms_reviews',
          'subscription_operator_authorizations', 'subscription_connector_activations')
          AND (pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))
      AND NOT EXISTS (SELECT 1 FROM protected c WHERE c.relowner = r.oid
        OR NOT c.relrowsecurity OR NOT c.relforcerowsecurity
        OR pg_catalog.has_table_privilege(current_user, c.oid, 'TRUNCATE,TRIGGER')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid
          AND p.polname = 'ctr_tenant_guard' AND NOT p.polpermissive
          AND p.polcmd = '*' AND p.polroles = ARRAY[0]::oid[]))
      AND NOT ($2::text = 'evidence_upload' AND EXISTS (SELECT 1 FROM protected c
        WHERE pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname <> $1 AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname !~ '^pg_(toast|temp)' AND c.relkind IN ('r', 'p')
          AND (pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp)'
          AND c.relkind IN ('v', 'm', 'f')
          AND (pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp)'
          AND p.prosecdef AND pg_catalog.has_function_privilege(current_user, p.oid, 'EXECUTE')
          AND NOT COALESCE(($2::text = 'subscription' AND n.nspname = $1 AND p.oid IN (
            pg_catalog.to_regprocedure(pg_catalog.format('%I.subscription_read_configuration(uuid,text)', $1)),
            pg_catalog.to_regprocedure(pg_catalog.format('%I.subscription_read_review(uuid,text)', $1)),
            pg_catalog.to_regprocedure(pg_catalog.format('%I.subscription_enable_connector(uuid,text,bigint,bigint,text)', $1)),
            pg_catalog.to_regprocedure(pg_catalog.format('%I.subscription_connector_effective(uuid,text)', $1))) OR ($2::text = 'evidence_upload' AND n.nspname = $1 AND p.oid = pg_catalog.to_regprocedure(pg_catalog.format('%I.evidence_upload_consume(uuid,jsonb)', $1)))), false))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
          AND NOT EXISTS (SELECT 1 FROM protected tenant_table WHERE tenant_table.oid = c.oid)
          AND NOT ($2::text = 'decision_votes' AND c.relname = 'agent_manifests'
            AND NOT pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            AND NOT pg_catalog.has_any_column_privilege(current_user, c.oid, 'INSERT,UPDATE,REFERENCES')
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid
              AND a.attnum > 0 AND NOT a.attisdropped
              AND a.attname NOT IN ('id','key','version','checksum')
              AND pg_catalog.has_column_privilege(current_user, c.oid, a.attnum, 'SELECT')))
          AND (pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR pg_catalog.has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))) AS safe
    FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
    [schema, capability],
  );
  if (!result.rows[0]?.safe) throw new TenantDatabaseError('unsafe_role');
}

/** Create the only application-facing PostgreSQL pool for tenant operations. */
export function openTenantDatabase(options: TenantDatabaseOptions): TenantDatabase {
  return openTenantDatabaseForCapability(options, 'none');
}

/** Internal: the caller must expose only the guarded subscription operations. */
export function openSubscriptionTenantDatabaseInternal(
  options: TenantDatabaseOptions,
): TenantDatabase {
  return openTenantDatabaseForCapability(options, 'subscription');
}

/** Internal: exposes only the guarded evidence upload admission operation. */
export function openEvidenceUploadTenantDatabaseInternal(
  options: TenantDatabaseOptions,
): TenantDatabase {
  return openTenantDatabaseForCapability(options, 'evidence_upload');
}

/** Internal only. The public vote reader exposes a fixed read, never this pool or its queries. */
export function openDecisionVoteDatabaseInternal(options: TenantDatabaseOptions): TenantDatabase {
  return openTenantDatabaseForCapability(options, 'decision_votes');
}

// pg can destroy a connecting socket while its uncancellable DNS lookup is still running.
class CheckoutSocket extends Socket {
  lookupDone: Promise<void> | undefined;

  override connect(
    target: number | string | SocketConnectOpts,
    host?: string | (() => void),
    listener?: () => void,
  ): this {
    // pg uses connect(path) for Unix sockets and connect(port, host) for TCP.
    const ready = typeof host === 'function' ? host : listener;
    if (typeof target === 'string') return super.connect(target, ready);
    if (typeof target === 'object') return super.connect(target, ready);
    const lookup: LookupFunction = (name, options, callback) => {
      let done!: () => void;
      this.lookupDone = new Promise<void>((resolve) => {
        done = resolve;
      });
      try {
        dns.lookup(name, options, (error, address, family) => {
          try {
            callback(error, address, family);
          } finally {
            done();
          }
        });
      } catch (error) {
        done();
        throw error;
      }
    };
    try {
      return super.connect(
        { port: target, ...(typeof host === 'string' ? { host } : {}), lookup },
        ready,
      );
    } catch (error) {
      this.destroy();
      throw error;
    }
  }
}

// pgpass destroys the stream on match, EOF or error, then reports the password
// before the descriptor closes. Let authentication proceed while cleanup drains.
async function authenticateFromFile(
  client: Client & { connectionParameters: { password: string | null } },
  callback: () => void | Promise<void>,
): Promise<void> {
  const file = pgpass.getFileName();
  const stats = await promisify(fs.stat)(file).catch(() => undefined);
  if (!stats || !pgpass.usePgPass(stats, file)) return callback();

  const stream = fs.createReadStream(file);
  const closed = new Promise<void>((resolve) => stream.once('close', resolve));
  try {
    const password = await new Promise<string | undefined>((resolve) => {
      pgpass.getPassword(client, stream, resolve);
    });
    if (password !== undefined) client.connectionParameters.password = client.password = password;
    await callback();
  } finally {
    stream.destroy();
    await closed;
  }
}

// pg 8 exposes no public authentication completion event on failed connections.
// Wrap only this tracked client's handlers, before pg binds them during connect.
function trackAuthentication(client: Client): Set<Promise<void>> {
  const auth = client as Client & {
    connectionParameters: { password: string | null };
    _handleErrorWhileConnecting(error: Error): void;
    _getPassword(callback: () => void | Promise<void>): void;
    _handleAuthSASLContinue(message: unknown): Promise<void>;
  };
  const pending = new Set<Promise<void>>();
  const track = (work: Promise<void>) => {
    pending.add(work);
    const settled = () => pending.delete(work);
    void work.then(settled, settled);
  };
  // pg-pool drops failed clients and clears the timeout. Local authentication
  // failures can leave the peer waiting for a reply on an otherwise healthy socket.
  const connectionFailed = auth._handleErrorWhileConnecting.bind(client);
  auth._handleErrorWhileConnecting = (error) => {
    client.connection.stream.destroy();
    connectionFailed(error);
  };
  const getPassword = auth._getPassword.bind(client);
  auth._getPassword = (callback) => {
    if (auth.password === null) {
      track(authenticateFromFile(auth, callback));
      return;
    }
    // The MD5 handler returns a promise even with an explicit password.
    getPassword(() => {
      const result = callback();
      if (result) track(result);
    });
  };
  const continueSASL = auth._handleAuthSASLContinue.bind(client);
  auth._handleAuthSASLContinue = (message) => {
    const work = continueSASL(message);
    track(work);
    return work;
  };
  return pending;
}

type PgNamespace = typeof pg & {
  default?: { Pool?: unknown; Client?: unknown };
};

function isSubclassable(value: unknown): value is typeof pg.Client {
  if (typeof value !== 'function') return false;
  const proto: unknown = (value as { prototype?: unknown }).prototype;
  return proto === null || (typeof proto === 'object' && proto !== null);
}

function resolvePgConstructors(): {
  Pool: typeof pg.Pool;
  Client: typeof pg.Client | undefined;
} {
  const mod = pg as PgNamespace;
  const fallback =
    'default' in mod && typeof mod.default === 'object' && mod.default !== null
      ? mod.default
      : undefined;
  const rawPool = 'Pool' in mod ? (mod as { Pool?: unknown }).Pool : fallback?.Pool;
  const PoolCtor = typeof rawPool === 'function' ? (rawPool as typeof pg.Pool) : undefined;
  if (!PoolCtor) throw new TenantDatabaseError('unavailable');
  const rawClient = 'Client' in mod ? (mod as { Client?: unknown }).Client : fallback?.Client;
  const ClientCtor = isSubclassable(rawClient) ? rawClient : undefined;
  return { Pool: PoolCtor, Client: ClientCtor };
}

function openTenantDatabaseForCapability(
  options: TenantDatabaseOptions,
  capability: TenantCapability,
): TenantDatabase {
  if (!options || typeof options !== 'object' || typeof options.connectionString !== 'string')
    throw new TenantDatabaseError('invalid_options');
  const schema = options.schema ?? 'public';
  const max = options.maxConnections ?? 10;
  const deadlineMs = options.transactionTimeoutMs ?? 10_000;
  if (
    !options.connectionString ||
    !SCHEMA.test(schema) ||
    !Number.isInteger(max) ||
    max < 1 ||
    max > 20 ||
    !Number.isInteger(deadlineMs) ||
    deadlineMs < 100 ||
    deadlineMs > 60_000
  )
    throw new TenantDatabaseError('invalid_options');
  // Reserve remaining budget for transaction SQL + COMMIT instead of letting pool
  // checkout consume the entire transactionTimeoutMs window.
  const checkoutTimeoutMs = Math.min(
    deadlineMs,
    5_000,
    Math.max(2_000, Math.floor(deadlineMs * 0.6)),
  );
  let closed = false;
  // A rejected checkout exposes no client. Keep setup visible until pg accepts
  // the session or the failed socket, DNS and authentication work have finished.
  // pg constructs a client synchronously for a direct checkout. Later it serves
  // queued checkouts in FIFO order, including when a different client fails.
  // Keep ordinary checkouts in that order too, even though they need no socket tracking.
  type Checkout = { work: Set<Promise<unknown>> | undefined };
  const waiting = new Set<Checkout>();
  let direct: Checkout | undefined;
  // Pool-only transports can run ordinary transactions without a client constructor.
  const { Pool: PoolCtor, Client: ClientCtor } = resolvePgConstructors();
  const CheckoutClient = ClientCtor
    ? class extends ClientCtor {
        constructor(config?: ClientConfig) {
          const checkout = direct ?? waiting.values().next().value;
          direct = undefined;
          if (checkout) waiting.delete(checkout);
          const socket = checkout?.work ? new CheckoutSocket() : undefined;
          super(socket ? { ...config, stream: () => socket } : config);
          if (!socket) return;
          const authentication = trackAuthentication(this);
          const setup = new Promise<void>((resolve) => {
            this.once('connect', () => {
              // After a queue timeout pg releases the late client itself. During
              // shutdown that release discards it, so wait for the socket to close.
              if (!closed) void Promise.allSettled(authentication).then(() => resolve());
            });
            socket.once('close', () => {
              void Promise.allSettled([socket.lookupDone, ...authentication]).then(() => resolve());
            });
          });
          checkout?.work?.add(setup);
        }
      }
    : undefined;
  const pool = new PoolCtor({
    ...(CheckoutClient ? { Client: CheckoutClient } : {}),
    connectionString: options.connectionString,
    max,
    connectionTimeoutMillis: checkoutTimeoutMs,
  });
  function connect(work: Checkout['work']): Promise<PoolClient> {
    if (!CheckoutClient) {
      // Never promise setup completion when the transport cannot expose it.
      if (work) throw new TenantDatabaseError('unavailable');
      return pool.connect();
    }
    return new Promise((resolve, reject) => {
      const checkout = { work };
      waiting.add(checkout);
      direct = checkout;
      try {
        pool.connect((error, client) => {
          // Reuse and queue timeouts have no constructor. Remove the waiter
          // synchronously before pg can assign another slot in the same turn.
          waiting.delete(checkout);
          if (error || !client) reject(new TenantDatabaseError('unavailable'));
          else resolve(client);
        });
      } catch (error) {
        waiting.delete(checkout);
        reject(error);
      } finally {
        direct = undefined;
      }
    });
  }
  // Checked-out clients have a separate guard; idle errors must not crash a service.
  pool.on('error', () => {});
  const removals = new WeakMap<PoolClient, () => void>();
  pool.on('remove', (client: PoolClient) => {
    const removed = removals.get(client);
    removals.delete(client);
    removed?.();
  });

  return {
    async transaction<T>(
      tenantId: string,
      operation: (queries: TenantQueries) => Promise<T>,
      signal?: AbortSignal,
      trackCompletion?: TrackTransactionCompletion,
    ): Promise<T> {
      if (!UUID.test(tenantId)) throw new TenantDatabaseError('invalid_tenant');
      if (closed || signal?.aborted) throw new TenantDatabaseError('unavailable');
      const startedAt = performance.now();
      const observedAt = options.onIngressDatabaseEvent ? startedAt : 0;
      let checkoutReported = false;
      const reportCheckout =
        options.onIngressDatabaseEvent &&
        ((outcome: 'ok' | 'unavailable') => {
          if (checkoutReported) return;
          checkoutReported = true;
          observeIngressDatabase(
            options.onIngressDatabaseEvent,
            'tenant_checkout',
            outcome,
            observedAt,
          );
        });
      let client: PoolClient | undefined;
      let released = false;
      let broken = false;
      let stopped = false;
      let committedOk = false;
      let onError: (() => void) | undefined;
      let cleanup: (() => void) | undefined;
      let removal: Promise<void> | undefined;
      const outstandingWork = trackCompletion ? new Set<Promise<unknown>>() : undefined;
      const release = (discard: boolean) => {
        if (client && !released) {
          released = true;
          const destroy = discard || broken;
          if (trackCompletion && (destroy || closed)) {
            const releasedClient = client;
            // pg frees the pool slot before the driver's end callback fires.
            removal = new Promise<void>((resolve) => {
              removals.set(releasedClient, resolve);
            });
          }
          if (!destroy) cleanup?.();
          client.release(destroy);
        }
      };
      const abort = () => {
        stopped = true;
        release(true);
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let rejectStopped: ((error: TenantDatabaseError) => void) | undefined;
      const stop = () => {
        if (committedOk) return;
        abort();
        rejectStopped?.(new TenantDatabaseError('unavailable'));
      };
      const work = async (): Promise<T> => {
        try {
          // Keep setup tracked after checkout since the password file can still be closing.
          client = await connect(outstandingWork);
          if (!stopped) reportCheckout?.('ok');
        } catch {
          throw new TenantDatabaseError('unavailable');
        }
        onError = () => {
          broken = true;
        };
        cleanup = () => {
          if (onError) client?.removeListener('error', onError);
          if (cleanup) client?.removeListener('end', cleanup);
        };
        client.on('error', onError);
        client.once('end', cleanup);
        if (stopped) {
          // No SQL has been issued on this checked-out connection; return healthy
          // idle sessions to the pool instead of amplifying reconnect churn.
          release(false);
          throw new TenantDatabaseError('unavailable');
        }
        const queries: TenantQueries = {
          async query<R extends QueryResultRow>(
            sql: string,
            values?: unknown[],
          ): Promise<QueryResult<R>> {
            if (stopped || released || broken || !client)
              throw new TenantDatabaseError('unavailable');
            const pendingQuery = client.query<R>(sql, values);
            if (outstandingWork) {
              outstandingWork.add(pendingQuery);
              const settled = () => outstandingWork.delete(pendingQuery);
              void pendingQuery.then(settled, settled);
            }
            return pendingQuery;
          },
        };
        try {
          await queries.query('DISCARD ALL');
          await assertTenantRoleForCapability(queries, schema, capability);
          await queries.query('BEGIN ISOLATION LEVEL READ COMMITTED');
          // pg_temp must be explicit and last: when omitted PostgreSQL searches it
          // first for relations, which could shadow a tenant table.
          await queries.query(
            "SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)",
            [`pg_catalog, "${schema}", pg_temp`, tenantId],
          );
          const remainingBeforeStmt = Math.floor(deadlineMs - (performance.now() - startedAt));
          if (remainingBeforeStmt < 50) throw new TenantDatabaseError('unavailable');
          const statementTimeoutMs = Math.max(50, Math.min(4000, remainingBeforeStmt));
          await queries.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`);
          await queries.query(
            "SELECT set_config('synchronous_commit', CASE WHEN current_setting('synchronous_commit') = 'off' THEN 'local' ELSE current_setting('synchronous_commit') END, true)",
          );
          let operationActive = true;
          let pendingQueries = 0;
          const borrowed: TenantQueries = Object.freeze({
            query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
              if (!operationActive) return Promise.reject(new TenantDatabaseError('unavailable'));
              pendingQueries++;
              const pending = queries.query<R>(sql, values);
              pending.then(
                () => {
                  pendingQueries--;
                },
                () => {
                  pendingQueries--;
                },
              );
              return pending;
            },
          });
          let value: T;
          try {
            value = await operation(borrowed);
          } finally {
            operationActive = false;
          }
          const remainingBeforeCommit = deadlineMs - (performance.now() - startedAt);
          if (
            pendingQueries > 0 ||
            stopped ||
            released ||
            broken ||
            !client ||
            signal?.aborted ||
            remainingBeforeCommit <= 0
          ) {
            release(true);
            throw new TenantDatabaseError('unavailable');
          }
          // Enter bounded committing phase before sending COMMIT: disarm both the
          // pre-commit deadline timer and the external AbortSignal listener so an
          // in-flight WAL fsync is governed solely by the bounded commit-ack grace window.
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          signal?.removeEventListener('abort', stop);
          const commitTimeoutMs = Math.max(
            remainingBeforeCommit,
            Math.min(deadlineMs, TENANT_COMMIT_ACK_GRACE_MS),
          );
          timer = setTimeout(stop, commitTimeoutMs);
          const committed = await queries.query('COMMIT');
          // PostgreSQL responds ROLLBACK if a callback swallowed an error that
          // left the transaction aborted. Never acknowledge that as success.
          if (committed.command !== 'COMMIT') throw new TenantDatabaseError('unavailable');
          if (stopped) {
            release(true);
            throw new TenantDatabaseError('unavailable');
          }
          // PostgreSQL durably acknowledged COMMIT. Disarm the commit deadline so
          // post-commit session reset cannot turn a committed write into unavailable.
          committedOk = true;
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }

          // Reset the session before pool reuse; if reset fails, stalls, or the
          // caller aborted, discard the connection rather than risk session leakage.
          let resetOk = false;
          if (!broken && !released && client && !signal?.aborted) {
            let resetTimer: ReturnType<typeof setTimeout> | undefined;
            let onResetAbort: (() => void) | undefined;
            const postCommitReset = queries.query('DISCARD ALL').then(
              () => true,
              () => false,
            );
            try {
              resetOk = await Promise.race([
                postCommitReset,
                new Promise<false>((resolve) => {
                  onResetAbort = () => resolve(false);
                  resetTimer = setTimeout(
                    () => resolve(false),
                    TENANT_POST_COMMIT_RESET_TIMEOUT_MS,
                  );
                  resetTimer.unref();
                  signal?.addEventListener('abort', onResetAbort, { once: true });
                }),
              ]);
            } finally {
              if (resetTimer) clearTimeout(resetTimer);
              if (onResetAbort) signal?.removeEventListener('abort', onResetAbort);
            }
          }
          release(!resetOk);
          return value;
        } catch (error) {
          // Discard rather than risk leaking a tenant, changed role, or uncertain transaction.
          release(true);
          if (error instanceof TenantDatabaseError) throw error;
          throw new TenantDatabaseError('unavailable');
        }
      };
      let pending: Promise<T> | undefined;
      let finishTracking: (() => void) | undefined;
      try {
        if (trackCompletion) {
          const completion = new Promise<void>((resolve) => {
            finishTracking = resolve;
          });
          try {
            void Promise.resolve(trackCompletion(completion)).catch(() => {});
          } catch {
            throw new TenantDatabaseError('unavailable');
          }
        }
        const remaining = deadlineMs - (performance.now() - startedAt);
        if (closed || signal?.aborted || remaining <= 0) {
          throw new TenantDatabaseError('unavailable');
        }
        const stoppedResult = new Promise<never>((_, reject) => {
          rejectStopped = reject;
          timer = setTimeout(stop, remaining);
          signal?.addEventListener('abort', stop, { once: true });
        });
        pending = work();
        if (finishTracking) {
          const finish = finishTracking;
          finishTracking = undefined;
          // Checkout, outstanding queries and discarded session teardown can
          // continue after the deadline-bound result settles.
          const drained = async () => {
            await Promise.allSettled([...(outstandingWork ?? []), removal]);
            finish();
          };
          void pending.then(drained, drained);
        }
        const result = await Promise.race([pending, stoppedResult]);
        observeIngressDatabase(
          options.onIngressDatabaseEvent,
          'tenant_transaction',
          'ok',
          observedAt,
        );
        return result;
      } catch (error) {
        // A cancelled checkout remains queued in pg until it resolves or times out.
        // Without a separate completion promise the result owns the late release.
        if (!trackCompletion && stopped && !client) await pending?.catch(() => {});
        reportCheckout?.('unavailable');
        observeIngressDatabase(
          options.onIngressDatabaseEvent,
          'tenant_transaction',
          'unavailable',
          observedAt,
        );
        throw error;
      } finally {
        finishTracking?.();
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      }
    },
    async close() {
      closed = true;
      await pool.end();
    },
  };
}
