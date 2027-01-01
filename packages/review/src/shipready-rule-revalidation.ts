import {
  assessRequiredChecks,
  type BaseBranchRulesProjection,
  type CheckInventory,
} from './required-checks.js';
import type { ShipReadyCheckBinding } from './shipready-check-snapshot.js';

export type ShipReadyRuleSnapshot = Readonly<
  { complete: true; value: BaseBranchRulesProjection } | { complete: false }
>;

export type ShipReadyRuleRevalidationReaders = Readonly<{
  readBinding(): Promise<ShipReadyCheckBinding>;
  readRules(
    binding: Readonly<{ repositoryId: number; baseBranch: string }>,
  ): Promise<ShipReadyRuleSnapshot>;
  readChecks(headSha: string): Promise<CheckInventory>;
}>;

export type ShipReadyCheckInventorySnapshot = Readonly<
  { complete: true; value: CheckInventory } | { complete: false }
>;

export type ShipReadyCheckCoverageRevalidationReaders = Readonly<
  Omit<ShipReadyRuleRevalidationReaders, 'readChecks'> & {
    readChecks(headSha: string): Promise<ShipReadyCheckInventorySnapshot>;
  }
>;

type Requirement = BaseBranchRulesProjection['requirements'][number];

function unknownAssessment(): ReturnType<typeof assessRequiredChecks> {
  return { status: 'unknown', checks: [] };
}

function isValidBinding(binding: ShipReadyCheckBinding): boolean {
  if (typeof binding !== 'object' || binding === null) return false;
  return (
    assessRequiredChecks(
      binding,
      {
        complete: true,
        value: {
          repositoryId: binding.repositoryId,
          baseBranch: binding.baseBranch,
          requirements: [],
        },
      },
      {
        complete: true,
        value: {
          installationId: binding.installationId,
          repositoryId: binding.repositoryId,
          headSha: binding.headSha,
          runs: [],
        },
      },
    ).status !== 'unknown'
  );
}

function isValidRulesSnapshot(
  binding: ShipReadyCheckBinding,
  snapshot: unknown,
): snapshot is Readonly<{ complete: true; value: BaseBranchRulesProjection }> {
  if (typeof snapshot !== 'object' || snapshot === null) return false;
  const candidate = snapshot as ShipReadyRuleSnapshot;
  if (candidate.complete !== true) return false;
  return (
    assessRequiredChecks(binding, candidate, {
      complete: true,
      value: {
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        runs: [],
      },
    }).status !== 'unknown'
  );
}

function matchesBinding(expected: ShipReadyCheckBinding, observed: ShipReadyCheckBinding): boolean {
  return (
    observed.installationId === expected.installationId &&
    observed.repositoryId === expected.repositoryId &&
    observed.baseBranch === expected.baseBranch &&
    observed.headSha === expected.headSha
  );
}

function requirementKey(entry: Requirement): string {
  return JSON.stringify([
    entry.context,
    entry.integrationId,
    entry.rulesetId,
    entry.rulesetSourceType,
    entry.rulesetSource,
  ]);
}

function sameRequirements(
  expected: BaseBranchRulesProjection['requirements'],
  observed: BaseBranchRulesProjection['requirements'],
): boolean {
  if (expected.length !== observed.length) return false;
  const counts = new Map<string, number>();
  for (const entry of expected) {
    const key = requirementKey(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const entry of observed) {
    const key = requirementKey(entry);
    const remaining = counts.get(key);
    if (remaining === undefined || remaining === 0) return false;
    counts.set(key, remaining - 1);
  }
  return true;
}

async function observe<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return structuredClone(await read());
  } catch {
    return undefined;
  }
}

/**
 * Assess required checks only when both the authorized pull request binding
 * and the complete base-branch requirement snapshot stay unchanged across the
 * check inventory read.
 */
async function assessWithRuleRevalidation(
  input: ShipReadyCheckBinding,
  readers: ShipReadyCheckCoverageRevalidationReaders,
) {
  let binding: ShipReadyCheckBinding;
  try {
    const cloned = structuredClone(input);
    if (!isValidBinding(cloned)) return unknownAssessment();
    binding = Object.freeze({
      installationId: cloned.installationId,
      repositoryId: cloned.repositoryId,
      baseBranch: cloned.baseBranch,
      headSha: cloned.headSha,
    });
  } catch {
    return unknownAssessment();
  }

  const beforeBinding = await observe(() => readers.readBinding());
  if (!beforeBinding || !isValidBinding(beforeBinding) || !matchesBinding(binding, beforeBinding)) {
    return unknownAssessment();
  }

  const rulesBinding = Object.freeze({
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
  });

  const beforeRules = await observe(() => readers.readRules(rulesBinding));
  if (!isValidRulesSnapshot(binding, beforeRules)) {
    return unknownAssessment();
  }

  const checksSnapshot = await observe(() => readers.readChecks(binding.headSha));
  if (!checksSnapshot) {
    return unknownAssessment();
  }

  const afterRules = await observe(() => readers.readRules(rulesBinding));
  if (!isValidRulesSnapshot(binding, afterRules)) {
    return unknownAssessment();
  }
  if (!sameRequirements(beforeRules.value.requirements, afterRules.value.requirements)) {
    return unknownAssessment();
  }

  const afterBinding = await observe(() => readers.readBinding());
  if (!afterBinding || !isValidBinding(afterBinding) || !matchesBinding(binding, afterBinding)) {
    return unknownAssessment();
  }

  return assessRequiredChecks(binding, beforeRules, checksSnapshot);
}

/** Preserve the legacy complete-inventory reader contract. */
export async function assessRequiredChecksWithRuleRevalidation(
  input: ShipReadyCheckBinding,
  readers: ShipReadyRuleRevalidationReaders,
) {
  return assessWithRuleRevalidation(input, {
    ...readers,
    readChecks: async (headSha) => ({ complete: true, value: await readers.readChecks(headSha) }),
  });
}

/** Revalidate rules and the binding while preserving explicit check coverage completeness. */
export async function assessRequiredChecksWithCheckCoverageRevalidation(
  input: ShipReadyCheckBinding,
  readers: ShipReadyCheckCoverageRevalidationReaders,
) {
  return assessWithRuleRevalidation(input, readers);
}
