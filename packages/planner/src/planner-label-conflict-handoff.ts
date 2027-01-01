import { planLabelAdditions, type LabelAddition, type LabelProposal } from './label-additions.js';
import {
  planObjectDiff,
  type ApprovedObject,
  type InventoryObject,
  type InventorySnapshot,
} from './plan-object-diff.js';

export type LabelConflict = Extract<LabelProposal, { status: 'review' }>;

export type ExecutableLabelEntry = Readonly<
  | { key: `label:${string}`; digest: string; action: 'create' }
  | { key: `label:${string}`; digest: string; action: 'no_op'; id: string }
>;

export type NonLabelObjectKey = `${'issue' | 'milestone' | 'sub_issue' | 'blocked_by'}:${string}`;

export type NonLabelDiffEntry = Readonly<
  | { key: NonLabelObjectKey; digest: string; action: 'create' }
  | { key: NonLabelObjectKey; digest: string; action: 'update' | 'no_op'; id: string }
>;

export type ExecutablePlanEntry = ExecutableLabelEntry | NonLabelDiffEntry;

export type UnresolvedLabelConflictHandoff = Readonly<{
  status: 'unresolved';
  repository: string;
  labelProposals: readonly LabelProposal[];
  unresolvedConflicts: readonly LabelConflict[];
  plan: readonly [];
}>;

export type ReadyLabelConflictHandoff = Readonly<{
  status: 'ready';
  repository: string;
  labelProposals: readonly LabelProposal[];
  unresolvedConflicts: readonly [];
  plan: readonly ExecutablePlanEntry[];
}>;

export type LabelConflictHandoffResult = ReadyLabelConflictHandoff | UnresolvedLabelConflictHandoff;

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function snapshotInputs(
  repository: string,
  approved: readonly ApprovedObject[],
  inventory: InventorySnapshot,
): Readonly<{ approvedSnapshot: ApprovedObject[]; inventorySnapshot: InventorySnapshot }> {
  const inventoryRepository =
    inventory && typeof inventory === 'object' ? inventory.repository : undefined;
  if (!nonempty(repository) || inventoryRepository !== repository) {
    throw new Error('repository mismatch');
  }
  const complete = inventory.complete;
  const rawObjects = inventory.objects;
  if (complete !== true || !Array.isArray(rawObjects)) {
    throw new Error('inventory must be complete');
  }
  if (!Array.isArray(approved) || approved.length === 0) {
    throw new Error('empty plan');
  }

  const objects: InventoryObject[] = [];
  for (let index = 0; index < rawObjects.length; index += 1) {
    if (!(index in rawObjects)) throw new Error('invalid inventory object');
    const item = rawObjects[index];
    if (!item || typeof item !== 'object') throw new Error('invalid inventory object');
    objects.push({ key: item.key, digest: item.digest, id: item.id });
  }

  const approvedSnapshot: ApprovedObject[] = [];
  for (let index = 0; index < approved.length; index += 1) {
    if (!(index in approved)) throw new Error('invalid approved object');
    const item = approved[index];
    if (!item || typeof item !== 'object') throw new Error('invalid approved object');
    approvedSnapshot.push({ key: item.key, digest: item.digest });
  }

  return {
    approvedSnapshot,
    inventorySnapshot: {
      repository: inventoryRepository,
      complete: true,
      objects,
    },
  };
}

function cloneNonLabelEntry(entry: NonLabelDiffEntry): NonLabelDiffEntry {
  if (entry.action === 'create') {
    return { key: entry.key, digest: entry.digest, action: 'create' };
  }
  return { key: entry.key, digest: entry.digest, action: entry.action, id: entry.id };
}

/**
 * Evaluate approved labels against the same complete repository inventory used for a mixed
 * object diff, returning explicit unresolved label conflicts before releasing executable entries.
 *
 * Approval, inventory completeness, authorization, and live GitHub transport remain the caller's
 * responsibility.
 */
export function prepareLabelConflictHandoff(
  repository: string,
  approved: readonly ApprovedObject[],
  inventory: InventorySnapshot,
): LabelConflictHandoffResult {
  const { approvedSnapshot, inventorySnapshot } = snapshotInputs(repository, approved, inventory);

  const mixedDiff = planObjectDiff(repository, approvedSnapshot, inventorySnapshot);
  const approvedLabels = approvedSnapshot.filter((entry): entry is LabelAddition =>
    entry.key.startsWith('label:'),
  );
  const labelProposals: readonly LabelProposal[] =
    approvedLabels.length > 0
      ? planLabelAdditions(repository, approvedLabels, inventorySnapshot)
      : [];

  const unresolvedConflicts: LabelConflict[] = labelProposals
    .filter((proposal): proposal is LabelConflict => proposal.status === 'review')
    .map((proposal) => ({ ...proposal }));
  if (unresolvedConflicts.length > 0) {
    return {
      status: 'unresolved',
      repository,
      labelProposals,
      unresolvedConflicts,
      plan: [],
    };
  }

  const proposalsByKey = new Map<LabelProposal['key'], LabelProposal>(
    labelProposals.map((proposal) => [proposal.key, proposal]),
  );

  const plan: ExecutablePlanEntry[] = mixedDiff.map((entry) => {
    if (entry.key.startsWith('label:')) {
      const proposal = proposalsByKey.get(entry.key as `label:${string}`);
      if (!proposal || proposal.status === 'review') {
        throw new Error('unresolved label conflict');
      }
      if (proposal.status === 'create') {
        if (entry.action !== 'create' || entry.digest !== proposal.digest) {
          throw new Error('label diff mismatch');
        }
        return { key: proposal.key, digest: proposal.digest, action: 'create' };
      }
      if (
        entry.action !== 'no_op' ||
        entry.id !== proposal.id ||
        entry.digest !== proposal.digest
      ) {
        throw new Error('label diff mismatch');
      }
      return { key: proposal.key, digest: proposal.digest, action: 'no_op', id: proposal.id };
    }

    return cloneNonLabelEntry(entry as NonLabelDiffEntry);
  });

  return {
    status: 'ready',
    repository,
    labelProposals,
    unresolvedConflicts: [],
    plan,
  };
}
