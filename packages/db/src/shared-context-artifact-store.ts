import { createHash, randomUUID } from 'node:crypto';
import type { TenantDatabase } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const DOMAIN = 'ctr-shared-pr-context-v1\n';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_CIPHERTEXT = 6 * 1024 * 1024;

export interface SharedContextEnvelopeBinding {
  tenantId: string;
  reviewRunId: string;
  headSha: string;
  artifactId: string;
  plaintextDigest: string;
  expiresAt: string;
}
/** Trusted authenticated encryption, e.g. @ctr/evidence sealEnvelope/openEnvelope. */
export interface SharedContextEnvelope {
  seal(plaintext: Uint8Array, binding: SharedContextEnvelopeBinding): Promise<Uint8Array>;
  open(ciphertext: Uint8Array, binding: SharedContextEnvelopeBinding): Promise<Uint8Array>;
}
export interface SharedContextArtifact {
  readonly formatVersion: 1;
  readonly encodedContext: string;
  readonly contextHash: string;
  readonly byteLength: number;
}
export class SharedContextStoreError extends Error {
  constructor() {
    super('Shared context store unavailable');
    this.name = 'SharedContextStoreError';
  }
}
interface StoredRow {
  head_sha: string;
  context_snapshot_id: string;
  content_hash: string;
  byte_length: number;
  expires_at: Date;
  ciphertext: Buffer;
}
function assertUnexpired(cutoff: number): void {
  if (!Number.isFinite(cutoff) || Date.now() >= cutoff) throw new SharedContextStoreError();
}
function validate(
  value: SharedContextArtifact,
  tenantId: string,
  runId: string,
): { head: string; captureHash: string; binding: Record<string, unknown> } {
  if (
    !value ||
    value.formatVersion !== 1 ||
    typeof value.encodedContext !== 'string' ||
    !value.encodedContext.startsWith(DOMAIN) ||
    /[\uD800-\uDFFF]/u.test(value.encodedContext) ||
    !Number.isInteger(value.byteLength) ||
    value.byteLength < 1 ||
    value.byteLength > MAX_BYTES ||
    Buffer.byteLength(value.encodedContext, 'utf8') !== value.byteLength ||
    typeof value.contextHash !== 'string' ||
    !DIGEST.test(value.contextHash) ||
    createHash('sha256').update(value.encodedContext, 'utf8').digest('hex') !== value.contextHash
  )
    throw new SharedContextStoreError();
  const body: unknown = JSON.parse(value.encodedContext.slice(DOMAIN.length));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SharedContextStoreError();
  const b = body as {
    formatVersion?: unknown;
    binding?: Record<string, unknown>;
    captureContentHash?: unknown;
  };
  if (
    b.formatVersion !== 1 ||
    !b.binding ||
    b.binding.tenantId !== tenantId ||
    b.binding.runId !== runId ||
    typeof b.binding.headSha !== 'string' ||
    !SHA.test(b.binding.headSha) ||
    typeof b.captureContentHash !== 'string' ||
    !DIGEST.test(b.captureContentHash)
  )
    throw new SharedContextStoreError();
  return { head: b.binding.headSha, captureHash: b.captureContentHash, binding: b.binding };
}
/** Codec and tenant ID must come from trusted server composition, never caller claims. */
export function createSharedContextArtifactRepository(
  database: TenantDatabase,
  codec: SharedContextEnvelope,
  expiresAt: string,
) {
  if (
    !database ||
    !codec ||
    typeof codec.seal !== 'function' ||
    typeof codec.open !== 'function' ||
    typeof expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    new Date(expiresAt).toISOString() !== expiresAt ||
    Date.parse(expiresAt) <= Date.now()
  )
    throw new SharedContextStoreError();
  return Object.freeze({
    async getOrCreate(
      key: Readonly<{ tenantId: string; runId: string }>,
      create: () => Promise<SharedContextArtifact>,
      signal?: AbortSignal,
    ): Promise<SharedContextArtifact> {
      if (!key || !UUID.test(key.tenantId) || !UUID.test(key.runId) || typeof create !== 'function')
        throw new SharedContextStoreError();
      const { tenantId, runId } = key;
      let callbackFailure: unknown;
      try {
        signal?.throwIfAborted();
        const result = await database.transaction(
          tenantId,
          async (q) => {
            // Advisory lock is transaction-scoped, including the absent-key path.
            await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
              `ctr-shared-context:${tenantId}:${runId}`,
            ]);
            const found = await q.query<StoredRow>(
              `SELECT head_sha,context_snapshot_id::text,content_hash,byte_length,expires_at,ciphertext FROM shared_context_artifacts WHERE tenant_id=$1 AND review_run_id=$2`,
              [tenantId, runId],
            );
            signal?.throwIfAborted();
            if (found.rows.length > 1) throw new SharedContextStoreError();
            const row = found.rows[0];
            if (row) {
              if (
                !Buffer.isBuffer(row.ciphertext) ||
                row.ciphertext.length < 1 ||
                row.ciphertext.length > MAX_CIPHERTEXT ||
                !(row.expires_at instanceof Date)
              )
                throw new SharedContextStoreError();
              const cutoff = row.expires_at.getTime();
              assertUnexpired(cutoff);
              const binding = {
                tenantId,
                reviewRunId: runId,
                headSha: row.head_sha,
                artifactId: row.context_snapshot_id,
                plaintextDigest: row.content_hash,
                expiresAt: row.expires_at.toISOString(),
              };
              const opened = await codec.open(row.ciphertext, binding);
              signal?.throwIfAborted();
              assertUnexpired(cutoff);
              if (
                !(opened instanceof Uint8Array) ||
                opened.byteLength < 1 ||
                opened.byteLength > MAX_BYTES
              )
                throw new SharedContextStoreError();
              const decoded = new TextDecoder('utf-8', { fatal: true }).decode(opened);
              const artifact = Object.freeze({
                formatVersion: 1 as const,
                encodedContext: decoded,
                contextHash: row.content_hash,
                byteLength: row.byte_length,
              });
              if (validate(artifact, tenantId, runId).head !== row.head_sha)
                throw new SharedContextStoreError();
              return { artifact, cutoff };
            }
            const cutoff = Date.parse(expiresAt);
            assertUnexpired(cutoff);
            let artifact: SharedContextArtifact;
            try {
              artifact = await create();
            } catch (error) {
              callbackFailure = error;
              throw error;
            }
            signal?.throwIfAborted();
            const checked = validate(artifact, tenantId, runId);
            assertUnexpired(cutoff);
            // Exact capture/run provenance is rechecked inside the transaction.
            const run = await q.query<{ id: string }>(
              `SELECT r.id::text FROM review_runs r
            JOIN commit_snapshots s ON (s.id,s.tenant_id,s.repository_id,s.pull_request_id,s.head_sha)=(r.commit_snapshot_id,r.tenant_id,r.repository_id,r.pull_request_id,r.head_sha)
            JOIN pull_requests p ON (p.id,p.tenant_id,p.repository_id)=(r.pull_request_id,r.tenant_id,r.repository_id)
            JOIN repositories repo ON (repo.id,repo.tenant_id)=(r.repository_id,r.tenant_id)
            JOIN repository_installation_bindings b ON (b.tenant_id,b.repository_id,b.installation_id,b.app_namespace,b.github_app_id)=(s.tenant_id,s.repository_id,s.capture_installation_id,s.capture_app_namespace,s.capture_github_app_id)
            JOIN installations i ON (i.id,i.tenant_id,i.app_namespace,i.github_app_id)=(b.installation_id,b.tenant_id,b.app_namespace,b.github_app_id)
            WHERE r.tenant_id=$1 AND r.id=$2 AND r.head_sha=$3 AND s.capture_content_hash=$4 AND s.capture_document IS NOT NULL
            AND r.status IN ('admitted','queued') AND p.state='open' AND NOT repo.archived AND i.suspended_at IS NULL AND s.capture_app_namespace='review'
            AND $5::jsonb=jsonb_build_object('tenantId',r.tenant_id::text,'runId',r.id::text,'snapshotId',s.id::text,'repositoryId',r.repository_id::text,'pullNumber',p.github_pr_number,'headSha',r.head_sha,'app','review','installationId',i.id::text,'githubAppId',i.github_app_id,'githubInstallationId',i.github_installation_id,'githubRepositoryId',repo.github_repo_id,'owner',split_part(repo.full_name,'/',1),'repo',split_part(repo.full_name,'/',2))`,
              [tenantId, runId, checked.head, checked.captureHash, JSON.stringify(checked.binding)],
            );
            if (run.rows.length !== 1) throw new SharedContextStoreError();
            const id = randomUUID();
            const binding = {
              tenantId,
              reviewRunId: runId,
              headSha: checked.head,
              artifactId: id,
              plaintextDigest: artifact.contextHash,
              expiresAt,
            };
            assertUnexpired(cutoff);
            signal?.throwIfAborted();
            const ciphertext = await codec.seal(
              Buffer.from(artifact.encodedContext, 'utf8'),
              binding,
            );
            signal?.throwIfAborted();
            assertUnexpired(cutoff);
            if (
              !(ciphertext instanceof Uint8Array) ||
              ciphertext.byteLength < 1 ||
              ciphertext.byteLength > MAX_CIPHERTEXT
            )
              throw new SharedContextStoreError();
            await q.query(
              `INSERT INTO context_snapshots(id,tenant_id,review_run_id,head_sha,content_hash) VALUES($1,$2,$3,$4,$5)`,
              [id, tenantId, runId, checked.head, artifact.contextHash],
            );
            assertUnexpired(cutoff);
            await q.query(
              `INSERT INTO shared_context_artifacts(tenant_id,review_run_id,head_sha,context_snapshot_id,content_hash,byte_length,expires_at,ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
              [
                tenantId,
                runId,
                checked.head,
                id,
                artifact.contextHash,
                artifact.byteLength,
                expiresAt,
                Buffer.from(ciphertext),
              ],
            );
            assertUnexpired(cutoff);
            signal?.throwIfAborted();
            return { artifact: Object.freeze({ ...artifact }), cutoff };
          },
          signal,
        );
        // Waiting for COMMIT can also cross the stored access deadline.
        signal?.throwIfAborted();
        assertUnexpired(result.cutoff);
        return result.artifact;
      } catch {
        if (callbackFailure !== undefined) throw callbackFailure;
        throw new SharedContextStoreError();
      }
    },
  });
}
