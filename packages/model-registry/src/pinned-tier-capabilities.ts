import { z } from 'zod';
import {
  validateAliasPoolMapping,
  type AliasTierMapping,
  type TrustedAliasPoolSnapshotEntry,
} from './alias-pool-validation.js';
import type { IndependentVendorPair } from './independence.js';
import { tierInventoryKey, type TierReadbackSnapshot } from './tier-readback.js';

const capability = z.enum(['streaming', 'structuredOutput']);
const capabilityFlags = z.strictObject({ streaming: z.boolean(), structuredOutput: z.boolean() });
const trustedAlias = z.strictObject({
  alias: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,63}$/),
  modelIdentity: z.string().min(1).max(256),
  providerFingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  capabilities: capabilityFlags,
});
const tierRequirement = z.strictObject({
  tier: z.string().min(1).max(256),
  capabilities: z.array(capability).max(2),
});

export interface TrustedPinnedTierAlias {
  /** Alias assigned to this exact model ID and version. */
  readonly alias: string;
  /** Independently sourced canonical identity, checked against readback. */
  readonly modelIdentity: string;
  /** Independently sourced provider fingerprint, checked against readback. */
  readonly providerFingerprint: string;
  readonly capabilities: Readonly<{ streaming: boolean; structuredOutput: boolean }>;
}

export interface PinnedTierCapabilityRequirement {
  readonly tier: string;
  /** Applied to every versioned member in the tier, including fallbacks. */
  readonly capabilities: readonly ('streaming' | 'structuredOutput')[];
}

export interface PinnedTierCapabilitiesInput {
  readonly readback: TierReadbackSnapshot;
  /** Keys must be generated with tierInventoryKey(modelId, modelVersion). */
  readonly aliases: ReadonlyMap<string, TrustedPinnedTierAlias>;
  readonly requirements: readonly PinnedTierCapabilityRequirement[];
  readonly vendorPairs: readonly IndependentVendorPair[];
}

/**
 * Composes validated versioned tier readback with independently trusted alias and
 * capability data. It validates every primary and fallback and never activates routing.
 */
export function validatePinnedTierCapabilities(input: PinnedTierCapabilitiesInput) {
  if (
    !input ||
    !input.readback ||
    !Array.isArray(input.readback.tiers) ||
    !(input.aliases instanceof Map) ||
    !Array.isArray(input.requirements) ||
    !Array.isArray(input.vendorPairs)
  ) {
    throw new TypeError('Invalid pinned tier capability input');
  }

  const requirementsByTier = new Map<
    string,
    Readonly<{ streaming: boolean; structuredOutput: boolean }>
  >();
  for (const rawRequirement of input.requirements) {
    const requirement = tierRequirement.parse(rawRequirement);
    if (requirementsByTier.has(requirement.tier)) {
      throw new TypeError(`Duplicate capability requirements for tier: ${requirement.tier}`);
    }
    requirementsByTier.set(requirement.tier, {
      streaming: requirement.capabilities.includes('streaming'),
      structuredOutput: requirement.capabilities.includes('structuredOutput'),
    });
  }

  const tiers: AliasTierMapping[] = [];
  const aliasRequirements: { alias: string; capabilities: ('streaming' | 'structuredOutput')[] }[] =
    [];
  const trustedSnapshot = new Map<string, TrustedAliasPoolSnapshotEntry>();
  const readbackTiers = new Set<string>();

  for (const tier of input.readback.tiers) {
    if (readbackTiers.has(tier.tier)) {
      throw new TypeError(`Duplicate readback tier: ${tier.tier}`);
    }
    readbackTiers.add(tier.tier);
    const needed = requirementsByTier.get(tier.tier);
    if (!needed) throw new TypeError(`Missing requirements for tier: ${tier.tier}`);
    if (tier.members.length < 1) throw new TypeError(`Tier ${tier.tier} has no readback members`);

    const aliases: string[] = [];
    for (const member of tier.members) {
      const key = tierInventoryKey(member.modelId, member.modelVersion);
      const rawAlias = input.aliases.get(key);
      if (rawAlias === undefined) {
        throw new TypeError(`Missing alias data for ${member.modelId}@${member.modelVersion}`);
      }
      const trusted = trustedAlias.parse(rawAlias);
      if (trusted.modelIdentity !== member.modelIdentity) {
        throw new TypeError(
          `Canonical identity mismatch for ${member.modelId}@${member.modelVersion}`,
        );
      }
      if (trusted.providerFingerprint !== member.providerFingerprint) {
        throw new TypeError(
          `Provider fingerprint mismatch for ${member.modelId}@${member.modelVersion}`,
        );
      }
      aliases.push(trusted.alias);
      if (!trustedSnapshot.has(key)) {
        trustedSnapshot.set(key, {
          alias: trusted.alias,
          model: `${member.modelId}@${member.modelVersion}`,
          modelIdentity: trusted.modelIdentity,
          providerFingerprint: trusted.providerFingerprint,
          capabilities: trusted.capabilities,
        });
      } else if (trustedSnapshot.get(key)?.alias !== trusted.alias) {
        throw new TypeError(`Inconsistent alias for ${member.modelId}@${member.modelVersion}`);
      }
      aliasRequirements.push({
        alias: trusted.alias,
        capabilities: [
          ...(needed.streaming ? (['streaming'] as const) : []),
          ...(needed.structuredOutput ? (['structuredOutput'] as const) : []),
        ],
      });
    }

    tiers.push({ tier: tier.tier, primary: aliases[0]!, fallbacks: aliases.slice(1) });
  }

  for (const tier of requirementsByTier.keys()) {
    if (!readbackTiers.has(tier))
      throw new TypeError(`Requirements reference missing tier: ${tier}`);
  }

  return validateAliasPoolMapping({
    tiers,
    requirements: aliasRequirements,
    snapshot: [...trustedSnapshot.values()],
    vendorPairs: input.vendorPairs,
  });
}
