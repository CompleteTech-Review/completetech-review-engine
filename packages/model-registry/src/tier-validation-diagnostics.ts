import {
  validatePinnedTierCapabilities,
  type PinnedTierCapabilitiesInput,
} from './pinned-tier-capabilities.js';
import { tierInventoryKey, type TierReadbackSnapshot } from './tier-readback.js';

export type TierValidationGap = Readonly<{
  code: 'missing-alias' | 'missing-capability';
  tier: string;
  position: 'primary' | 'fallback';
  fallbackIndex?: number;
  tierInventoryKey: string;
  modelId: string;
  modelVersion: number;
  capability?: 'streaming' | 'structuredOutput';
}>;

export interface TierValidationDiagnostics {
  readonly valid: boolean;
  readonly diagnostics: readonly TierValidationGap[];
  /** Present when the final validator rejected input for a reason beyond reportable gaps. */
  readonly validationError?: 'validation-failed';
}

function ownRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) throw new TypeError();
  return record;
}

function capture(input: PinnedTierCapabilitiesInput): PinnedTierCapabilitiesInput {
  if (!input) throw new TypeError();
  const rawReadback = input.readback;
  const rawAliases = input.aliases;
  const rawRequirements = input.requirements;
  const rawVendorPairs = input.vendorPairs;
  if (!rawReadback) throw new TypeError();
  const readback = ownRecord(rawReadback, ['tenant', 'tiers']);
  const rawTiers = readback.tiers;
  if (!Array.isArray(rawTiers)) throw new TypeError();
  const tiers = rawTiers.map((rawTier) => {
    const tier = ownRecord(rawTier, [
      'tier',
      'mappingId',
      'mappingVersion',
      'poolId',
      'poolVersion',
      'members',
    ]);
    const rawMembers = tier.members;
    if (!Array.isArray(rawMembers)) throw new TypeError();
    return {
      tier: tier.tier,
      mappingId: tier.mappingId,
      mappingVersion: tier.mappingVersion,
      poolId: tier.poolId,
      poolVersion: tier.poolVersion,
      members: rawMembers.map((rawMember) => {
        const member = ownRecord(rawMember, [
          'modelId',
          'modelVersion',
          'modelIdentity',
          'providerFingerprint',
        ]);
        return {
          modelId: member.modelId,
          modelVersion: member.modelVersion,
          modelIdentity: member.modelIdentity,
          providerFingerprint: member.providerFingerprint,
        };
      }),
    };
  });
  if (
    !(rawAliases instanceof Map) ||
    !Array.isArray(rawRequirements) ||
    !Array.isArray(rawVendorPairs)
  )
    throw new TypeError();

  const aliases = new Map<string, unknown>();
  for (const [key, rawAlias] of rawAliases.entries()) {
    const alias = ownRecord(rawAlias, [
      'alias',
      'modelIdentity',
      'providerFingerprint',
      'capabilities',
    ]);
    const capabilities = ownRecord(alias.capabilities, ['streaming', 'structuredOutput']);
    aliases.set(key, {
      alias: alias.alias,
      modelIdentity: alias.modelIdentity,
      providerFingerprint: alias.providerFingerprint,
      capabilities: {
        streaming: capabilities.streaming,
        structuredOutput: capabilities.structuredOutput,
      },
    });
  }
  const requirements = rawRequirements.map((raw) => {
    const requirement = ownRecord(raw, ['tier', 'capabilities']);
    const capabilities = requirement.capabilities;
    if (!Array.isArray(capabilities)) throw new TypeError();
    return { tier: requirement.tier, capabilities: [...capabilities] };
  });
  const vendorPairs = rawVendorPairs.map((raw) => {
    const pair = ownRecord(raw, ['first', 'second']);
    return { first: pair.first, second: pair.second };
  });

  return {
    readback: { tenant: readback.tenant, tiers } as TierReadbackSnapshot,
    aliases: aliases as PinnedTierCapabilitiesInput['aliases'],
    requirements: requirements as PinnedTierCapabilitiesInput['requirements'],
    vendorPairs: vendorPairs as PinnedTierCapabilitiesInput['vendorPairs'],
  };
}

/** Reports offline gaps for every pinned primary and fallback. */
export function diagnosePinnedTierCapabilities(
  input: PinnedTierCapabilitiesInput,
): TierValidationDiagnostics {
  let snapshot: PinnedTierCapabilitiesInput;
  try {
    snapshot = capture(input);
  } catch {
    return { valid: false, diagnostics: [], validationError: 'validation-failed' };
  }

  let valid = false;
  try {
    validatePinnedTierCapabilities(snapshot);
    valid = true;
  } catch {
    // Keep the public failure vocabulary stable and never include exception details.
  }

  const requirements = new Map<string, Set<'streaming' | 'structuredOutput'>>();
  for (const requirement of snapshot.requirements) {
    requirements.set(requirement.tier, new Set(requirement.capabilities));
  }
  const diagnostics: TierValidationGap[] = [];
  for (const tier of snapshot.readback.tiers) {
    const needed = requirements.get(tier.tier) ?? new Set();
    tier.members.forEach((member, index) => {
      const key = tierInventoryKey(member.modelId, member.modelVersion);
      const assignment = {
        tier: tier.tier,
        position: index === 0 ? ('primary' as const) : ('fallback' as const),
        ...(index === 0 ? {} : { fallbackIndex: index }),
        tierInventoryKey: key,
        modelId: member.modelId,
        modelVersion: member.modelVersion,
      };
      const alias = snapshot.aliases.get(key);
      if (!alias) {
        diagnostics.push({ code: 'missing-alias', ...assignment });
        return;
      }
      for (const capability of needed) {
        if (alias.capabilities?.[capability] !== true) {
          diagnostics.push({ code: 'missing-capability', ...assignment, capability });
        }
      }
    });
  }

  return valid
    ? { valid: true, diagnostics }
    : { valid: false, diagnostics, validationError: 'validation-failed' };
}
