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

/** Reports offline gaps for every pinned primary and fallback. */
export function diagnosePinnedTierCapabilities(
  input: PinnedTierCapabilitiesInput,
): TierValidationDiagnostics {
  let valid = false;
  try {
    validatePinnedTierCapabilities(input);
    valid = true;
  } catch {
    // The authority's rejection is represented by validationError, never raw exception text.
  }

  const diagnostics: TierValidationGap[] = [];
  try {
    if (!input || !input.readback || !Array.isArray(input.readback.tiers)) {
      return { valid: false, diagnostics, validationError: 'validation-failed' };
    }
    const requirements = new Map<string, readonly ('streaming' | 'structuredOutput')[]>();
    if (Array.isArray(input.requirements)) {
      for (const requirement of input.requirements) {
        if (
          requirement &&
          typeof requirement.tier === 'string' &&
          Array.isArray(requirement.capabilities)
        ) {
          requirements.set(requirement.tier, requirement.capabilities);
        }
      }
    }
    for (const tier of input.readback.tiers) {
      if (!tier || typeof tier.tier !== 'string' || !Array.isArray(tier.members)) continue;
      const tierRecord = tier as TierReadbackSnapshot['tiers'][number];
      const needed = requirements.get(tierRecord.tier) ?? [];
      tierRecord.members.forEach((member, index) => {
        if (!member || typeof member.modelId !== 'string' || !Number.isInteger(member.modelVersion))
          return;
        const key = tierInventoryKey(member.modelId, member.modelVersion);
        const assignment = {
          tier: tierRecord.tier,
          position: index === 0 ? ('primary' as const) : ('fallback' as const),
          ...(index === 0 ? {} : { fallbackIndex: index }),
          tierInventoryKey: key,
          modelId: member.modelId,
          modelVersion: member.modelVersion,
        };
        const alias = input.aliases instanceof Map ? input.aliases.get(key) : undefined;
        if (!alias) {
          diagnostics.push({ code: 'missing-alias', ...assignment });
          return;
        }
        for (const capability of needed) {
          if (
            (capability === 'streaming' || capability === 'structuredOutput') &&
            alias.capabilities?.[capability] !== true
          ) {
            diagnostics.push({ code: 'missing-capability', ...assignment, capability });
          }
        }
      });
    }
  } catch {
    // Keep malformed snapshots opaque and keep validation failure explicit.
  }

  return valid
    ? { valid: true, diagnostics }
    : { valid: false, diagnostics, validationError: 'validation-failed' };
}
