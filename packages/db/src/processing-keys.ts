/**
 * Processing keys for webhook-driven work. See docs/architecture/idempotency-keys.md
 * ("Webhook deduplication and processing keys").
 *
 * A review run is keyed by tenant, pull request, commit snapshot and head SHA. The
 * commit snapshot binds the capturing installation immutably (migration 0028), and the
 * snapshot store refuses to reuse a snapshot captured by another installation, so the
 * key identifies exactly one (installation, head SHA) review of one pull request.
 *
 * The format must stay byte-identical to the `review_runs` branch of
 * `assign_idempotency_key()` (migration 0019): the database derives the persisted key
 * and the store reads it back with this function. Persisted keys are immutable.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;

export interface ReviewRunProcessingIdentity {
  readonly tenantId: string;
  readonly pullRequestId: string;
  /** Snapshot whose `capture_installation_id` is the installation that admitted it. */
  readonly commitSnapshotId: string;
  readonly headSha: string;
}

function requireUuid(name: string, value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new TypeError(`${name} must be a lowercase UUID`);
  return value;
}

/** The persisted `review_runs.idempotency_key` for a trigger-derived review run. */
export function reviewRunProcessingKey(identity: ReviewRunProcessingIdentity): string {
  const tenantId = requireUuid('tenantId', identity.tenantId);
  const pullRequestId = requireUuid('pullRequestId', identity.pullRequestId);
  const commitSnapshotId = requireUuid('commitSnapshotId', identity.commitSnapshotId);
  if (typeof identity.headSha !== 'string' || !SHA.test(identity.headSha))
    throw new TypeError('headSha must be 40 lowercase hex characters');
  return `db:review:${tenantId}:${pullRequestId}:${commitSnapshotId}:${identity.headSha}`;
}
