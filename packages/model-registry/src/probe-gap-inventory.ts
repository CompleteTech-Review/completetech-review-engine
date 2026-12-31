import {
  validateProbeRequirementBatch,
  type ProbeRequirementBatchInput,
  type ProbeRequirementBatchResult,
} from './probe-requirement-batch.js';
import type { ProbeRequirementCapability, ProbeRequirementTarget } from './probe-requirements.js';

const CAPABILITY_ORDER: readonly ProbeRequirementCapability[] = [
  'structuredOutput',
  'toolCalls',
  'context',
];

const CAPABILITY_RANK = new Map<ProbeRequirementCapability, number>(
  CAPABILITY_ORDER.map((capability, index) => [capability, index]),
);

export interface ProbeGapRequest {
  readonly alias: string;
  readonly requiredContextTokens?: number;
}

export interface ProbeGapCapabilityGroup {
  readonly capability: ProbeRequirementCapability;
  readonly requests: readonly ProbeGapRequest[];
}

export interface ProbeGapTargetInventory {
  readonly target: ProbeRequirementTarget;
  readonly missing: readonly ProbeGapCapabilityGroup[];
  readonly insufficient: readonly ProbeGapCapabilityGroup[];
}

export interface ProbeGapInventory {
  readonly satisfied: boolean;
  readonly validation: ProbeRequirementBatchResult;
  readonly targets: readonly ProbeGapTargetInventory[];
}

interface MutableTargetBucket {
  target: ProbeRequirementTarget;
  missing: Map<ProbeRequirementCapability, ProbeGapRequest[]>;
  insufficient: Map<ProbeRequirementCapability, ProbeGapRequest[]>;
}

function targetKey(target: ProbeRequirementTarget): string {
  return JSON.stringify([
    target.modelId,
    target.modelVersion,
    target.connectionId,
    target.connectionVersion,
  ]);
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareTargets(left: ProbeRequirementTarget, right: ProbeRequirementTarget): number {
  return (
    compareStrings(left.modelId, right.modelId) ||
    left.modelVersion - right.modelVersion ||
    compareStrings(left.connectionId, right.connectionId) ||
    left.connectionVersion - right.connectionVersion
  );
}

function compareRequests(left: ProbeGapRequest, right: ProbeGapRequest): number {
  return (
    compareStrings(left.alias, right.alias) ||
    (left.requiredContextTokens ?? 0) - (right.requiredContextTokens ?? 0)
  );
}

function freezeCapabilityGroups(
  groups: Map<ProbeRequirementCapability, ProbeGapRequest[]>,
): readonly ProbeGapCapabilityGroup[] {
  const entries = [...groups.entries()].sort(
    ([left], [right]) => (CAPABILITY_RANK.get(left) ?? 0) - (CAPABILITY_RANK.get(right) ?? 0),
  );
  return Object.freeze(
    entries.map(([capability, requests]) =>
      Object.freeze({
        capability,
        requests: Object.freeze(
          [...requests].sort(compareRequests).map((request) => Object.freeze({ ...request })),
        ),
      }),
    ),
  );
}

/**
 * Derive a deterministic, offline gap inventory from validateProbeRequirementBatch.
 *
 * Input assumptions match validateProbeRequirementBatch: the caller supplies a
 * tenant-scoped UUID (not authenticated here), complete alias requirements,
 * an exact-version snapshot, and observations. The returned `validation` and
 * `satisfied` fields remain the authoritative admission result; `targets` only
 * groups unsatisfied (`missing` or `insufficient`) checks by exact target
 * identity. This helper does not schedule probes or modify routing.
 */
export function buildProbeGapInventory(input: ProbeRequirementBatchInput): ProbeGapInventory {
  const validation = validateProbeRequirementBatch(input);
  if (validation.satisfied) {
    return Object.freeze({
      satisfied: true,
      validation,
      targets: Object.freeze([]),
    });
  }

  const contextLimitsByAlias = new Map<string, number>();
  for (const requirement of input.requirements) {
    if (requirement.requiredContextTokens !== undefined) {
      contextLimitsByAlias.set(requirement.alias, requirement.requiredContextTokens);
    }
  }

  const buckets = new Map<string, MutableTargetBucket>();
  for (const route of validation.routes) {
    for (const check of route.checks) {
      if (check.status === 'verified') continue;

      const key = targetKey(route.target);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          target: route.target,
          missing: new Map(),
          insufficient: new Map(),
        };
        buckets.set(key, bucket);
      }

      const statusMap = check.status === 'missing' ? bucket.missing : bucket.insufficient;
      const requests = statusMap.get(check.capability) ?? [];
      const requiredContextTokens =
        check.capability === 'context' ? contextLimitsByAlias.get(route.alias) : undefined;
      requests.push(
        requiredContextTokens === undefined
          ? { alias: route.alias }
          : { alias: route.alias, requiredContextTokens },
      );
      statusMap.set(check.capability, requests);
    }
  }

  const targets = [...buckets.values()]
    .sort((left, right) => compareTargets(left.target, right.target))
    .map((bucket) =>
      Object.freeze({
        target: Object.freeze({ ...bucket.target }),
        missing: freezeCapabilityGroups(bucket.missing),
        insufficient: freezeCapabilityGroups(bucket.insufficient),
      }),
    );

  return Object.freeze({
    satisfied: validation.satisfied,
    validation,
    targets: Object.freeze(targets),
  });
}
