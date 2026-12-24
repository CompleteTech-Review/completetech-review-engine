import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { assertTenantRole, type TenantQueries } from './tenant-database.js';
import { verifyStoredCapture } from './stored-capture-verifier.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
const CONNECTION_TIMEOUT_MS = 1_000;
const QUERY_TIMEOUT_MS = 5_000;
const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;
export class AdmittedCaptureReaderError extends Error {
  constructor(readonly reason: 'invalid_input' | 'not_ready' | 'unavailable') {
    super(`Admitted capture ${reason}`);
    this.name = 'AdmittedCaptureReaderError';
  }
}
export interface AdmittedCaptureRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly expectedHeadSha: string;
}
export interface AdmittedCaptureRead {
  readonly binding: Readonly<{
    tenantId: string;
    runId: string;
    snapshotId: string;
    repositoryId: string;
    pullNumber: number;
    headSha: string;
    app: 'review';
    installationId: string;
    githubAppId: number;
    githubInstallationId: number;
    githubRepositoryId: number;
    owner: string;
    repo: string;
  }>;
  readonly capture: Readonly<{
    tenantId: string;
    runId: string;
    snapshotId: string;
    repositoryId: string;
    pullNumber: number;
    headSha: string;
    app: 'review';
    installationId: string;
    githubAppId: number;
    document: string;
    contentHash: string;
  }>;
}
export interface AdmittedCaptureReader {
  read(request: AdmittedCaptureRequest, signal?: AbortSignal): Promise<AdmittedCaptureRead>;
  close(): Promise<void>;
}
function plain(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AdmittedCaptureReaderError('invalid_input');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new AdmittedCaptureReaderError('invalid_input');
  const keys = Reflect.ownKeys(value);
  if (keys.length !== names.length || keys.some((k) => typeof k !== 'string' || !names.includes(k)))
    throw new AdmittedCaptureReaderError('invalid_input');
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of names) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !('value' in d) || !d.enumerable)
      throw new AdmittedCaptureReaderError('invalid_input');
    result[key] = d.value;
  }
  return result;
}
function positive(value: unknown): number {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value))
    throw new AdmittedCaptureReaderError('not_ready');
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new AdmittedCaptureReaderError('not_ready');
  return n;
}
interface Row extends QueryResultRow {
  snapshot_id: string;
  repository_id: string;
  installation_id: string;
  head_sha: string;
  pull_number: number;
  github_app_id: string;
  github_installation_id: string;
  github_repository_id: string;
  full_name: string;
  document: string;
  content_hash: string;
  consistent: boolean;
}
/** Fixed, non-queuing read capability. Tenant is independently authorized by server composition. */
export function openAdmittedCaptureReader(options: {
  readonly connectionString: string;
  readonly schema: string;
}): Promise<AdmittedCaptureReader> {
  return openCaptureReader(options, false);
}

/**
 * Trusted replay capability: terminal captures require a matching retained receipt
 * and context. The caller must verify the complete execution receipt before using
 * the replay result; this reader checks only its run/head/status/decision identity.
 */
export function openReplayAdmittedCaptureReader(options: {
  readonly connectionString: string;
  readonly schema: string;
}): Promise<AdmittedCaptureReader> {
  return openCaptureReader(options, true);
}

async function openCaptureReader(
  options: {
    readonly connectionString: string;
    readonly schema: string;
  },
  allowReplay: boolean,
): Promise<AdmittedCaptureReader> {
  let schema: string, connectionString: string;
  try {
    const config = plain(options, ['connectionString', 'schema']);
    if (
      typeof config.connectionString !== 'string' ||
      !config.connectionString ||
      config.connectionString.length > 8192 ||
      typeof config.schema !== 'string' ||
      !SCHEMA.test(config.schema)
    )
      throw 0;
    schema = config.schema;
    connectionString = config.connectionString;
  } catch {
    throw new AdmittedCaptureReaderError('invalid_input');
  }
  let pool: Pool | undefined;
  try {
    pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS });
    pool.on('error', () => {});
  } catch {
    if (pool) {
      try {
        await pool.end();
      } catch {
        await new Promise<void>(() => {});
      }
    }
    throw new AdmittedCaptureReaderError('unavailable');
  }
  const ownedPool = pool;
  let closing = false,
    active: Promise<AdmittedCaptureRead> | undefined,
    closeWork: Promise<void> | undefined,
    quarantined: PoolClient | undefined;
  const execute = async (
    request: AdmittedCaptureRequest,
    signal?: AbortSignal,
  ): Promise<AdmittedCaptureRead> => {
    let client: PoolClient | undefined,
      began = false,
      broken = false,
      finished = false,
      releaseAttempted = false,
      interrupted = false;
    let output: AdmittedCaptureRead | undefined,
      notReady = false;
    const onError = () => {
      broken = true;
    };
    const onEnd = () => {
      broken = true;
    };
    const query = async <R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: unknown[],
      querySignal: AbortSignal | undefined = signal,
    ): Promise<QueryResult<R>> => {
      querySignal?.throwIfAborted();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      const stopped = new Promise<never>((_, reject) => {
        const stop = () => {
          interrupted = true;
          reject(new Error('Database operation interrupted'));
        };
        onAbort = stop;
        querySignal?.addEventListener('abort', stop, { once: true });
        timer = setTimeout(stop, QUERY_TIMEOUT_MS);
      });
      try {
        return await Promise.race([
          values === undefined ? client!.query<R>(sql) : client!.query<R>(sql, values),
          stopped,
        ]);
      } finally {
        clearTimeout(timer);
        if (onAbort) querySignal?.removeEventListener('abort', onAbort);
      }
    };
    try {
      client = await ownedPool.connect();
      client.on('error', onError);
      client.on('end', onEnd);
      signal?.throwIfAborted();
      const initialReset = await query('DISCARD ALL');
      if (initialReset.command !== 'DISCARD') throw 0;
      const queries: TenantQueries = { query };
      await assertTenantRole(queries, schema);
      signal?.throwIfAborted();
      const begun = await query('BEGIN READ ONLY');
      if (begun.command !== 'BEGIN') throw 0;
      began = true;
      const searchPath = await query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
      if (searchPath.command !== 'SET') throw 0;
      const setting = await query<{ value: string }>(
        "SELECT set_config('app.tenant_id',$1,true) AS value",
        [request.tenantId],
      );
      if (setting.rows.length !== 1 || setting.rows[0]?.value !== request.tenantId) throw 0;
      signal?.throwIfAborted();
      const result = await query<Row>(
        `SELECT s.id::text AS snapshot_id,r.repository_id::text AS repository_id,
        s.capture_installation_id::text AS installation_id,r.head_sha,p.github_pr_number AS pull_number,
        s.capture_github_app_id::text AS github_app_id,i.github_installation_id::text AS github_installation_id,
        repo.github_repo_id::text AS github_repository_id,repo.full_name,
        CASE WHEN octet_length(s.capture_document)<=10485760 THEN s.capture_document ELSE NULL END AS document,
        CASE WHEN octet_length(s.capture_content_hash)=64 THEN s.capture_content_hash ELSE NULL END AS content_hash,
        CASE WHEN octet_length(s.capture_document)<=10485760 AND pg_input_is_valid(s.capture_document,'jsonb') THEN
          (s.capture_document::jsonb->'baseSha'=to_jsonb(s.base_sha) AND s.capture_document::jsonb->'mergeBaseSha'=to_jsonb(s.merge_base_sha)
            AND s.capture_document::jsonb->'diff'=to_jsonb(s.diff) AND s.capture_document::jsonb->'files'=s.files) ELSE false END AS consistent
        FROM "${schema}".review_runs r JOIN "${schema}".commit_snapshots s ON (s.id,s.tenant_id,s.repository_id,s.pull_request_id,s.head_sha)=(r.commit_snapshot_id,r.tenant_id,r.repository_id,r.pull_request_id,r.head_sha)
        JOIN "${schema}".pull_requests p ON (p.id,p.tenant_id,p.repository_id)=(r.pull_request_id,r.tenant_id,r.repository_id)
        JOIN "${schema}".repositories repo ON (repo.id,repo.tenant_id)=(r.repository_id,r.tenant_id)
        JOIN "${schema}".repository_installation_bindings b ON (b.tenant_id,b.repository_id,b.installation_id,b.app_namespace,b.github_app_id)=(s.tenant_id,s.repository_id,s.capture_installation_id,s.capture_app_namespace,s.capture_github_app_id)
        JOIN "${schema}".installations i ON (i.id,i.tenant_id,i.app_namespace,i.github_app_id)=(b.installation_id,b.tenant_id,b.app_namespace,b.github_app_id)
        WHERE r.tenant_id=$1 AND r.id=$2 AND r.head_sha=$3 AND
          ${
            allowReplay
              ? `(r.status IN ('admitted','queued') OR EXISTS (
            SELECT 1 FROM "${schema}".review_execution_evidence e
            JOIN "${schema}".shared_context_artifacts a ON (a.tenant_id,a.review_run_id,a.head_sha)=(e.tenant_id,e.review_run_id,e.head_sha)
            WHERE (e.tenant_id,e.review_run_id,e.head_sha)=(r.tenant_id,r.id,r.head_sha)
              AND r.decision=e.decision
              AND r.status=CASE e.execution_status WHEN 'timed_out' THEN 'failed' WHEN 'incomplete' THEN 'blocked' ELSE e.execution_status END
          ))`
              : "r.status IN ('admitted','queued')"
          } AND p.state='open'
          AND NOT repo.archived AND i.suspended_at IS NULL AND s.capture_app_namespace='review'
          AND s.capture_document IS NOT NULL AND octet_length(repo.full_name)<=201 LIMIT 2`,
        [request.tenantId, request.runId, request.expectedHeadSha],
      );
      signal?.throwIfAborted();
      if (result.rows.length !== 1) notReady = true;
      else {
        const row = result.rows[0]!;
        try {
          if (
            !UUID.test(row.snapshot_id) ||
            !UUID.test(row.repository_id) ||
            !UUID.test(row.installation_id) ||
            row.head_sha !== request.expectedHeadSha ||
            !Number.isSafeInteger(row.pull_number) ||
            row.pull_number < 1 ||
            !DIGEST.test(row.content_hash) ||
            row.consistent !== true ||
            typeof row.document !== 'string' ||
            row.document.length > 10485760 ||
            Buffer.byteLength(row.document) > 10485760 ||
            typeof row.full_name !== 'string'
          )
            throw 0;
          const parts = row.full_name.split('/');
          if (parts.length !== 2 || parts.some((x) => !SEGMENT.test(x) || x === '.' || x === '..'))
            throw 0;
          const owner = parts[0]!,
            repo = parts[1]!,
            githubAppId = positive(row.github_app_id),
            githubInstallationId = positive(row.github_installation_id),
            githubRepositoryId = positive(row.github_repository_id);
          verifyStoredCapture(
            row.document,
            row.content_hash,
            {
              app: 'review',
              installationId: githubInstallationId,
              repositoryId: githubRepositoryId,
              githubAppId,
              owner,
              repo,
            },
            {
              tenantId: request.tenantId,
              pullNumber: row.pull_number,
              expectedHeadSha: row.head_sha,
            },
          );
          const binding = Object.freeze({
            tenantId: request.tenantId,
            runId: request.runId,
            snapshotId: row.snapshot_id,
            repositoryId: row.repository_id,
            pullNumber: row.pull_number,
            headSha: row.head_sha,
            app: 'review' as const,
            installationId: row.installation_id,
            githubAppId,
            githubInstallationId,
            githubRepositoryId,
            owner,
            repo,
          });
          const capture = Object.freeze({
            tenantId: binding.tenantId,
            runId: binding.runId,
            snapshotId: binding.snapshotId,
            repositoryId: binding.repositoryId,
            pullNumber: binding.pullNumber,
            headSha: binding.headSha,
            app: binding.app,
            installationId: binding.installationId,
            githubAppId,
            document: row.document,
            contentHash: row.content_hash,
          });
          output = Object.freeze({ binding, capture });
        } catch {
          notReady = true;
        }
      }
      const committed = await query('COMMIT');
      if (committed.command !== 'COMMIT') throw 0;
      began = false;
      finished = true;
      const finalReset = await query('DISCARD ALL');
      if (finalReset.command !== 'DISCARD' || broken) throw 0;
      releaseAttempted = true;
      client.release();
      client.removeListener('error', onError);
      client.removeListener('end', onEnd);
      client = undefined;
      signal?.throwIfAborted();
      if (notReady || !output) throw new AdmittedCaptureReaderError('not_ready');
      return output;
    } catch (error) {
      if (client) {
        if (began && !finished && !interrupted && !signal?.aborted) {
          try {
            const rollback = await query('ROLLBACK', undefined, undefined);
            if (rollback.command !== 'ROLLBACK') broken = true;
          } catch {
            broken = true;
          }
        }
        if (releaseAttempted) {
          closing = true;
          quarantined = client;
        } else {
          try {
            releaseAttempted = true;
            client.release(true);
          } catch {
            closing = true;
            quarantined = client;
          }
        }
        // Keep the error listener on a discarded or quarantined client: its shutdown may still emit.
      }
      if (
        error instanceof AdmittedCaptureReaderError &&
        error.reason === 'not_ready' &&
        !client &&
        !broken
      )
        throw error;
      throw new AdmittedCaptureReaderError('unavailable');
    }
  };
  return {
    async read(provided, signal) {
      let request: AdmittedCaptureRequest;
      try {
        const v = plain(provided, ['tenantId', 'runId', 'expectedHeadSha']);
        if (
          typeof v.tenantId !== 'string' ||
          !UUID.test(v.tenantId) ||
          typeof v.runId !== 'string' ||
          !UUID.test(v.runId) ||
          typeof v.expectedHeadSha !== 'string' ||
          !SHA.test(v.expectedHeadSha)
        )
          throw 0;
        request = { tenantId: v.tenantId, runId: v.runId, expectedHeadSha: v.expectedHeadSha };
      } catch {
        throw new AdmittedCaptureReaderError('invalid_input');
      }
      if (closing || active || signal?.aborted) throw new AdmittedCaptureReaderError('unavailable');
      const work = execute(request, signal);
      active = work;
      try {
        return await work;
      } finally {
        active = undefined;
      }
    },
    close() {
      if (!closeWork) {
        closing = true;
        closeWork = (async () => {
          if (active) {
            try {
              await active;
            } catch {
              /* caller owns its result */
            }
          }
          if (quarantined) await new Promise<void>(() => {});
          try {
            await ownedPool.end();
          } catch {
            throw new AdmittedCaptureReaderError('unavailable');
          }
        })();
      }
      return closeWork;
    },
  };
}
