import {
  assessRequiredChecks,
  type BaseBranchRulesProjection,
  type CheckInventory,
} from './required-checks.js';

export type ShipReadyCheckBinding = Readonly<{
  installationId: number;
  repositoryId: number;
  baseBranch: string;
  headSha: string;
}>;

export type ShipReadyCheckReaders = Readonly<{
  readRules(
    binding: Readonly<{ repositoryId: number; baseBranch: string }>,
  ): Promise<BaseBranchRulesProjection>;
  readChecks(headSha: string): Promise<CheckInventory>;
}>;

/** Compose the authorized rules and head inventory readers into a fail-closed assessment. */
export async function assessRequiredChecksFromReaders(
  input: ShipReadyCheckBinding,
  readers: ShipReadyCheckReaders,
) {
  // Capture before either reader can yield; later mutation of the caller's object cannot rebind it.
  const binding = Object.freeze({
    installationId: input.installationId,
    repositoryId: input.repositoryId,
    baseBranch: input.baseBranch,
    headSha: input.headSha,
  });
  const rulesBinding = Object.freeze({
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
  });
  const [rulesResult, checksResult] = await Promise.allSettled([
    readers.readRules(rulesBinding),
    readers.readChecks(binding.headSha),
  ]);
  return assessRequiredChecks(
    binding,
    rulesResult.status === 'fulfilled'
      ? { complete: true, value: rulesResult.value }
      : { complete: false },
    checksResult.status === 'fulfilled'
      ? { complete: true, value: checksResult.value }
      : { complete: false },
  );
}
