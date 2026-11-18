import { createHash } from 'node:crypto';
import {
  ChangedAreaClassificationSchema,
  classifyChangedAreas,
  type ChangedAreaClassification,
} from '@ctr/core';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;

export interface ChangeAreaRequest {
  /** A verified server tenant binding, never a request-body tenant claim. */
  readonly tenantId: string;
  readonly runId: string;
  readonly expectedHeadSha: string;
  readonly signal?: AbortSignal;
}

export interface ChangeAreaReceipt {
  readonly runId: string;
  readonly headSha: string;
  readonly classification: ChangedAreaClassification;
  readonly classificationDigest: string;
  /** True when an identical classification was already recorded on the run. */
  readonly replayed: boolean;
}

export class ChangeAreaStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'missing_run' | 'invalid_snapshot' | 'conflict') {
    super(`Change area classification ${reason}`);
    this.name = 'ChangeAreaStoreError';
  }
}

/**
 * The changed paths of a stored snapshot: each file's `filename` (or legacy
 * `path`) and, for a rename or copy, its `previousFilename`, because moving a file
 * out of an area changes that area too. Anything malformed fails closed.
 */
export function snapshotChangedPaths(files: unknown): string[] {
  if (!Array.isArray(files)) throw new ChangeAreaStoreError('invalid_snapshot');
  const paths: string[] = [];
  for (const file of files) {
    if (typeof file !== 'object' || file === null || Array.isArray(file))
      throw new ChangeAreaStoreError('invalid_snapshot');
    const data = file as Record<string, unknown>;
    const path = Object.hasOwn(data, 'filename') ? data['filename'] : data['path'];
    if (typeof path !== 'string' || path.length === 0)
      throw new ChangeAreaStoreError('invalid_snapshot');
    paths.push(path);
    if (data['previousFilename'] !== undefined) {
      if (typeof data['previousFilename'] !== 'string' || data['previousFilename'].length === 0)
        throw new ChangeAreaStoreError('invalid_snapshot');
      paths.push(data['previousFilename']);
    }
  }
  return paths;
}

function classify(files: unknown): ChangedAreaClassification {
  const paths = snapshotChangedPaths(files);
  try {
    return classifyChangedAreas(paths);
  } catch {
    throw new ChangeAreaStoreError('invalid_snapshot');
  }
}

/** Canonical encoding: the schema emits keys in a fixed order and sorted arrays. */
function encode(classification: ChangedAreaClassification): string {
  return JSON.stringify(ChangedAreaClassificationSchema.parse(classification));
}

function digest(encoded: string): string {
  return createHash('sha256').update(encoded).digest('hex');
}

function validate(request: ChangeAreaRequest): void {
  if (
    typeof request.tenantId !== 'string' ||
    !UUID.test(request.tenantId) ||
    typeof request.runId !== 'string' ||
    !UUID.test(request.runId) ||
    typeof request.expectedHeadSha !== 'string' ||
    !SHA.test(request.expectedHeadSha)
  )
    throw new ChangeAreaStoreError('invalid_input');
}

function ownedRequest(value: ChangeAreaRequest): ChangeAreaRequest {
  const { tenantId, runId, expectedHeadSha, signal } = value;
  const request = Object.freeze({
    tenantId,
    runId,
    expectedHeadSha,
    ...(signal ? { signal } : {}),
  });
  validate(request);
  return request;
}

interface StoredRow {
  snapshot_id: string;
  head_sha: string;
  classification: unknown;
  classification_digest: string;
}

function receiptFrom(row: StoredRow, runId: string, replayed: boolean): ChangeAreaReceipt {
  if (typeof row.snapshot_id !== 'string' || !UUID.test(row.snapshot_id))
    throw new ChangeAreaStoreError('conflict');
  const parsed = ChangedAreaClassificationSchema.safeParse(row.classification);
  if (!parsed.success) throw new ChangeAreaStoreError('conflict');
  if (digest(encode(parsed.data)) !== row.classification_digest)
    throw new ChangeAreaStoreError('conflict');
  return {
    runId,
    headSha: row.head_sha,
    classification: parsed.data,
    classificationDigest: row.classification_digest,
    replayed,
  };
}

async function readStored(
  queries: TenantQueries,
  tenantId: string,
  runId: string,
): Promise<StoredRow | undefined> {
  const result = await queries.query<StoredRow>(
    `SELECT snapshot_id,head_sha,classification,classification_digest FROM review_run_change_areas
     WHERE tenant_id=$1 AND review_run_id=$2`,
    [tenantId, runId],
  );
  return result.rows[0];
}

/**
 * TenantDatabase reports every failed operation as `unavailable` after rolling
 * back; keep the store's own reason so callers can tell a missing run apart.
 */
async function transact<T>(
  database: TenantDatabase,
  request: ChangeAreaRequest,
  operation: (queries: TenantQueries) => Promise<T>,
): Promise<T> {
  let business: ChangeAreaStoreError | undefined;
  try {
    return await database.transaction(
      request.tenantId,
      async (queries) => {
        try {
          return await operation(queries);
        } catch (error) {
          if (error instanceof ChangeAreaStoreError) business = error;
          throw error;
        }
      },
      request.signal,
    );
  } catch (error) {
    throw business ?? error;
  }
}

/**
 * Record the changed-area classification on a review run. The paths come from the
 * run's own immutable verified commit snapshot, never from the caller. Legacy
 * snapshots without retained capture provenance are refused, not backfilled.
 * Recording is idempotent: a retry over the same run
 * returns the stored record; a stored record that differs is a conflict.
 */
export function openChangeAreaStore(database: TenantDatabase): {
  record(request: ChangeAreaRequest): Promise<ChangeAreaReceipt>;
  read(request: ChangeAreaRequest): Promise<ChangeAreaReceipt | undefined>;
} {
  return {
    async record(value) {
      const request = ownedRequest(value);
      return transact(database, request, async (queries) => {
        const selected = await queries.query<{
          head_sha: string;
          snapshot_id: unknown;
          files: unknown;
          capture_document: unknown;
          capture_content_hash: unknown;
        }>(
          `SELECT r.head_sha,r.commit_snapshot_id AS snapshot_id,s.files,s.capture_document,s.capture_content_hash FROM review_runs r
             JOIN commit_snapshots s ON (s.id,s.tenant_id,s.head_sha)=(r.commit_snapshot_id,r.tenant_id,r.head_sha)
             WHERE r.id=$1 AND r.tenant_id=$2 AND r.head_sha=$3`,
          [request.runId, request.tenantId, request.expectedHeadSha],
        );
        const run = selected.rows[0];
        if (!run) throw new ChangeAreaStoreError('missing_run');
        // Database capture constraints bind the retained document/hash to the
        // snapshot fields, and its trigger forbids subsequent verified updates.
        // Legacy rows have neither guarantee and cannot receive this record.
        if (
          typeof run.snapshot_id !== 'string' ||
          !UUID.test(run.snapshot_id) ||
          typeof run.capture_document !== 'string' ||
          run.capture_document.length === 0 ||
          typeof run.capture_content_hash !== 'string' ||
          !/^[0-9a-f]{64}$/.test(run.capture_content_hash)
        )
          throw new ChangeAreaStoreError('invalid_snapshot');
        const classification = classify(run.files);
        const encoded = encode(classification);
        const classificationDigest = digest(encoded);
        const inserted = await queries.query(
          `INSERT INTO review_run_change_areas
               (tenant_id,review_run_id,head_sha,taxonomy_version,classification,classification_digest,snapshot_id)
             VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)
             ON CONFLICT (tenant_id,review_run_id) DO NOTHING`,
          [
            request.tenantId,
            request.runId,
            run.head_sha,
            classification.taxonomyVersion,
            encoded,
            classificationDigest,
            run.snapshot_id,
          ],
        );
        if (inserted.rowCount === 1)
          return {
            runId: request.runId,
            headSha: run.head_sha,
            classification,
            classificationDigest,
            replayed: false,
          };
        const stored = await readStored(queries, request.tenantId, request.runId);
        if (
          !stored ||
          stored.snapshot_id !== run.snapshot_id ||
          stored.head_sha !== run.head_sha ||
          stored.classification_digest !== classificationDigest
        )
          throw new ChangeAreaStoreError('conflict');
        return receiptFrom(stored, request.runId, true);
      });
    },
    async read(value) {
      const request = ownedRequest(value);
      return transact(database, request, async (queries) => {
        const stored = await readStored(queries, request.tenantId, request.runId);
        if (!stored) return undefined;
        if (stored.head_sha !== request.expectedHeadSha) throw new ChangeAreaStoreError('conflict');
        return receiptFrom(stored, request.runId, true);
      });
    },
  };
}
