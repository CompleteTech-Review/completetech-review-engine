import type { QueryResultRow } from 'pg';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';

export interface EvidenceArtifactBinding {
  readonly tenantId: string;
  readonly reviewRunId: string;
  readonly headSha: string;
  readonly artifactId: string;
}

export interface EvidenceArtifactReservation extends EvidenceArtifactBinding {
  readonly plaintextDigest: string;
  readonly plaintextBytes: number;
  readonly expiresAt: string;
}

export interface EvidenceArtifactMetadata extends EvidenceArtifactReservation {
  readonly status: 'pending' | 'ready';
  readonly cipherDigest: string | null;
}

export class EvidenceMetadataError extends Error {
  constructor(readonly reason: 'invalid' | 'conflict' | 'unavailable' | 'not_found') {
    super(`Evidence metadata ${reason}`);
    this.name = 'EvidenceMetadataError';
  }
}

export interface EvidenceMetadataStore {
  reserve(
    reservation: EvidenceArtifactReservation,
    signal?: AbortSignal,
  ): Promise<EvidenceArtifactMetadata>;
  find(
    binding: EvidenceArtifactBinding,
    signal?: AbortSignal,
  ): Promise<EvidenceArtifactMetadata | undefined>;
  finalize(
    binding: EvidenceArtifactBinding,
    cipherDigest: string,
    signal?: AbortSignal,
  ): Promise<EvidenceArtifactMetadata>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;

function bindingSnapshot(binding: EvidenceArtifactBinding): EvidenceArtifactBinding {
  if (!binding || typeof binding !== 'object') throw new EvidenceMetadataError('invalid');
  const snapshot = {
    tenantId: binding.tenantId,
    reviewRunId: binding.reviewRunId,
    headSha: binding.headSha,
    artifactId: binding.artifactId,
  };
  if (
    typeof snapshot.tenantId !== 'string' ||
    !UUID.test(snapshot.tenantId) ||
    typeof snapshot.reviewRunId !== 'string' ||
    !UUID.test(snapshot.reviewRunId) ||
    typeof snapshot.artifactId !== 'string' ||
    !UUID.test(snapshot.artifactId) ||
    typeof snapshot.headSha !== 'string' ||
    !SHA.test(snapshot.headSha)
  )
    throw new EvidenceMetadataError('invalid');
  return snapshot;
}

function reservationSnapshot(value: EvidenceArtifactReservation): EvidenceArtifactReservation {
  const binding = bindingSnapshot(value);
  const snapshot = {
    ...binding,
    plaintextDigest: value.plaintextDigest,
    plaintextBytes: value.plaintextBytes,
    expiresAt: value.expiresAt,
  };
  if (
    typeof snapshot.plaintextDigest !== 'string' ||
    !DIGEST.test(snapshot.plaintextDigest) ||
    !Number.isInteger(snapshot.plaintextBytes) ||
    snapshot.plaintextBytes < 1 ||
    snapshot.plaintextBytes > 4 * 1024 * 1024 ||
    typeof snapshot.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(snapshot.expiresAt)) ||
    new Date(snapshot.expiresAt).toISOString() !== snapshot.expiresAt
  )
    throw new EvidenceMetadataError('invalid');
  return snapshot;
}

interface ArtifactRow extends QueryResultRow {
  id: string;
  tenant_id: string;
  review_run_id: string;
  head_sha: string;
  plaintext_digest: string;
  plaintext_bytes: number;
  expires_at: Date;
  status: 'pending' | 'ready';
  cipher_digest: string | null;
}

const COLUMNS = `id, tenant_id, review_run_id, head_sha, plaintext_digest,
  plaintext_bytes, expires_at, status, cipher_digest`;

const values = (binding: EvidenceArtifactBinding): unknown[] => [
  binding.tenantId,
  binding.reviewRunId,
  binding.headSha,
  binding.artifactId,
];

function metadata(row: ArtifactRow): EvidenceArtifactMetadata {
  return {
    artifactId: row.id,
    tenantId: row.tenant_id,
    reviewRunId: row.review_run_id,
    headSha: row.head_sha,
    plaintextDigest: row.plaintext_digest,
    plaintextBytes: row.plaintext_bytes,
    expiresAt: row.expires_at.toISOString(),
    status: row.status,
    cipherDigest: row.cipher_digest,
  };
}

async function select(
  queries: TenantQueries,
  binding: EvidenceArtifactBinding,
  lock = false,
): Promise<EvidenceArtifactMetadata | undefined> {
  const result = await queries.query<ArtifactRow>(
    `SELECT ${COLUMNS} FROM evidence_artifacts
     WHERE tenant_id = $1 AND review_run_id = $2 AND head_sha = $3 AND id = $4${lock ? ' FOR UPDATE' : ''}`,
    values(binding),
  );
  return result.rows[0] ? metadata(result.rows[0]) : undefined;
}

async function guarded<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof EvidenceMetadataError) throw error;
    throw new EvidenceMetadataError('unavailable');
  }
}

/** Only verified server authorization may supply the tenant/run/head binding. */
export function createEvidenceMetadataStore(database: TenantDatabase): EvidenceMetadataStore {
  type Outcome = { metadata: EvidenceArtifactMetadata } | { reason: 'conflict' | 'not_found' };
  const unwrap = (outcome: Outcome): EvidenceArtifactMetadata => {
    if ('reason' in outcome) throw new EvidenceMetadataError(outcome.reason);
    return outcome.metadata;
  };
  return {
    async reserve(input, signal) {
      const reservation = reservationSnapshot(input);
      return guarded(async () =>
        unwrap(
          await database.transaction<Outcome>(
            reservation.tenantId,
            async (queries) => {
              const inserted = await queries.query(
                `INSERT INTO evidence_artifacts
           (tenant_id, review_run_id, head_sha, id, plaintext_digest, plaintext_bytes, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id, tenant_id) DO NOTHING RETURNING id`,
                [
                  ...values(reservation),
                  reservation.plaintextDigest,
                  reservation.plaintextBytes,
                  reservation.expiresAt,
                ],
              );
              const stored = await select(queries, reservation);
              if (
                !stored ||
                stored.plaintextDigest !== reservation.plaintextDigest ||
                stored.plaintextBytes !== reservation.plaintextBytes ||
                stored.expiresAt !== reservation.expiresAt
              ) {
                // A conflicting retry inserted nothing, so a typed domain result
                // can safely commit. Unexpected post-insert state must roll back.
                if (inserted.rowCount !== 0)
                  throw new Error('Evidence reservation invariant failed');
                return { reason: 'conflict' };
              }
              return { metadata: stored };
            },
            signal,
          ),
        ),
      );
    },
    async find(input, signal) {
      const binding = bindingSnapshot(input);
      return guarded(() =>
        database.transaction(binding.tenantId, (queries) => select(queries, binding), signal),
      );
    },
    async finalize(input, cipherDigest, signal) {
      const binding = bindingSnapshot(input);
      if (typeof cipherDigest !== 'string' || !DIGEST.test(cipherDigest))
        throw new EvidenceMetadataError('invalid');
      return guarded(async () =>
        unwrap(
          await database.transaction<Outcome>(
            binding.tenantId,
            async (queries) => {
              const before = await select(queries, binding, true);
              if (!before) return { reason: 'not_found' };
              if (before.status === 'ready')
                return before.cipherDigest === cipherDigest
                  ? { metadata: before }
                  : { reason: 'conflict' };
              await queries.query(
                `UPDATE evidence_artifacts SET status = 'ready', cipher_digest = $5
           WHERE tenant_id = $1 AND review_run_id = $2 AND head_sha = $3 AND id = $4
             AND status = 'pending'`,
                [...values(binding), cipherDigest],
              );
              const stored = await select(queries, binding);
              if (!stored || stored.status !== 'ready' || stored.cipherDigest !== cipherDigest)
                throw new Error('Evidence finalization invariant failed');
              return { metadata: stored };
            },
            signal,
          ),
        ),
      );
    },
  };
}
