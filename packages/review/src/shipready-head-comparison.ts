import type { BaseBranchRulesProjection } from './required-checks.js';
import type { ShipReadyCheckBinding } from './shipready-check-snapshot.js';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
} from './shipready-rule-revalidation.js';

export type ShipReadyHeadSnapshot = Readonly<{
  binding: ShipReadyCheckBinding;
  readers: ShipReadyRuleRevalidationReaders;
}>;

export type ShipReadyRequirement = BaseBranchRulesProjection['requirements'][number];
export type ShipReadyCheckAssessment = Awaited<
  ReturnType<typeof assessRequiredChecksWithRuleRevalidation>
>;
export type ShipReadyCheckItemStatus = ShipReadyCheckAssessment['checks'][number]['status'];

export type ShipReadyCheckInventoryEntry = Readonly<{
  requirement: ShipReadyRequirement;
  status: ShipReadyCheckItemStatus;
}>;

export type ShipReadyChangedCheck = Readonly<{
  requirement: ShipReadyRequirement;
  beforeStatus: ShipReadyCheckItemStatus;
  afterStatus: ShipReadyCheckItemStatus;
}>;

export type ShipReadyHeadComparison = Readonly<
  | {
      status: 'compared';
      before: ShipReadyCheckAssessment;
      after: ShipReadyCheckAssessment;
      unchanged: readonly ShipReadyCheckInventoryEntry[];
      changed: readonly ShipReadyChangedCheck[];
      newlyRequired: readonly ShipReadyCheckInventoryEntry[];
      retired: readonly ShipReadyCheckInventoryEntry[];
    }
  | {
      status: 'withheld';
      reason: 'scope_mismatch' | 'unknown_assessment';
      before: ShipReadyCheckAssessment;
      after: ShipReadyCheckAssessment;
    }
>;

function unknownAssessment(): ShipReadyCheckAssessment {
  return { status: 'unknown', checks: [] };
}

function cloneBinding(input: unknown): ShipReadyCheckBinding | undefined {
  try {
    const cloned = structuredClone(input);
    if (typeof cloned !== 'object' || cloned === null) return undefined;
    const candidate = cloned as Partial<ShipReadyCheckBinding>;
    return Object.freeze({
      installationId: candidate.installationId as number,
      repositoryId: candidate.repositoryId as number,
      baseBranch: candidate.baseBranch as string,
      headSha: candidate.headSha as string,
    });
  } catch {
    return undefined;
  }
}

function sameScope(before: ShipReadyCheckBinding, after: ShipReadyCheckBinding): boolean {
  return (
    before.installationId === after.installationId &&
    before.repositoryId === after.repositoryId &&
    before.baseBranch === after.baseBranch
  );
}

function requirementKey(entry: ShipReadyRequirement): string {
  return JSON.stringify([
    entry.context,
    entry.integrationId,
    entry.rulesetId,
    entry.rulesetSourceType,
    entry.rulesetSource,
  ]);
}

function groupByIdentity(
  checks: ShipReadyCheckAssessment['checks'],
): Map<string, ShipReadyCheckInventoryEntry[]> {
  const grouped = new Map<string, ShipReadyCheckInventoryEntry[]>();
  for (const entry of checks) {
    const key = requirementKey(entry.requirement);
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.push(entry);
    } else {
      grouped.set(key, [entry]);
    }
  }
  return grouped;
}

/**
 * Compare required check outcomes across two review heads for the same
 * repository, installation, and base branch.
 *
 * Each snapshot is evaluated independently via
 * {@link assessRequiredChecksWithRuleRevalidation}. If either assessment is
 * unknown or the scopes differ, comparisons are withheld. This reports the
 * observed transition only and does not alter merge policy or publish a
 * verdict.
 */
export async function compareRequiredChecksAcrossHeads(
  before: ShipReadyHeadSnapshot,
  after: ShipReadyHeadSnapshot,
): Promise<ShipReadyHeadComparison> {
  const beforeBinding = cloneBinding(before?.binding);
  const afterBinding = cloneBinding(after?.binding);

  if (!beforeBinding || !afterBinding || !sameScope(beforeBinding, afterBinding)) {
    return {
      status: 'withheld',
      reason: 'scope_mismatch',
      before: unknownAssessment(),
      after: unknownAssessment(),
    };
  }

  const beforeAssessment = await assessRequiredChecksWithRuleRevalidation(
    beforeBinding,
    before.readers,
  );
  const afterAssessment = await assessRequiredChecksWithRuleRevalidation(
    afterBinding,
    after.readers,
  );

  if (beforeAssessment.status === 'unknown' || afterAssessment.status === 'unknown') {
    return {
      status: 'withheld',
      reason: 'unknown_assessment',
      before: beforeAssessment,
      after: afterAssessment,
    };
  }

  const beforeByKey = groupByIdentity(beforeAssessment.checks);
  const afterByKey = groupByIdentity(afterAssessment.checks);
  const keys = Array.from(new Set([...beforeByKey.keys(), ...afterByKey.keys()])).sort();

  const unchanged: ShipReadyCheckInventoryEntry[] = [];
  const changed: ShipReadyChangedCheck[] = [];
  const newlyRequired: ShipReadyCheckInventoryEntry[] = [];
  const retired: ShipReadyCheckInventoryEntry[] = [];

  for (const key of keys) {
    const beforeEntries = beforeByKey.get(key) ?? [];
    const afterEntries = afterByKey.get(key) ?? [];
    const pairedCount = Math.min(beforeEntries.length, afterEntries.length);

    for (let index = 0; index < pairedCount; index += 1) {
      const beforeEntry = beforeEntries[index]!;
      const afterEntry = afterEntries[index]!;
      if (beforeEntry.status === afterEntry.status) {
        unchanged.push(afterEntry);
      } else {
        changed.push({
          requirement: afterEntry.requirement,
          beforeStatus: beforeEntry.status,
          afterStatus: afterEntry.status,
        });
      }
    }

    for (let index = pairedCount; index < afterEntries.length; index += 1) {
      newlyRequired.push(afterEntries[index]!);
    }

    for (let index = pairedCount; index < beforeEntries.length; index += 1) {
      retired.push(beforeEntries[index]!);
    }
  }

  return {
    status: 'compared',
    before: beforeAssessment,
    after: afterAssessment,
    unchanged,
    changed,
    newlyRequired,
    retired,
  };
}
