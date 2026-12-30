import { createHash } from 'node:crypto';
import type { TenantDatabase } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const MAX_BYTES = 4 * 1024 * 1024;

export interface DerivedContextReadbackRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly id: string;
  readonly expectedParentId: string;
  readonly encodedBytes: Uint8Array;
}

export interface DerivedContextReadback {
  readonly id: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly parentId: string;
  readonly repositoryId: string;
  readonly pullRequestId: string;
  readonly pullRequestNumber: number;
  readonly commitSnapshotId: string;
  readonly contentHash: string;
}

interface SnapshotRow {
  id: string;
  tenant_id: string;
  review_run_id: string;
  head_sha: string;
  parent_id: string | null;
  repository_id: string;
  pull_request_id: string;
  pull_request_number: number;
  commit_snapshot_id: string;
  content_hash: string;
}

/** Internal only: the caller must authorize the tenant and supply retained encoded bytes. */
export function createDerivedContextReadbackReader(database: TenantDatabase) {
  return Object.freeze({
    async read(
      request: DerivedContextReadbackRequest,
      signal?: AbortSignal,
    ): Promise<DerivedContextReadback> {
      try {
        if (
          !request ||
          !UUID.test(request.tenantId) ||
          !UUID.test(request.runId) ||
          !UUID.test(request.id) ||
          !UUID.test(request.expectedParentId) ||
          request.id === request.expectedParentId ||
          !SHA.test(request.headSha) ||
          !(request.encodedBytes instanceof Uint8Array) ||
          request.encodedBytes.byteLength < 1 ||
          request.encodedBytes.byteLength > MAX_BYTES
        )
          throw new Error();
        const { tenantId, runId, headSha, id, expectedParentId } = request;
        // Snapshot mutable caller buffers before any asynchronous work.
        const contentHash = createHash('sha256')
          .update(Buffer.from(request.encodedBytes))
          .digest('hex');
        signal?.throwIfAborted();
        return await database.transaction(
          tenantId,
          async (q) => {
            const result = await q.query<SnapshotRow>(
              `SELECT c.id::text,c.tenant_id::text,c.review_run_id::text,c.head_sha,c.parent_id::text,
                      c.repository_id::text,c.pull_request_id::text,c.pull_request_number,
                      c.commit_snapshot_id::text,c.content_hash
               FROM context_snapshots c
               JOIN review_runs r ON (r.id,r.tenant_id,r.head_sha,r.repository_id,r.pull_request_id,r.commit_snapshot_id)=(c.review_run_id,c.tenant_id,c.head_sha,c.repository_id,c.pull_request_id,c.commit_snapshot_id)
               JOIN pull_requests p ON (p.id,p.tenant_id,p.repository_id,p.github_pr_number)=(c.pull_request_id,c.tenant_id,c.repository_id,c.pull_request_number)
               JOIN commit_snapshots s ON (s.id,s.tenant_id,s.repository_id,s.pull_request_id,s.head_sha)=(c.commit_snapshot_id,c.tenant_id,c.repository_id,c.pull_request_id,c.head_sha)
               WHERE c.id=$1 AND c.tenant_id=$2 AND c.review_run_id=$3 AND c.head_sha=$4
                 AND c.parent_id=$5 AND c.content_hash=$6
                 AND (s.capture_document IS NULL OR (s.capture_document::jsonb)->'pullNumber'=to_jsonb(p.github_pr_number))`,
              [id, tenantId, runId, headSha, expectedParentId, contentHash],
            );
            const row = result.rows[0];
            if (
              result.rows.length !== 1 ||
              !row ||
              row.id !== id ||
              row.tenant_id !== tenantId ||
              row.review_run_id !== runId ||
              row.head_sha !== headSha ||
              row.parent_id !== expectedParentId ||
              row.content_hash !== contentHash
            )
              throw new Error();
            signal?.throwIfAborted();
            return {
              id: row.id,
              tenantId: row.tenant_id,
              runId: row.review_run_id,
              headSha: row.head_sha,
              parentId: row.parent_id,
              repositoryId: row.repository_id,
              pullRequestId: row.pull_request_id,
              pullRequestNumber: row.pull_request_number,
              commitSnapshotId: row.commit_snapshot_id,
              contentHash: row.content_hash,
            };
          },
          signal,
        );
      } catch {
        throw new Error('Derived context readback unavailable');
      }
    },
  });
}
