/** Offline RecoveryGuard comparison of declared restore paths at one destination. */
export const RESTORE_CHAIN_DESTINATION_FIT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REFERENCE_LIMIT = 10000;

interface RestoreTarget {
  readonly chainId: string;
  readonly backupId: string;
}

interface Backup extends RestoreTarget {
  /** Only an explicit null terminates the chain. */
  readonly parentBackupId: string | null;
  readonly replicaRepositoryIds: readonly string[];
}

interface ReplicaAccess {
  readonly repositoryId: string;
  readonly status: 'reachable' | 'unreachable' | 'unknown';
}

export interface RestoreChainInventory {
  readonly inventoryComplete: boolean;
  readonly restoreTargets: readonly RestoreTarget[];
  readonly backups: readonly Backup[];
  readonly reachability: readonly (ReplicaAccess & { readonly destinationId: string })[];
}

export interface RestoreChainDestinationFitInput {
  readonly selectedChainId: string;
  readonly restoreDestinationId: string;
  readonly base: RestoreChainInventory;
  readonly head: RestoreChainInventory;
}

interface RestoreChainMember {
  readonly backupId: string;
  readonly replicas: readonly ReplicaAccess[];
}

export type RestoreChainPath = {
  /** Observed members in target-to-root order, without repeating a cycle entry. */
  readonly members: readonly RestoreChainMember[];
} & (
  | { readonly status: 'fits' }
  | { readonly status: 'placement-gap'; readonly firstInaccessibleBackupId: string }
  | { readonly status: 'unknown'; readonly reason: 'incomplete-inventory' }
  | {
      readonly status: 'unknown';
      readonly reason: 'missing-target' | 'missing-parent' | 'cycle' | 'unknown-reachability';
      readonly backupId: string;
    }
);

export interface RestoreTargetAssessment {
  readonly targetBackupId: string;
  readonly base: RestoreChainPath;
  readonly head: RestoreChainPath;
  /** Only a transition from a fully reachable path to a confirmed gap qualifies. */
  readonly newlyInaccessibleBackupId: string | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface RestoreChainDestinationFitReport {
  readonly checkerVersion: typeof RESTORE_CHAIN_DESTINATION_FIT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly selectedChainId: string;
  readonly restoreDestinationId: string;
  readonly baseInventoryComplete: boolean;
  readonly headInventoryComplete: boolean;
  readonly targets: readonly RestoreTargetAssessment[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function checkList(value: unknown): void {
  if (!Array.isArray(value) || value.length > ITEM_LIMIT) fail();
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) fail();
}

function key(scopeId: string, id: string): string {
  if (!isId(scopeId) || !isId(id)) fail();
  return `${scopeId}\0${id}`;
}

function indexInventory(inventory: RestoreChainInventory, destinationId: string) {
  if (!isRecord(inventory) || typeof inventory.inventoryComplete !== 'boolean') fail();
  checkList(inventory.restoreTargets);
  checkList(inventory.reachability);
  checkList(inventory.backups);

  const targets = new Map<string, RestoreTarget>();
  for (const target of inventory.restoreTargets) {
    if (!isRecord(target)) fail();
    const identity = key(target.chainId, target.backupId);
    if (targets.has(identity)) fail();
    targets.set(identity, target);
  }

  const access = new Map<string, ReplicaAccess['status']>();
  for (const row of inventory.reachability) {
    if (!isRecord(row)) fail();
    const identity = key(row.destinationId, row.repositoryId);
    if (
      access.has(identity) ||
      (row.status !== 'reachable' && row.status !== 'unreachable' && row.status !== 'unknown')
    )
      fail();
    access.set(identity, row.status);
  }

  const backups = new Map<string, { parentBackupId: string | null; member: RestoreChainMember }>();
  let placements = 0;
  for (const backup of inventory.backups) {
    if (!isRecord(backup)) fail();
    const { chainId, backupId, parentBackupId, replicaRepositoryIds } = backup;
    const identity = key(chainId, backupId);
    if (backups.has(identity) || (parentBackupId !== null && !isId(parentBackupId))) fail();
    checkList(replicaRepositoryIds);
    placements += replicaRepositoryIds.length;
    if (placements > REFERENCE_LIMIT || !replicaRepositoryIds.every(isId)) fail();

    const replicas = [...new Set(replicaRepositoryIds)]
      .sort()
      .map((repositoryId): ReplicaAccess => ({
        repositoryId,
        status: access.get(key(destinationId, repositoryId)) ?? 'unknown',
      }));
    backups.set(identity, { parentBackupId, member: { backupId, replicas } });
  }
  return { targets, backups, inventoryComplete: inventory.inventoryComplete };
}

interface TraversalBudget {
  visits: number;
  replicas: number;
}

function assessPath(
  inventory: ReturnType<typeof indexInventory>,
  chainId: string,
  targetBackupId: string,
  budget: TraversalBudget,
): RestoreChainPath {
  const members: RestoreChainMember[] = [];
  const seen = new Set<string>();
  let backupId: string | null = targetBackupId;

  // Validate the entire ancestry before drawing a placement conclusion.
  while (backupId !== null) {
    if (++budget.visits > REFERENCE_LIMIT) fail();
    if (seen.has(backupId)) return { members, status: 'unknown', reason: 'cycle', backupId };
    const backup = inventory.backups.get(key(chainId, backupId));
    if (!backup) {
      const reason = members.length === 0 ? 'missing-target' : 'missing-parent';
      return { members, status: 'unknown', reason, backupId };
    }
    budget.replicas += backup.member.replicas.length;
    if (budget.replicas > REFERENCE_LIMIT) fail();
    seen.add(backupId);
    members.push(backup.member);
    backupId = backup.parentBackupId;
  }

  if (!inventory.inventoryComplete) {
    return { members, status: 'unknown', reason: 'incomplete-inventory' };
  }
  for (const member of members) {
    if (member.replicas.some((r) => r.status === 'reachable')) continue;
    if (member.replicas.some((r) => r.status === 'unknown')) {
      return {
        members,
        status: 'unknown',
        reason: 'unknown-reachability',
        backupId: member.backupId,
      };
    }
    return { members, status: 'placement-gap', firstInaccessibleBackupId: member.backupId };
  }
  return { members, status: 'fits' };
}

/** Compare the same declared restore targets across both revisions of the selected chain. */
export function reviewRestoreChainDestinationFit(
  input: RestoreChainDestinationFitInput,
): RestoreChainDestinationFitReport {
  if (!isRecord(input) || !isId(input.selectedChainId) || !isId(input.restoreDestinationId)) fail();
  const { selectedChainId, restoreDestinationId } = input;
  const base = indexInventory(input.base, restoreDestinationId);
  const head = indexInventory(input.head, restoreDestinationId);
  const retained = [...base.targets]
    .filter(
      ([identity, target]) => target.chainId === selectedChainId && head.targets.has(identity),
    )
    .map(([, target]) => target.backupId)
    .sort();

  const baseBudget = { visits: 0, replicas: 0 };
  const headBudget = { visits: 0, replicas: 0 };
  const targets = retained.map((targetBackupId): RestoreTargetAssessment => {
    const before = assessPath(base, selectedChainId, targetBackupId, baseBudget);
    const after = assessPath(head, selectedChainId, targetBackupId, headBudget);
    return {
      targetBackupId,
      base: before,
      head: after,
      newlyInaccessibleBackupId:
        before.status === 'fits' && after.status === 'placement-gap'
          ? after.firstInaccessibleBackupId
          : null,
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: RESTORE_CHAIN_DESTINATION_FIT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    selectedChainId,
    restoreDestinationId,
    baseInventoryComplete: base.inventoryComplete,
    headInventoryComplete: head.inventoryComplete,
    targets,
    limitations: [
      'These model_inferred observations rely on caller-supplied metadata and declared destination access.',
      'No restore drill, backup command, repository inspection or connectivity check was performed.',
      'Declared placement cannot establish backup execution, data integrity or recoverability.',
    ],
  };
}
