import {
  validatePinnedTierCapabilities,
  type PinnedTierCapabilityRequirement,
  type TrustedPinnedTierAlias,
} from './pinned-tier-capabilities.js';
import type { IndependentVendorPair } from './independence.js';
import {
  validateTierReadback,
  type TierMappingReadStore,
  type TierReadbackInput,
  type TierReadbackSnapshot,
} from './tier-readback.js';

/** Internal composition input. Its vendor requirements apply to both validations. */
export interface TierCapabilitySnapshotInput extends TierReadbackInput {
  readonly aliases: ReadonlyMap<string, TrustedPinnedTierAlias>;
  readonly requirements: readonly PinnedTierCapabilityRequirement[];
}

export interface TierCapabilitySnapshot {
  readonly readback: TierReadbackSnapshot;
  readonly capabilities: ReturnType<typeof validatePinnedTierCapabilities>;
}

/**
 * Captures all independently supplied registry inputs before the first store read,
 * then validates readback and capabilities using that one detached snapshot.
 */
export async function validateTierCapabilitySnapshot(
  input: TierCapabilitySnapshotInput,
  store: TierMappingReadStore,
): Promise<TierCapabilitySnapshot> {
  if (!input || !(input.aliases instanceof Map) || !Array.isArray(input.requirements)) {
    throw new TypeError('Invalid tier capability snapshot input');
  }

  const aliases = new Map<string, TrustedPinnedTierAlias>();
  for (const [key, value] of input.aliases) {
    if (value && typeof value === 'object') {
      aliases.set(key, {
        alias: value.alias,
        modelIdentity: value.modelIdentity,
        providerFingerprint: value.providerFingerprint,
        capabilities:
          value.capabilities && typeof value.capabilities === 'object'
            ? {
                streaming: value.capabilities.streaming,
                structuredOutput: value.capabilities.structuredOutput,
              }
            : value.capabilities,
      });
    } else {
      aliases.set(key, value);
    }
  }

  const requirements = input.requirements.map((requirement) =>
    requirement && typeof requirement === 'object'
      ? {
          tier: requirement.tier,
          capabilities: Array.isArray(requirement.capabilities)
            ? [...requirement.capabilities]
            : requirement.capabilities,
        }
      : requirement,
  );
  const vendorPairs: IndependentVendorPair[] = input.vendorPairs.map((pair) =>
    pair && typeof pair === 'object' ? { first: pair.first, second: pair.second } : pair,
  );
  const readbackInput: TierReadbackInput = {
    tenant: input.tenant,
    mappings: input.mappings,
    inventory: input.inventory,
    vendorPairs,
  };

  const readback = await validateTierReadback(readbackInput, store);
  const capabilities = validatePinnedTierCapabilities({
    readback,
    aliases,
    requirements,
    vendorPairs,
  });
  return Object.freeze({ readback, capabilities });
}
