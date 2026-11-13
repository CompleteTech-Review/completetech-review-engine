import { createHash, randomUUID } from 'node:crypto';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const TERMINAL = new Set(['published', 'failed', 'stale', 'cancelled']);
const LEASE_MS = 120_000;
export const MAX_RETRY_DELAY_MS = 1_000_000_000;
export type CheckPublicationPhase =
  'prepared' | 'sending' | 'uncertain' | 'published' | 'failed' | 'stale' | 'cancelled';
export interface CheckPublicationBinding {
  readonly app: 'review';
  readonly appId: number;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly owner: string;
  readonly repo: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
}
export interface CheckPublication {
  readonly publicationId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly binding: CheckPublicationBinding;
  readonly payload: unknown;
  readonly externalId: string;
  readonly phase: CheckPublicationPhase;
  readonly remoteId: number | null;
  readonly remoteUrl: string | null;
}
export interface CheckClaim extends CheckPublication {
  readonly leaseOwner: string;
  /** PostgreSQL bigint; never round through a JavaScript number. */
  readonly epoch: string;
  readonly permitsCreate: boolean;
  readonly authorityValid: boolean;
}
export type CheckPublicationResult =
  | { readonly kind: 'published'; readonly remoteId: number; readonly remoteUrl: string }
  | { readonly kind: 'uncertain'; readonly retryAfterMs?: number }
  | { readonly kind: 'failed' | 'stale' | 'cancelled' }
  | { readonly kind: 'rate_limited' | 'not_sent'; readonly retryAfterMs: number };
/**
 * Pre-transaction input validation may expose `invalid_input`. Guards raised
 * inside checked tenant transactions are deliberately sanitized by the database
 * boundary to TenantDatabaseError('unavailable'); callers must not distinguish
 * missing/cross-tenant records, conflicts or lease loss from those exceptions.
 */
export class CheckPublicationStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'missing_intent' | 'conflict' | 'lease_lost') {
    super(`Check publication ${reason}`);
    this.name = 'CheckPublicationStoreError';
  }
}
interface Row extends Record<string, unknown> {
  tenant_id: string;
  publication_id: string;
  review_run_id: string;
  binding: CheckPublicationBinding;
  payload: unknown;
  external_id: string;
  phase: CheckPublicationPhase;
  remote_id: string | null;
  remote_url: string | null;
  lease_owner: string | null;
  lease_epoch: string;
  eligible: boolean;
  lease_active: boolean;
  lease_can_create: boolean;
}
interface Source extends Record<string, unknown> {
  review_run_id: string;
  repository_id: string;
  pull_request_id: string;
  head_sha: string;
  evidence_digest: string;
  publication: Record<string, unknown>;
  full_name: string;
  github_app_id: string;
  github_installation_id: string;
  github_repo_id: string;
  github_pr_number: number;
}
function identifier(value: string): void {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new CheckPublicationStoreError('invalid_input');
}
function numeric(value: string | number): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new CheckPublicationStoreError('conflict');
  return number;
}
function details(value: string): void {
  if (typeof value !== 'string') throw new CheckPublicationStoreError('invalid_input');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CheckPublicationStoreError('invalid_input');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || value.length > 2048)
    throw new CheckPublicationStoreError('invalid_input');
}
function publication(row: Row): CheckPublication {
  return Object.freeze({
    publicationId: row.publication_id,
    tenantId: row.tenant_id,
    runId: row.review_run_id,
    binding: Object.freeze({ ...row.binding }),
    payload: row.payload,
    externalId: row.external_id,
    phase: row.phase,
    remoteId: row.remote_id === null ? null : numeric(row.remote_id),
    remoteUrl: row.remote_url,
  });
}
async function load(q: TenantQueries, publicationId: string, locked = false): Promise<Row> {
  const result = await q.query<Row>(
    `SELECT *, (next_attempt_at <= clock_timestamp() AND
    (lease_until IS NULL OR lease_until <= clock_timestamp())) AS eligible,
    COALESCE(lease_until > clock_timestamp(),false) AS lease_active
    FROM check_publication_dispatch WHERE publication_id=$1 ${locked ? 'FOR UPDATE' : ''}`,
    [publicationId],
  );
  if (!result.rows[0]) throw new CheckPublicationStoreError('missing_intent');
  return result.rows[0];
}
// Re-read operator-provisioned routing, never the legacy primary installation FK.
async function source(q: TenantQueries, runId: string): Promise<Source> {
  const result = await q.query<Source>(
    `SELECT r.id AS review_run_id,r.repository_id,r.pull_request_id,r.head_sha,
    e.evidence_digest,e.outcome->'publication' AS publication,repo.full_name,repo.github_repo_id,
    i.github_app_id,i.github_installation_id,pr.github_pr_number
    FROM review_runs r JOIN review_execution_evidence e ON e.tenant_id=r.tenant_id AND e.review_run_id=r.id
    JOIN repositories repo ON repo.tenant_id=r.tenant_id AND repo.id=r.repository_id
    JOIN pull_requests pr ON pr.tenant_id=r.tenant_id AND pr.id=r.pull_request_id AND pr.repository_id=repo.id
    JOIN repository_installation_bindings b ON b.tenant_id=repo.tenant_id AND b.repository_id=repo.id AND b.app_namespace='review'
    JOIN installations i ON i.tenant_id=b.tenant_id AND i.id=b.installation_id
      AND i.app_namespace=b.app_namespace AND i.github_app_id=b.github_app_id
    WHERE r.id=$1 AND r.status='completed' AND e.execution_status='completed' AND e.head_sha=r.head_sha
      AND NOT repo.archived AND i.suspended_at IS NULL AND pr.state='open'
    FOR SHARE OF r,e,repo,pr,b,i`,
    [runId],
  );
  const row = result.rows[0];
  if (
    !row ||
    !row.publication ||
    typeof row.publication !== 'object' ||
    Array.isArray(row.publication)
  )
    throw new CheckPublicationStoreError('missing_intent');
  return row;
}
function sourceIntent(row: Source, tenantId: string, detailsUrl: string) {
  const parts = row.full_name.split('/');
  if (
    parts.length !== 2 ||
    parts.some((part) => !/^[A-Za-z0-9_.-]{1,100}$/.test(part)) ||
    !/^[a-f0-9]{40}$/.test(row.head_sha)
  )
    throw new CheckPublicationStoreError('conflict');
  const binding: CheckPublicationBinding = {
    app: 'review',
    appId: numeric(row.github_app_id),
    installationId: numeric(row.github_installation_id),
    repositoryId: numeric(row.github_repo_id),
    owner: parts[0]!,
    repo: parts[1]!,
    pullRequestNumber: numeric(row.github_pr_number),
    headSha: row.head_sha,
  };
  const externalId = `ctr-check:${row.review_run_id}:${binding.appId}`;
  const composerRunId = createHash('sha256')
    .update(
      [tenantId, row.full_name.toLowerCase(), binding.pullRequestNumber, row.head_sha].join(':'),
    )
    .digest('hex')
    .slice(0, 32);
  const check = row.publication['check'];
  if (!check || typeof check !== 'object' || Array.isArray(check))
    throw new CheckPublicationStoreError('conflict');
  const fields = check as Record<string, unknown>;
  const summary = row.publication['summary'] as Record<string, unknown> | undefined;
  if (
    row.publication['dryRun'] !== true ||
    !Array.isArray(row.publication['writes']) ||
    row.publication['writes'].length !== 0 ||
    row.publication['repository'] !== row.full_name ||
    row.publication['pullRequestNumber'] !== binding.pullRequestNumber ||
    !summary ||
    summary['runId'] !== composerRunId ||
    summary['headSha'] !== row.head_sha ||
    summary['checkConclusion'] !== fields['conclusion'] ||
    row.publication['runId'] !== composerRunId ||
    row.publication['headSha'] !== row.head_sha ||
    fields['head_sha'] !== row.head_sha ||
    fields['status'] !== 'completed' ||
    fields['name'] !== 'CompleteTech Review'
  )
    throw new CheckPublicationStoreError('conflict');
  return {
    binding,
    payload: { ...fields, details_url: detailsUrl, external_id: externalId },
    externalId,
    tenantId,
    runId: row.review_run_id,
  };
}
// JSON values originate from PostgreSQL, not caller-controlled getters/toJSON hooks.
function same(a: unknown, b: unknown): boolean {
  function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, canonical(v)]),
      );
    return value;
  }
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

export function createCheckPublicationStore(database: TenantDatabase) {
  return {
    async prepare(options: {
      tenantId: string;
      runId: string;
      detailsUrl: string;
      signal?: AbortSignal;
    }): Promise<CheckPublication> {
      identifier(options.tenantId);
      identifier(options.runId);
      details(options.detailsUrl);
      return database.transaction(
        options.tenantId,
        async (q) => {
          const prior = await q.query<Row>(
            'SELECT * FROM check_publication_dispatch WHERE review_run_id=$1',
            [options.runId],
          );
          if (prior.rows[0]) {
            if (
              (prior.rows[0].payload as Record<string, unknown>)['details_url'] !==
              options.detailsUrl
            )
              throw new CheckPublicationStoreError('conflict');
            return publication(prior.rows[0]);
          }
          const row = await source(q, options.runId);
          const intent = sourceIntent(row, options.tenantId, options.detailsUrl);
          const inserted = await q.query<{ id: string }>(
            `INSERT INTO github_publications
          (tenant_id,review_run_id,repository_id,pull_request_id,head_sha,kind,payload,idempotency_key)
          VALUES ($1,$2,$3,$4,$5,'check_run',$6,$7) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
            [
              options.tenantId,
              options.runId,
              row.repository_id,
              row.pull_request_id,
              row.head_sha,
              JSON.stringify(intent.payload),
              intent.externalId,
            ],
          );
          let id = inserted.rows[0]?.id;
          if (!id) {
            const existing = await q.query<{ id: string; payload: unknown; review_run_id: string }>(
              `SELECT id,payload,review_run_id FROM github_publications WHERE idempotency_key=$1 FOR UPDATE`,
              [intent.externalId],
            );
            if (
              !existing.rows[0] ||
              existing.rows[0].review_run_id !== options.runId ||
              !same(existing.rows[0].payload, intent.payload)
            )
              throw new CheckPublicationStoreError('conflict');
            id = existing.rows[0].id;
          }
          await q.query(
            `INSERT INTO check_publication_dispatch(tenant_id,publication_id,review_run_id,evidence_digest,binding,payload,external_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,publication_id) DO NOTHING`,
            [
              options.tenantId,
              id,
              options.runId,
              row.evidence_digest,
              JSON.stringify(intent.binding),
              JSON.stringify(intent.payload),
              intent.externalId,
            ],
          );
          const stored = await load(q, id);
          if (
            !same(stored.binding, intent.binding) ||
            !same(stored.payload, intent.payload) ||
            stored['evidence_digest'] !== row.evidence_digest
          )
            throw new CheckPublicationStoreError('conflict');
          return publication(stored);
        },
        options.signal,
      );
    },
    async read(options: {
      tenantId: string;
      publicationId: string;
      signal?: AbortSignal;
    }): Promise<CheckPublication> {
      identifier(options.tenantId);
      identifier(options.publicationId);
      return database.transaction(
        options.tenantId,
        async (q) => publication(await load(q, options.publicationId)),
        options.signal,
      );
    },
    /** Stop future dispatch without implying any accepted remote check was undone. */
    async abandon(options: {
      tenantId: string;
      publicationId: string;
      signal?: AbortSignal;
    }): Promise<CheckPublication> {
      identifier(options.tenantId);
      identifier(options.publicationId);
      return database.transaction(
        options.tenantId,
        async (q) => {
          const row = await load(q, options.publicationId, true);
          if (TERMINAL.has(row.phase) || row.lease_active) return publication(row);
          const cancelled = await q.query<Row>(
            `UPDATE check_publication_dispatch
          SET phase='cancelled',lease_owner=NULL,lease_until=NULL,lease_can_create=false,
            lease_epoch=lease_epoch+1,updated_at=clock_timestamp()
          WHERE publication_id=$1 AND lease_epoch < 9223372036854775807 RETURNING *`,
            [options.publicationId],
          );
          if (!cancelled.rows[0]) throw new CheckPublicationStoreError('lease_lost');
          await q.query(
            `UPDATE github_publications SET state='failed',updated_at=clock_timestamp() WHERE id=$1`,
            [options.publicationId],
          );
          return publication(cancelled.rows[0]);
        },
        options.signal,
      );
    },
    async claim(options: {
      tenantId: string;
      publicationId: string;
      signal?: AbortSignal;
    }): Promise<CheckClaim | null> {
      identifier(options.tenantId);
      identifier(options.publicationId);
      return database.transaction(
        options.tenantId,
        async (q) => {
          const row = await load(q, options.publicationId, true);
          if (TERMINAL.has(row.phase) || !row.eligible) return null;
          let authorityValid = false;
          try {
            const current = sourceIntent(
              await source(q, row.review_run_id),
              options.tenantId,
              (row.payload as Record<string, unknown>)['details_url'] as string,
            );
            authorityValid =
              same(row.binding, current.binding) && same(row.payload, current.payload);
          } catch (error) {
            if (!(error instanceof CheckPublicationStoreError)) throw error;
          }
          const permitsCreate = row.phase === 'prepared';
          const owner = randomUUID();
          const result = await q.query<Row>(
            `UPDATE check_publication_dispatch SET phase=CASE WHEN phase='prepared' THEN 'sending' ELSE phase END,
          lease_owner=$2,lease_can_create=(phase='prepared'),lease_epoch=lease_epoch+1,lease_until=clock_timestamp()+$3::double precision*interval '1 millisecond',updated_at=clock_timestamp()
          WHERE publication_id=$1 AND lease_epoch < 9223372036854775807 RETURNING *,true AS eligible`,
            [options.publicationId, owner, LEASE_MS],
          );
          if (!result.rows[0]) throw new CheckPublicationStoreError('lease_lost');
          return Object.freeze({
            ...publication(result.rows[0]),
            leaseOwner: owner,
            epoch: result.rows[0].lease_epoch,
            permitsCreate,
            authorityValid,
          });
        },
        options.signal,
      );
    },
    async finish(
      claim: CheckClaim,
      result: CheckPublicationResult,
      signal?: AbortSignal,
    ): Promise<void> {
      identifier(claim.tenantId);
      identifier(claim.publicationId);
      identifier(claim.leaseOwner);
      if (
        !/^[0-9]{1,19}$/.test(claim.epoch) ||
        ![
          'published',
          'uncertain',
          'failed',
          'stale',
          'cancelled',
          'rate_limited',
          'not_sent',
        ].includes(result.kind)
      )
        throw new CheckPublicationStoreError('invalid_input');
      if (result.kind === 'published') {
        numeric(result.remoteId);
        details(result.remoteUrl);
      }
      if (
        'retryAfterMs' in result &&
        result.retryAfterMs !== undefined &&
        (!Number.isSafeInteger(result.retryAfterMs) ||
          result.retryAfterMs < 1000 ||
          result.retryAfterMs > MAX_RETRY_DELAY_MS)
      )
        throw new CheckPublicationStoreError('invalid_input');
      await database.transaction(
        claim.tenantId,
        async (q) => {
          const phase =
            result.kind === 'rate_limited' || result.kind === 'not_sent'
              ? claim.permitsCreate
                ? 'prepared'
                : 'uncertain'
              : result.kind;
          const remoteId = result.kind === 'published' ? result.remoteId : null;
          const remoteUrl = result.kind === 'published' ? result.remoteUrl : null;
          const retry = 'retryAfterMs' in result ? (result.retryAfterMs ?? 0) : 0;
          const updated = await q.query<Row>(
            `UPDATE check_publication_dispatch SET phase=$4,lease_owner=NULL,lease_until=NULL,lease_can_create=false,
          next_attempt_at=clock_timestamp()+$5::double precision*interval '1 millisecond',remote_id=$6,remote_url=$7,
          published_at=CASE WHEN $4='published' THEN clock_timestamp() ELSE NULL END,updated_at=clock_timestamp()
          WHERE publication_id=$1 AND lease_owner=$2 AND lease_epoch=$3::bigint AND lease_until>clock_timestamp()
          AND phase IN ('sending','uncertain') AND lease_can_create=$8 RETURNING *,true AS eligible`,
            [
              claim.publicationId,
              claim.leaseOwner,
              claim.epoch,
              phase,
              retry,
              remoteId,
              remoteUrl,
              claim.permitsCreate,
            ],
          );
          const row = updated.rows[0];
          if (!row) throw new CheckPublicationStoreError('lease_lost');
          if (result.kind === 'published') {
            const published = await q.query(
              `UPDATE github_publications SET state='published',external_id=$2,url=$3,published_at=clock_timestamp(),updated_at=clock_timestamp()
              WHERE id=$1 AND review_run_id=$4 AND head_sha=$5 AND kind='check_run' AND payload=$6::jsonb RETURNING id`,
              [
                claim.publicationId,
                String(remoteId),
                remoteUrl,
                row.review_run_id,
                row.binding.headSha,
                JSON.stringify(row.payload),
              ],
            );
            if (!published.rows[0]) throw new CheckPublicationStoreError('conflict');
            const payload = row.payload as Record<string, unknown>;
            const check = await q.query(
              `INSERT INTO review_checks(tenant_id,review_run_id,publication_id,name,head_sha,status,conclusion,output,external_check_id,details_url,started_at,completed_at)
            VALUES ($1,$2,$3,$4,$5,'completed',$6,$7,$8,$9,clock_timestamp(),clock_timestamp())
            ON CONFLICT (tenant_id,review_run_id,name) DO UPDATE SET publication_id=EXCLUDED.publication_id,status='completed',conclusion=EXCLUDED.conclusion,output=EXCLUDED.output,
              external_check_id=EXCLUDED.external_check_id,details_url=EXCLUDED.details_url,started_at=COALESCE(review_checks.started_at,EXCLUDED.started_at),completed_at=EXCLUDED.completed_at,updated_at=clock_timestamp()
            WHERE (review_checks.publication_id IS NULL AND review_checks.external_check_id IS NULL)
              OR (review_checks.publication_id=EXCLUDED.publication_id AND (review_checks.external_check_id IS NULL OR review_checks.external_check_id=EXCLUDED.external_check_id)) RETURNING id`,
              [
                claim.tenantId,
                row.review_run_id,
                claim.publicationId,
                payload['name'],
                row.binding.headSha,
                payload['conclusion'],
                JSON.stringify(payload['output']),
                String(remoteId),
                payload['details_url'],
              ],
            );
            if (!check.rows[0]) throw new CheckPublicationStoreError('conflict');
          } else if (['failed', 'stale', 'cancelled'].includes(result.kind)) {
            await q.query(
              `UPDATE github_publications SET state='failed',updated_at=clock_timestamp() WHERE id=$1`,
              [claim.publicationId],
            );
          }
        },
        signal,
      );
    },
  };
}
