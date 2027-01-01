import { buildProbeGapInventory, type ProbeGapInventory } from './probe-gap-inventory.js';
import type { ProbeRequirementBatchInput } from './probe-requirement-batch.js';
import type { ProbeRequirementCapability, ProbeRequirementTarget } from './probe-requirements.js';

const CAPABILITY_ORDER: readonly ProbeRequirementCapability[] = [
  'structuredOutput',
  'toolCalls',
  'context',
];

const CAPABILITY_RANK = new Map<ProbeRequirementCapability, number>(
  CAPABILITY_ORDER.map((capability, index) => [capability, index]),
);

export type TierProbeCheckStatus = 'verified' | 'missing' | 'insufficient';

export type TierProbeRevisionTransition =
  | 'stillVerified'
  | 'nowVerified'
  | 'stillMissing'
  | 'newlyMissing'
  | 'stillInsufficient'
  | 'newlyInsufficient'
  | 'removedOrRetargeted'
  | 'introducedVerified';

export interface TierProbeRevisionComparisonInput {
  readonly before: ProbeRequirementBatchInput;
  readonly after: ProbeRequirementBatchInput;
}

export interface TierProbeRevisionEntry {
  readonly target: ProbeRequirementTarget;
  readonly alias: string;
  readonly capability: ProbeRequirementCapability;
  readonly requiredContextTokens?: number;
  readonly beforeStatus: TierProbeCheckStatus | null;
  readonly afterStatus: TierProbeCheckStatus | null;
  readonly transition: TierProbeRevisionTransition;
}

export interface TierProbeRevisionComparison {
  readonly tenantId: string;
  readonly satisfied: boolean;
  readonly before: ProbeGapInventory;
  readonly after: ProbeGapInventory;
  readonly entries: readonly TierProbeRevisionEntry[];
  readonly newlyMissing: readonly TierProbeRevisionEntry[];
  readonly stillMissing: readonly TierProbeRevisionEntry[];
  readonly newlyInsufficient: readonly TierProbeRevisionEntry[];
  readonly stillInsufficient: readonly TierProbeRevisionEntry[];
  readonly nowVerified: readonly TierProbeRevisionEntry[];
  readonly removedOrRetargeted: readonly TierProbeRevisionEntry[];
  readonly introducedVerified: readonly TierProbeRevisionEntry[];
  readonly unresolved: readonly TierProbeRevisionEntry[];
}

interface IndexedCheck {
  readonly target: ProbeRequirementTarget;
  readonly alias: string;
  readonly capability: ProbeRequirementCapability;
  readonly requiredContextTokens?: number;
  readonly status: TierProbeCheckStatus;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareEntries(left: TierProbeRevisionEntry, right: TierProbeRevisionEntry): number {
  return (
    compareStrings(left.target.modelId, right.target.modelId) ||
    left.target.modelVersion - right.target.modelVersion ||
    compareStrings(left.target.connectionId, right.target.connectionId) ||
    left.target.connectionVersion - right.target.connectionVersion ||
    compareStrings(left.alias, right.alias) ||
    (CAPABILITY_RANK.get(left.capability) ?? 0) - (CAPABILITY_RANK.get(right.capability) ?? 0) ||
    (left.requiredContextTokens ?? 0) - (right.requiredContextTokens ?? 0)
  );
}

function checkKey(
  target: ProbeRequirementTarget,
  alias: string,
  capability: ProbeRequirementCapability,
  requiredContextTokens: number | undefined,
): string {
  return JSON.stringify([
    target.modelId,
    target.modelVersion,
    target.connectionId,
    target.connectionVersion,
    alias,
    capability,
    requiredContextTokens ?? null,
  ]);
}

function normalizeRequirements(requirements: ProbeRequirementBatchInput['requirements']): string {
  return JSON.stringify(
    [...requirements]
      .map((requirement) => ({
        alias: requirement.alias,
        capabilities: [...requirement.capabilities].sort(compareStrings),
        requiredProbeCapabilities: [...requirement.requiredProbeCapabilities].sort(
          (left, right) => (CAPABILITY_RANK.get(left) ?? 0) - (CAPABILITY_RANK.get(right) ?? 0),
        ),
        requiredContextTokens: requirement.requiredContextTokens ?? null,
      }))
      .sort((left, right) => compareStrings(left.alias, right.alias)),
  );
}

function indexChecks(
  inventory: ProbeGapInventory,
  requirements: ProbeRequirementBatchInput['requirements'],
): Map<string, IndexedCheck> {
  const contextLimitsByAlias = new Map<string, number>();
  for (const requirement of requirements) {
    if (requirement.requiredContextTokens !== undefined) {
      contextLimitsByAlias.set(requirement.alias, requirement.requiredContextTokens);
    }
  }

  const indexed = new Map<string, IndexedCheck>();
  for (const route of inventory.validation.routes) {
    for (const check of route.checks) {
      const requiredContextTokens =
        check.capability === 'context' ? contextLimitsByAlias.get(route.alias) : undefined;
      const key = checkKey(route.target, route.alias, check.capability, requiredContextTokens);
      indexed.set(key, {
        target: route.target,
        alias: route.alias,
        capability: check.capability,
        ...(requiredContextTokens === undefined ? {} : { requiredContextTokens }),
        status: check.status,
      });
    }
  }
  return indexed;
}

function classifyTransition(
  beforeStatus: TierProbeCheckStatus | null,
  afterStatus: TierProbeCheckStatus | null,
): TierProbeRevisionTransition {
  if (afterStatus === null) return 'removedOrRetargeted';
  if (beforeStatus === null) {
    if (afterStatus === 'verified') return 'introducedVerified';
    return afterStatus === 'missing' ? 'newlyMissing' : 'newlyInsufficient';
  }
  if (afterStatus === 'verified') {
    return beforeStatus === 'verified' ? 'stillVerified' : 'nowVerified';
  }
  if (afterStatus === 'missing') {
    return beforeStatus === 'missing' ? 'stillMissing' : 'newlyMissing';
  }
  return beforeStatus === 'insufficient' ? 'stillInsufficient' : 'newlyInsufficient';
}

/**
 * Compare two offline probe snapshots for one tenant and identical alias
 * requirements without activating routes, invoking vendors, or exposing raw
 * probe payloads.
 *
 * Calls buildProbeGapInventory on both inputs so schema validation, alias
 * resolution errors, model route mismatches, and the authoritative `satisfied`
 * decision are preserved unchanged. Checks are matched by exact target revision,
 * alias, capability, and requested context threshold so a removed or retargeted
 * alias never counts as a repaired (`nowVerified`) capability.
 */
export function compareTierProbeRevisions(
  input: TierProbeRevisionComparisonInput,
): TierProbeRevisionComparison {
  if (!input || !input.before || !input.after) {
    throw new TypeError('Invalid probe revision comparison input');
  }

  const before = buildProbeGapInventory(input.before);
  const after = buildProbeGapInventory(input.after);

  if (input.before.tenantId !== input.after.tenantId) {
    throw new TypeError('Probe revision comparison requires a single tenant');
  }
  if (
    normalizeRequirements(input.before.requirements) !==
    normalizeRequirements(input.after.requirements)
  ) {
    throw new TypeError('Probe revision comparison requires identical alias requirements');
  }

  const beforeChecks = indexChecks(before, input.before.requirements);
  const afterChecks = indexChecks(after, input.after.requirements);
  const allKeys = new Set<string>([...beforeChecks.keys(), ...afterChecks.keys()]);

  const entries: TierProbeRevisionEntry[] = [];
  for (const key of allKeys) {
    const beforeCheck = beforeChecks.get(key);
    const afterCheck = afterChecks.get(key);
    const sample = afterCheck ?? beforeCheck!;
    const beforeStatus = beforeCheck?.status ?? null;
    const afterStatus = afterCheck?.status ?? null;
    entries.push(
      Object.freeze({
        target: Object.freeze({ ...sample.target }),
        alias: sample.alias,
        capability: sample.capability,
        ...(sample.requiredContextTokens === undefined
          ? {}
          : { requiredContextTokens: sample.requiredContextTokens }),
        beforeStatus,
        afterStatus,
        transition: classifyTransition(beforeStatus, afterStatus),
      }),
    );
  }

  entries.sort(compareEntries);

  const newlyMissing = entries.filter((entry) => entry.transition === 'newlyMissing');
  const stillMissing = entries.filter((entry) => entry.transition === 'stillMissing');
  const newlyInsufficient = entries.filter((entry) => entry.transition === 'newlyInsufficient');
  const stillInsufficient = entries.filter((entry) => entry.transition === 'stillInsufficient');
  const nowVerified = entries.filter((entry) => entry.transition === 'nowVerified');
  const removedOrRetargeted = entries.filter((entry) => entry.transition === 'removedOrRetargeted');
  const introducedVerified = entries.filter((entry) => entry.transition === 'introducedVerified');
  const unresolved = entries.filter(
    (entry) => entry.afterStatus === 'missing' || entry.afterStatus === 'insufficient',
  );

  return Object.freeze({
    tenantId: input.after.tenantId,
    satisfied: after.satisfied,
    before,
    after,
    entries: Object.freeze(entries),
    newlyMissing: Object.freeze(newlyMissing),
    stillMissing: Object.freeze(stillMissing),
    newlyInsufficient: Object.freeze(newlyInsufficient),
    stillInsufficient: Object.freeze(stillInsufficient),
    nowVerified: Object.freeze(nowVerified),
    removedOrRetargeted: Object.freeze(removedOrRetargeted),
    introducedVerified: Object.freeze(introducedVerified),
    unresolved: Object.freeze(unresolved),
  });
}
