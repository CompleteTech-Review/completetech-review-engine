import { planObjectDiff, type ApprovedObject, type DiffEntry } from './plan-object-diff.js';
import {
  readRepositoryInventory,
  type RepositoryInventoryReadOptions,
  type RepositoryInventorySource,
} from './repository-inventory-reader.js';

export type PlannerInventoryOperationChange = Readonly<{
  key: DiffEntry['key'];
  before: DiffEntry;
  after: DiffEntry;
}>;

export type PlannerInventoryRefreshDiff = Readonly<{
  repository: string;
  before: readonly DiffEntry[];
  after: readonly DiffEntry[];
  changes: readonly PlannerInventoryOperationChange[];
  referenceIssueTypes: Readonly<{
    before: readonly Readonly<{ id: string; name: string }>[];
    after: readonly Readonly<{ id: string; name: string }>[];
  }>;
}>;

function operationChanged(before: DiffEntry, after: DiffEntry): boolean {
  if (before.action !== after.action) return true;
  return before.action !== 'create' && after.action !== 'create' && before.id !== after.id;
}

/** Reads and previews one fixed approved plan twice, without performing repository writes. */
export async function comparePlannerInventoryRefresh(
  source: RepositoryInventorySource,
  repository: string,
  approved: readonly ApprovedObject[],
  options: RepositoryInventoryReadOptions = {},
): Promise<PlannerInventoryRefreshDiff> {
  const fixedPlan = approved.map(({ key, digest }) => ({ key, digest }));
  const beforeSnapshot = await readRepositoryInventory(source, repository, options);
  const before = planObjectDiff(repository, fixedPlan, beforeSnapshot);
  const afterSnapshot = await readRepositoryInventory(source, repository, options);
  const after = planObjectDiff(repository, fixedPlan, afterSnapshot);
  const changes = before.flatMap((entry, index) => {
    const next = after[index]!;
    return operationChanged(entry, next) ? [{ key: entry.key, before: entry, after: next }] : [];
  });

  return {
    repository,
    before,
    after,
    changes,
    referenceIssueTypes: {
      before: beforeSnapshot.issueTypes,
      after: afterSnapshot.issueTypes,
    },
  };
}
