import type { IndependentVendorPair } from './independence.js';
import type {
  PinnedTierCapabilityRequirement,
  TrustedPinnedTierAlias,
} from './pinned-tier-capabilities.js';
import type { TierReadbackSnapshot } from './tier-readback.js';
import {
  diagnosePinnedTierCapabilities,
  type TierValidationDiagnostics,
  type TierValidationGap,
} from './tier-validation-diagnostics.js';

export interface TierCapabilityRepairImpactInput {
  readonly readback: TierReadbackSnapshot;
  /** Alias inventory before repair, keyed with tierInventoryKey(modelId, modelVersion). */
  readonly beforeAliases: ReadonlyMap<string, TrustedPinnedTierAlias>;
  /** Alias inventory after repair, keyed with tierInventoryKey(modelId, modelVersion). */
  readonly afterAliases: ReadonlyMap<string, TrustedPinnedTierAlias>;
  readonly requirements: readonly PinnedTierCapabilityRequirement[];
  readonly vendorPairs: readonly IndependentVendorPair[];
}

export interface TierValidationOutcome {
  readonly valid: boolean;
  /** Present when the final validator rejected input for any reason, including outside reportable gaps. */
  readonly validationError?: 'validation-failed';
}

export interface TierCapabilityRepairImpact {
  readonly before: TierValidationOutcome;
  readonly after: TierValidationOutcome;
  readonly cleared: readonly TierValidationGap[];
  readonly persisting: readonly TierValidationGap[];
  readonly introduced: readonly TierValidationGap[];
}

function gapKey(gap: TierValidationGap): string {
  return JSON.stringify([
    gap.code,
    gap.tier,
    gap.position,
    gap.fallbackIndex ?? null,
    gap.tierInventoryKey,
    gap.modelId,
    gap.modelVersion,
    gap.capability ?? null,
  ]);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareGaps(left: TierValidationGap, right: TierValidationGap): number {
  return (
    compareText(left.tier, right.tier) ||
    compareText(left.position, right.position) ||
    (left.fallbackIndex ?? 0) - (right.fallbackIndex ?? 0) ||
    compareText(left.modelId, right.modelId) ||
    left.modelVersion - right.modelVersion ||
    compareText(left.code, right.code) ||
    compareText(left.capability ?? '', right.capability ?? '')
  );
}

function toOutcome(result: TierValidationDiagnostics): TierValidationOutcome {
  return result.validationError === undefined
    ? Object.freeze({ valid: result.valid })
    : Object.freeze({ valid: result.valid, validationError: result.validationError });
}

function freezeGap(gap: TierValidationGap): TierValidationGap {
  return Object.freeze({ ...gap });
}

function indexGaps(diagnostics: readonly TierValidationGap[]): Map<string, TierValidationGap> {
  const indexed = new Map<string, TierValidationGap>();
  for (const gap of diagnostics) {
    const key = gapKey(gap);
    if (!indexed.has(key)) {
      indexed.set(key, freezeGap(gap));
    }
  }
  return indexed;
}

/**
 * Compares offline diagnosePinnedTierCapabilities results before and after
 * correcting an alias inventory for the same pinned tier readback.
 */
export function compareTierCapabilityRepairImpact(
  input: TierCapabilityRepairImpactInput,
): TierCapabilityRepairImpact {
  const before = diagnosePinnedTierCapabilities({
    readback: input.readback,
    aliases: input.beforeAliases,
    requirements: input.requirements,
    vendorPairs: input.vendorPairs,
  });
  const after = diagnosePinnedTierCapabilities({
    readback: input.readback,
    aliases: input.afterAliases,
    requirements: input.requirements,
    vendorPairs: input.vendorPairs,
  });

  const beforeGaps = indexGaps(before.diagnostics);
  const afterGaps = indexGaps(after.diagnostics);

  const cleared: TierValidationGap[] = [];
  const persisting: TierValidationGap[] = [];
  const introduced: TierValidationGap[] = [];

  for (const [key, gap] of beforeGaps) {
    if (afterGaps.has(key)) {
      persisting.push(gap);
    } else {
      cleared.push(gap);
    }
  }

  for (const [key, gap] of afterGaps) {
    if (!beforeGaps.has(key)) {
      introduced.push(gap);
    }
  }

  cleared.sort(compareGaps);
  persisting.sort(compareGaps);
  introduced.sort(compareGaps);

  return Object.freeze({
    before: toOutcome(before),
    after: toOutcome(after),
    cleared: Object.freeze(cleared),
    persisting: Object.freeze(persisting),
    introduced: Object.freeze(introduced),
  });
}
