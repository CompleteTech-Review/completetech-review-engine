import { createHash } from 'node:crypto';
import type { TenantDatabase } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const MAX_BYTES = 4 * 1024 * 1024;

export interface DerivedContextRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly parentId: string;
  readonly id: string;
  readonly encodedBytes: Uint8Array;
}

interface Identity {
  repository_id: string;
  pull_request_id: string;
  pull_request_number: number;
  commit_snapshot_id: string;
}
interface Snapshot extends Identity {
  id: string;
  tenant_id: string;
  review_run_id: string;
  head_sha: string;
  parent_id: string | null;
  content_hash: string;
}

/** Internal only: the caller must authorize the tenant and supply trusted encoded bytes. */
export function createDerivedContextLineageWriter(database: TenantDatabase) {
  return Object.freeze({
    async write(
      request: DerivedContextRequest,
      signal?: AbortSignal,
    ): Promise<{ id: string; contentHash: string }> {
      try {
        if (
          !request ||
          !UUID.test(request.tenantId) ||
          !UUID.test(request.runId) ||
          !UUID.test(request.id) ||
          !UUID.test(request.parentId) ||
          request.id === request.parentId ||
          !SHA.test(request.headSha) ||
          !(request.encodedBytes instanceof Uint8Array) ||
          request.encodedBytes.byteLength < 1 ||
          request.encodedBytes.byteLength > MAX_BYTES
        )
          throw new Error();
        const { tenantId, runId, headSha, parentId, id } = request;
        // Snapshot mutable caller buffers before any asynchronous work.
        const contentHash = createHash('sha256')
          .update(Buffer.from(request.encodedBytes))
          .digest('hex');
        signal?.throwIfAborted();
        await database.transaction(
          tenantId,
          async (q) => {
            const parent = await q.query<Identity>(
              `SELECT c.repository_id::text,c.pull_request_id::text,c.pull_request_number,c.commit_snapshot_id::text
             FROM context_snapshots c
             JOIN review_runs r ON (r.id,r.tenant_id,r.head_sha,r.repository_id,r.pull_request_id,r.commit_snapshot_id)=(c.review_run_id,c.tenant_id,c.head_sha,c.repository_id,c.pull_request_id,c.commit_snapshot_id)
             JOIN pull_requests p ON (p.id,p.tenant_id,p.repository_id,p.github_pr_number)=(c.pull_request_id,c.tenant_id,c.repository_id,c.pull_request_number)
             JOIN commit_snapshots s ON (s.id,s.tenant_id,s.repository_id,s.pull_request_id,s.head_sha)=(c.commit_snapshot_id,c.tenant_id,c.repository_id,c.pull_request_id,c.head_sha)
             WHERE c.id=$1 AND c.tenant_id=$2 AND c.review_run_id=$3 AND c.head_sha=$4
             AND (s.capture_document IS NULL OR (s.capture_document::jsonb)->'pullNumber'=to_jsonb(p.github_pr_number))`,
              [parentId, tenantId, runId, headSha],
            );
            const identity = parent.rows[0];
            if (parent.rows.length !== 1 || !identity) throw new Error();
            await q.query(
              `INSERT INTO context_snapshots(id,tenant_id,review_run_id,head_sha,parent_id,repository_id,pull_request_id,pull_request_number,commit_snapshot_id,content_hash)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id,tenant_id) DO NOTHING`,
              [
                id,
                tenantId,
                runId,
                headSha,
                parentId,
                identity.repository_id,
                identity.pull_request_id,
                identity.pull_request_number,
                identity.commit_snapshot_id,
                contentHash,
              ],
            );
            const result = await q.query<Snapshot>(
              `SELECT id::text,tenant_id::text,review_run_id::text,head_sha,parent_id::text,repository_id::text,pull_request_id::text,pull_request_number,commit_snapshot_id::text,content_hash FROM context_snapshots WHERE id=$1 AND tenant_id=$2`,
              [id, tenantId],
            );
            const row = result.rows[0];
            if (
              result.rows.length !== 1 ||
              !row ||
              row.id !== id ||
              row.tenant_id !== tenantId ||
              row.review_run_id !== runId ||
              row.head_sha !== headSha ||
              row.parent_id !== parentId ||
              row.content_hash !== contentHash ||
              row.repository_id !== identity.repository_id ||
              row.pull_request_id !== identity.pull_request_id ||
              row.pull_request_number !== identity.pull_request_number ||
              row.commit_snapshot_id !== identity.commit_snapshot_id
            )
              throw new Error();
            signal?.throwIfAborted();
          },
          signal,
        );
        return { id, contentHash };
      } catch {
        throw new Error('Derived context lineage unavailable');
      }
    },
  });
}
