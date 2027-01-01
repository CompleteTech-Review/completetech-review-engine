import {
  diagnosePinnedTierCapabilities,
  type TierValidationDiagnostics,
  type TierValidationGap,
} from './tier-validation-diagnostics.js';
import type { PinnedTierCapabilitiesInput } from './pinned-tier-capabilities.js';
import { tierInventoryKey, type TierReadbackTier } from './tier-readback.js';

export interface TierGapRelocationInput {
  /** The caller attests that both independently supplied snapshots share one mapping scope. */
  readonly sameMappingScope: boolean;
}

export type ComparedTierGap = TierValidationGap & {
  readonly beforePosition?: TierValidationGap['position'];
  readonly beforeFallbackIndex?: number;
  readonly afterPosition?: TierValidationGap['position'];
  readonly afterFallbackIndex?: number;
};

export interface TierGapRelocationComparison {
  readonly before: TierValidationDiagnostics;
  readonly after: TierValidationDiagnostics;
  readonly persistent: readonly (ComparedTierGap & {
    readonly beforePosition: TierValidationGap['position'];
    readonly afterPosition: TierValidationGap['position'];
    readonly moved: boolean;
  })[];
  readonly introduced: readonly ComparedTierGap[];
  readonly noLongerReported: readonly (ComparedTierGap & {
    readonly reason: 'member-removed' | 'gap-no-longer-diagnosed';
  })[];
  /** A failed validation with no attributable diagnostic cannot be explained by this projection. */
  readonly inconclusive: Readonly<{ before: boolean; after: boolean }>;
}

const diagnosticKey = (gap: TierValidationGap): string =>
  JSON.stringify([gap.tier, gap.modelId, gap.modelVersion, gap.code, gap.capability ?? null]);

function memberRemains(input: PinnedTierCapabilitiesInput, gap: TierValidationGap): boolean {
  if (!input?.readback || !Array.isArray(input.readback.tiers)) return false;
  const tier = input.readback.tiers.find((candidate) => candidate?.tier === gap.tier);
  return Boolean(
    tier?.members?.some(
      (member: TierReadbackTier['members'][number]) =>
        tierInventoryKey(member.modelId, member.modelVersion) === gap.tierInventoryKey,
    ),
  );
}

/** Compares diagnostics across caller-attested same-scope snapshots; validation remains authoritative. */
export function comparePinnedTierCapabilityGaps(
  beforeInput: PinnedTierCapabilitiesInput,
  afterInput: PinnedTierCapabilitiesInput,
  input: TierGapRelocationInput,
): TierGapRelocationComparison {
  if (input?.sameMappingScope !== true) {
    throw new TypeError('Invalid tier gap relocation comparison');
  }
  if (
    typeof beforeInput?.readback?.tenant === 'string' &&
    typeof afterInput?.readback?.tenant === 'string' &&
    beforeInput.readback.tenant !== afterInput.readback.tenant
  ) {
    throw new TypeError('Invalid tier gap relocation comparison');
  }

  const before = diagnosePinnedTierCapabilities(beforeInput);
  const after = diagnosePinnedTierCapabilities(afterInput);
  const beforeByKey = new Map(before.diagnostics.map((gap) => [diagnosticKey(gap), gap]));
  const afterByKey = new Map(after.diagnostics.map((gap) => [diagnosticKey(gap), gap]));

  const persistent = after.diagnostics.flatMap((gap) => {
    const old = beforeByKey.get(diagnosticKey(gap));
    return old
      ? [
          {
            ...gap,
            beforePosition: old.position,
            ...(old.fallbackIndex === undefined ? {} : { beforeFallbackIndex: old.fallbackIndex }),
            afterPosition: gap.position,
            ...(gap.fallbackIndex === undefined ? {} : { afterFallbackIndex: gap.fallbackIndex }),
            moved: old.position !== gap.position || old.fallbackIndex !== gap.fallbackIndex,
          },
        ]
      : [];
  });
  const introduced = after.diagnostics
    .filter((gap) => !beforeByKey.has(diagnosticKey(gap)))
    .map((gap) => ({
      ...gap,
      afterPosition: gap.position,
      ...(gap.fallbackIndex === undefined ? {} : { afterFallbackIndex: gap.fallbackIndex }),
    }));
  const noLongerReported = before.diagnostics
    .filter((gap) => !afterByKey.has(diagnosticKey(gap)))
    .map((gap) => ({
      ...gap,
      beforePosition: gap.position,
      ...(gap.fallbackIndex === undefined ? {} : { beforeFallbackIndex: gap.fallbackIndex }),
      reason: memberRemains(afterInput, gap)
        ? ('gap-no-longer-diagnosed' as const)
        : ('member-removed' as const),
    }));

  return Object.freeze({
    before,
    after,
    persistent: Object.freeze(persistent),
    introduced: Object.freeze(introduced),
    noLongerReported: Object.freeze(noLongerReported),
    inconclusive: Object.freeze({
      before: !before.valid && before.diagnostics.length === 0,
      after: !after.valid && after.diagnostics.length === 0,
    }),
  });
}
