import {
  AGGREGATE_CHECK_NAME,
  dashboardRunUrl,
  type CheckRunRecord,
  type CheckRunStatus,
} from './check-run.js';

export interface AggregateCheckCreationInventory {
  /** The caller must set this only after a complete repository and head scoped read. */
  readonly complete: boolean;
  readonly records: readonly CheckRunRecord[];
}

export interface ExistingAggregateCheckState {
  readonly id: number;
  readonly status: CheckRunStatus;
}

/**
 * Resolve an uncertain create from a caller-authorized complete inventory for the
 * target repository and head. This function performs no discovery or writes.
 */
export function reconcileAggregateCheckCreation(
  input: Readonly<{
    runId: string;
    headSha: string;
    dashboardOrigin: string;
    inventory: AggregateCheckCreationInventory;
  }>,
): ExistingAggregateCheckState | undefined {
  if (!input.inventory.complete) return undefined;

  const externalId = `run:${input.runId}`;
  const detailsUrl = dashboardRunUrl(input.dashboardOrigin, input.runId);
  const relevant = input.inventory.records.filter((record) => record.externalId === externalId);
  if (relevant.length !== 1) return undefined;

  const record = relevant[0];
  if (
    !record ||
    record.id <= 0 ||
    !Number.isSafeInteger(record.id) ||
    record.name !== AGGREGATE_CHECK_NAME ||
    record.headSha !== input.headSha ||
    record.status !== 'queued' ||
    record.conclusion !== null ||
    record.detailsUrl !== detailsUrl
  ) {
    return undefined;
  }

  return Object.freeze({ id: record.id, status: 'queued' });
}
