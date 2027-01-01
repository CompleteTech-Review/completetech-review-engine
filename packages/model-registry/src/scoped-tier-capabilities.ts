import { isDeepStrictEqual } from 'node:util';
import type {
  PinnedTierCapabilityRequirement,
  TrustedPinnedTierAlias,
} from './pinned-tier-capabilities.js';
import type { TierReadbackTier } from './tier-readback.js';
import {
  tierScopeInventoryKey,
  validateTierReadback,
  type TierMappingScope,
  type TierScopeMappingStore,
  type TierScopeReadbackInput,
  type TierScopeReadbackMapping,
  type TierScopeReadbackSnapshot,
} from './tier-scope-readback.js';
import {
  diagnosePinnedTierCapabilities,
  type TierValidationGap,
} from './tier-validation-diagnostics.js';

export interface ScopedTierCapabilitiesInput {
  readonly assignment: TierScopeReadbackInput;
  /** Independently supplied for each assigned agent, keyed by agent ID. */
  readonly requirementsByAgent: ReadonlyMap<string, readonly PinnedTierCapabilityRequirement[]>;
  /** Trusted records keyed by tierInventoryKey(modelId, modelVersion). */
  readonly aliases: ReadonlyMap<string, TrustedPinnedTierAlias>;
}

type ScopedTier = TierReadbackTier & { readonly sourceScope: TierMappingScope };

export type ScopedTierValidationGap = TierValidationGap &
  Omit<ScopedTier, 'members' | 'tier'> & { readonly agentId: string };

export type ScopedTierDiagnostics =
  | {
      readonly valid: true;
      readonly readback: TierScopeReadbackSnapshot;
      readonly diagnostics: readonly [];
    }
  | {
      readonly valid: false;
      readonly validationError: 'validation-failed';
      readonly diagnostics: readonly ScopedTierValidationGap[];
    };

function rejected(diagnostics: readonly ScopedTierValidationGap[] = []): ScopedTierDiagnostics {
  return { valid: false, validationError: 'validation-failed', diagnostics };
}

function hasCompleteRequirements({ assignment, requirementsByAgent }: ScopedTierCapabilitiesInput) {
  if (
    !(requirementsByAgent instanceof Map) ||
    requirementsByAgent.size !== assignment.groups.length
  )
    return false;
  for (const { agentId, mappings } of assignment.groups) {
    const requirements = requirementsByAgent.get(agentId);
    if (!Array.isArray(requirements) || requirements.length !== mappings.length) return false;
    const remaining = new Set(mappings.map(({ tier }) => tier));
    for (const { tier } of requirements) {
      if (!remaining.delete(tier)) return false;
    }
  }
  return true;
}

// Agents can share pins, but an immutable revision must have one meaning across reads.
function hasConsistentPins({ tenant, groups }: TierScopeReadbackSnapshot): boolean {
  const mappings = new Map<string, TierScopeReadbackMapping>();
  const pools = new Map<string, TierScopeReadbackMapping['members']>();
  for (const group of groups) {
    for (const pin of group.mappings) {
      const mappingKey = tierScopeInventoryKey(tenant, pin.id, pin.version);
      const poolKey = JSON.stringify([pin.poolId, pin.poolVersion]);
      if (mappings.has(mappingKey) && !isDeepStrictEqual(mappings.get(mappingKey), pin))
        return false;
      if (pools.has(poolKey) && !isDeepStrictEqual(pools.get(poolKey), pin.members)) return false;
      mappings.set(mappingKey, pin);
      pools.set(poolKey, pin.members);
    }
  }
  return true;
}

/** Validate one explicit assignment offline, keeping each agent's voting tiers together. */
export async function diagnoseScopedTierCapabilities(
  input: ScopedTierCapabilitiesInput,
  store: TierScopeMappingStore,
): Promise<ScopedTierDiagnostics> {
  try {
    // Pin the independent requirements and alias flags alongside the assignment before any read.
    const captured = structuredClone(input);
    if (!hasCompleteRequirements(captured)) return rejected();
    const { assignment, requirementsByAgent, aliases } = captured;
    const readback = await validateTierReadback(assignment, store);
    if (!hasConsistentPins(readback)) return rejected();

    const diagnostics: ScopedTierValidationGap[] = [];
    let valid = true;
    for (const { agentId, mappings } of readback.groups) {
      const tiers: ScopedTier[] = mappings.map(({ id, version, ...mapping }) => ({
        ...mapping,
        mappingId: id,
        mappingVersion: version,
      }));
      const result = diagnosePinnedTierCapabilities({
        readback: { tenant: readback.tenant, tiers },
        aliases,
        requirements: requirementsByAgent.get(agentId)!,
        vendorPairs: assignment.vendorPairs,
      });
      // Identity and independence failures need not have any reportable gaps.
      if (result.valid) continue;
      valid = false;
      const pins = new Map(tiers.map(({ members: _, ...pin }) => [pin.tier, pin]));
      for (const gap of result.diagnostics) {
        diagnostics.push({ agentId, ...pins.get(gap.tier)!, ...gap });
      }
    }
    return valid ? { valid: true, readback, diagnostics: [] } : rejected(diagnostics);
  } catch {
    // Failed readback and malformed input must not disclose store errors or partial groups.
    return rejected();
  }
}
