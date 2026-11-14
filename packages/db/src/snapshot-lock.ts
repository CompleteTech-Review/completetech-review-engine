import type { TenantQueries } from './tenant-database.js';

/** Admission and execution must take this mutex before either PR or run row locks. */
export async function lockSnapshotPullRequest(
  queries: TenantQueries,
  tenantId: string,
  repositoryId: string,
  pullNumber: number,
): Promise<void> {
  await queries.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `snapshot:${tenantId}:${repositoryId}:${pullNumber}`,
  ]);
}
