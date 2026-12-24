import { createHash } from 'node:crypto';
import { RepositoryPolicySchema, type RepositoryPolicy } from '@ctr/core';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';
import { verifyStoredCapture } from './stored-capture-verifier.js';

export interface ReviewConfigKey {
  readonly tenantId: string;
  readonly runId: string;
  readonly expectedHeadSha: string;
}
export interface ReviewConfigBinding {
  readonly configId: string;
  readonly blobSha: string;
  readonly configuration: RepositoryPolicy;
  readonly digest: string;
}
export interface ReviewConfigInspection {
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly bound: ReviewConfigBinding | null;
}
export interface ReviewConfigStore {
  inspect(key: ReviewConfigKey, signal?: AbortSignal): Promise<ReviewConfigInspection>;
  bind(
    key: ReviewConfigKey,
    value: {
      baseBranch: string;
      baseSha: string;
      repositoryId: string;
      snapshotId: string;
      blobSha: string;
      configuration: RepositoryPolicy;
    },
    signal?: AbortSignal,
  ): Promise<ReviewConfigInspection & { bound: ReviewConfigBinding }>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{40}$/;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function ownedKey(input: ReviewConfigKey): ReviewConfigKey {
  const key = { ...input };
  if (
    typeof key.tenantId !== 'string' ||
    typeof key.runId !== 'string' ||
    typeof key.expectedHeadSha !== 'string' ||
    !uuid.test(key.tenantId) ||
    !uuid.test(key.runId) ||
    !sha.test(key.expectedHeadSha)
  )
    throw new Error('Invalid review configuration key');
  return key;
}
function positive(value: string): number {
  const n = Number(value);
  if (!/^[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(n))
    throw new Error('Invalid capture identity');
  return n;
}
interface Row {
  snapshot_id: string;
  repository_id: string;
  base_sha: string;
  base_ref: string;
  status: string;
  document: string;
  content_hash: string;
  consistent: boolean;
  pull_number: number;
  installation_id: string;
  github_app_id: string;
  github_installation_id: string;
  github_repository_id: string;
  full_name: string;
  config_id: string | null;
  blob_sha: string | null;
  canonical_document: string | null;
  canonical_digest: string | null;
  config_branch: string | null;
  config_sha: string | null;
  evidence: boolean;
}
async function read(
  q: TenantQueries,
  key: ReviewConfigKey,
): Promise<ReviewConfigInspection & { status: string; evidence: boolean }> {
  const locked = await q.query(
    'SELECT id FROM review_runs WHERE tenant_id=$1 AND id=$2 AND head_sha=$3 FOR UPDATE',
    [key.tenantId, key.runId, key.expectedHeadSha],
  );
  if (locked.rowCount !== 1) throw new Error('Review run unavailable');
  const result = await q.query<Row>(
    `SELECT s.id::text AS snapshot_id,r.repository_id::text AS repository_id,s.base_sha,s.capture_base_ref AS base_ref,r.status,
    s.capture_document AS document,s.capture_content_hash AS content_hash,p.github_pr_number AS pull_number,
    s.capture_installation_id::text AS installation_id,s.capture_github_app_id::text AS github_app_id,
    i.github_installation_id::text AS github_installation_id,repo.github_repo_id::text AS github_repository_id,repo.full_name,
    CASE WHEN octet_length(s.capture_document)<=10485760 AND pg_input_is_valid(s.capture_document,'jsonb') THEN
      (s.capture_document::jsonb->'baseSha'=to_jsonb(s.base_sha) AND s.capture_document::jsonb->'mergeBaseSha'=to_jsonb(s.merge_base_sha)
      AND s.capture_document::jsonb->'diff'=to_jsonb(s.diff) AND s.capture_document::jsonb->'files'=s.files) ELSE false END AS consistent,
    c.id::text AS config_id,c.source_blob_sha AS blob_sha,c.canonical_document,c.canonical_digest,c.source_branch AS config_branch,c.source_sha AS config_sha,
    EXISTS(SELECT 1 FROM review_execution_evidence e WHERE e.tenant_id=r.tenant_id AND e.review_run_id=r.id) AS evidence
    FROM review_runs r JOIN commit_snapshots s ON (s.id,s.tenant_id,s.repository_id,s.pull_request_id,s.head_sha)=(r.commit_snapshot_id,r.tenant_id,r.repository_id,r.pull_request_id,r.head_sha)
    JOIN pull_requests p ON (p.id,p.tenant_id,p.repository_id)=(r.pull_request_id,r.tenant_id,r.repository_id)
    JOIN repositories repo ON (repo.id,repo.tenant_id)=(r.repository_id,r.tenant_id)
    JOIN repository_installation_bindings b ON (b.tenant_id,b.repository_id,b.installation_id,b.app_namespace,b.github_app_id)=(s.tenant_id,s.repository_id,s.capture_installation_id,s.capture_app_namespace,s.capture_github_app_id)
    JOIN installations i ON (i.id,i.tenant_id,i.app_namespace,i.github_app_id)=(b.installation_id,b.tenant_id,b.app_namespace,b.github_app_id)
    LEFT JOIN repository_config_snapshots c ON (c.id,c.tenant_id,c.repository_id)=(r.repository_config_snapshot_id,r.tenant_id,r.repository_id)
    WHERE r.tenant_id=$1 AND r.id=$2 AND r.head_sha=$3 AND s.capture_app_namespace='review'
      AND p.state='open' AND NOT repo.archived AND i.suspended_at IS NULL
      AND (r.repository_config_snapshot_id IS NULL OR c.id IS NOT NULL)
    `,
    [key.tenantId, key.runId, key.expectedHeadSha],
  );
  const row = result.rows[0];
  if (
    result.rows.length !== 1 ||
    !row ||
    !uuid.test(row.snapshot_id) ||
    !uuid.test(row.repository_id) ||
    !uuid.test(row.installation_id) ||
    !sha.test(row.base_sha) ||
    typeof row.base_ref !== 'string' ||
    !row.base_ref ||
    row.consistent !== true ||
    !Number.isSafeInteger(row.pull_number) ||
    row.pull_number < 1 ||
    typeof row.full_name !== 'string'
  )
    throw new Error('Review configuration capture unavailable');
  const parts = row.full_name.split('/');
  if (
    parts.length !== 2 ||
    parts.some((x) => !/^[A-Za-z0-9_.-]{1,100}$/.test(x) || x === '.' || x === '..')
  )
    throw new Error('Invalid capture identity');
  verifyStoredCapture(
    row.document,
    row.content_hash,
    {
      app: 'review',
      installationId: positive(row.github_installation_id),
      repositoryId: positive(row.github_repository_id),
      githubAppId: positive(row.github_app_id),
      owner: parts[0]!,
      repo: parts[1]!,
    },
    { tenantId: key.tenantId, pullNumber: row.pull_number, expectedHeadSha: key.expectedHeadSha },
  );
  let bound: ReviewConfigBinding | null = null;
  if (row.config_id !== null) {
    if (
      !row.blob_sha ||
      !sha.test(row.blob_sha) ||
      !row.canonical_document ||
      !row.canonical_digest ||
      row.config_branch !== row.base_ref ||
      row.config_sha !== row.base_sha ||
      hash(row.canonical_document) !== row.canonical_digest
    )
      throw new Error('Invalid bound configuration');
    const configuration = RepositoryPolicySchema.parse(JSON.parse(row.canonical_document));
    if (JSON.stringify(configuration) !== row.canonical_document)
      throw new Error('Noncanonical bound configuration');
    bound = {
      configId: row.config_id,
      blobSha: row.blob_sha,
      configuration,
      digest: row.canonical_digest,
    };
  }
  return {
    baseBranch: row.base_ref,
    baseSha: row.base_sha,
    repositoryId: row.repository_id,
    snapshotId: row.snapshot_id,
    bound,
    status: row.status,
    evidence: row.evidence,
  };
}
function publicResult(row: Awaited<ReturnType<typeof read>>): ReviewConfigInspection {
  return {
    baseBranch: row.baseBranch,
    baseSha: row.baseSha,
    repositoryId: row.repositoryId,
    snapshotId: row.snapshotId,
    bound: row.bound,
  };
}
/** Trusted server capability. The tenant key must come from server-side authorization. */
export function openReviewConfigStore(database: TenantDatabase): ReviewConfigStore {
  return {
    async inspect(input, signal) {
      const key = ownedKey(input);
      return database.transaction(
        key.tenantId,
        async (q) => publicResult(await read(q, key)),
        signal,
      );
    },
    async bind(input, supplied, signal) {
      const key = ownedKey(input);
      const value = { ...supplied };
      if (!value || typeof value.blobSha !== 'string' || !sha.test(value.blobSha))
        throw new Error('Invalid configuration blob');
      const parsed = RepositoryPolicySchema.safeParse(value.configuration);
      if (!parsed.success) throw new Error('Invalid repository configuration');
      const configuration = parsed.data;
      const document = JSON.stringify(configuration);
      if (Buffer.byteLength(document) > 1048576) throw new Error('Configuration too large');
      const binding = { blobSha: value.blobSha, configuration, digest: hash(document) };
      return database.transaction(
        key.tenantId,
        async (q) => {
          const row = await read(q, key);
          if (
            row.baseBranch !== value.baseBranch ||
            row.baseSha !== value.baseSha ||
            row.repositoryId !== value.repositoryId ||
            row.snapshotId !== value.snapshotId
          )
            throw new Error('Review configuration base changed');
          if (row.bound) {
            if (
              row.bound.blobSha !== binding.blobSha ||
              row.bound.digest !== binding.digest ||
              JSON.stringify(row.bound.configuration) !== document
            )
              throw new Error('Configuration already bound');
            return { ...publicResult(row), bound: row.bound };
          }
          if (!['admitted', 'queued'].includes(row.status) || row.evidence)
            throw new Error('Review execution already started');
          const inserted = await q.query<{ id: string }>(
            `INSERT INTO repository_config_snapshots
          (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
          VALUES ($1,$2,$3,$4,$5::text::jsonb,$6,$5::text,$7) ON CONFLICT (tenant_id,repository_id,source_branch,source_sha) DO NOTHING RETURNING id::text`,
            [
              key.tenantId,
              row.repositoryId,
              row.baseBranch,
              row.baseSha,
              document,
              binding.blobSha,
              binding.digest,
            ],
          );
          const existing =
            inserted.rows[0] ??
            (
              await q.query<{ id: string }>(
                `SELECT id::text FROM repository_config_snapshots
          WHERE tenant_id=$1 AND repository_id=$2 AND source_branch=$3 AND source_sha=$4
            AND source_blob_sha=$5 AND canonical_document=$6 AND canonical_digest=$7`,
                [
                  key.tenantId,
                  row.repositoryId,
                  row.baseBranch,
                  row.baseSha,
                  binding.blobSha,
                  document,
                  binding.digest,
                ],
              )
            ).rows[0];
          if (!existing) throw new Error('Configuration snapshot conflict');
          const updated = await q.query(
            `UPDATE review_runs SET repository_config_snapshot_id=$1 WHERE tenant_id=$2 AND id=$3 AND head_sha=$4 AND repository_config_snapshot_id IS NULL AND status IN ('admitted','queued')`,
            [existing.id, key.tenantId, key.runId, key.expectedHeadSha],
          );
          if (updated.rowCount !== 1) throw new Error('Configuration binding conflict');
          return { ...publicResult(row), bound: { ...binding, configId: existing.id } };
        },
        signal,
      );
    },
  };
}
