import {
  validateIndependentPools,
  type IndependentTierPool,
  type IndependentVendorPair,
} from '@ctr/model-registry';

export interface ResolvedWorkflowPresetPools {
  readonly workflowKey: string;
  readonly workflowVersion: number;
  readonly preset: string;
  readonly mappingVersion: number;
  readonly pools: readonly IndependentTierPool[];
  readonly vendorPairs: readonly IndependentVendorPair[];
}

export interface WorkflowIndependenceSnapshot {
  readonly tenantId: string;
  readonly resolvedPresets: readonly ResolvedWorkflowPresetPools[];
}

export type WorkflowIndependenceResult =
  | { readonly status: 'unavailable' }
  | { readonly status: 'conflict' }
  | { readonly status: 'independent' };

const validVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && typeof value === 'number' && value > 0;
const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

function isCompletePoolReadback(pools: unknown, pairs: unknown): boolean {
  if (!Array.isArray(pools) || pools.length < 1 || pools.length > 128) return false;
  if (!Array.isArray(pairs) || pairs.length > 128) return false;
  const tiers = new Set<string>();
  for (const pool of pools) {
    if (!pool || typeof pool !== 'object' || Array.isArray(pool)) return false;
    const entry = pool as Record<string, unknown>;
    if (!validText(entry.tier) || tiers.has(entry.tier)) return false;
    if (!Array.isArray(entry.members) || entry.members.length < 1 || entry.members.length > 128)
      return false;
    tiers.add(entry.tier);
    for (const member of entry.members) {
      if (!member || typeof member !== 'object' || Array.isArray(member)) return false;
      const candidate = member as Record<string, unknown>;
      if (
        !validText(candidate.modelIdentity) ||
        !validText(candidate.providerFingerprint) ||
        !/^sha256:[a-f0-9]{64}$/.test(candidate.providerFingerprint)
      )
        return false;
    }
  }
  for (const pair of pairs) {
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return false;
    const candidate = pair as Record<string, unknown>;
    if (
      !validText(candidate.first) ||
      !validText(candidate.second) ||
      candidate.first === candidate.second ||
      !tiers.has(candidate.first) ||
      !tiers.has(candidate.second)
    )
      return false;
  }
  return true;
}

/** Check only tenant scoped, exact workflow and preset readbacks. */
export function checkWorkflowPresetIndependence(
  snapshot: unknown,
  tenantId: string,
  workflowKey: string,
  workflowVersion: number,
  preset: string,
): WorkflowIndependenceResult {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    return { status: 'unavailable' };
  const candidate = snapshot as Record<string, unknown>;
  if (candidate.tenantId !== tenantId || !Array.isArray(candidate.resolvedPresets))
    return { status: 'unavailable' };
  const matches = candidate.resolvedPresets.filter(
    (entry) =>
      !!entry &&
      typeof entry === 'object' &&
      (entry as Record<string, unknown>).workflowKey === workflowKey &&
      (entry as Record<string, unknown>).workflowVersion === workflowVersion &&
      (entry as Record<string, unknown>).preset === preset,
  );
  if (matches.length !== 1) return { status: 'unavailable' };
  const binding = matches[0] as Record<string, unknown>;
  if (
    !validVersion(binding.mappingVersion) ||
    !isCompletePoolReadback(binding.pools, binding.vendorPairs)
  )
    return { status: 'unavailable' };
  try {
    validateIndependentPools(
      binding.pools as IndependentTierPool[],
      binding.vendorPairs as IndependentVendorPair[],
    );
    return { status: 'independent' };
  } catch {
    return { status: 'conflict' };
  }
}
