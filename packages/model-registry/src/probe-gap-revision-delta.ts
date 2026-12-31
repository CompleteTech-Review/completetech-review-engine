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

export type ProbeGapRevisionCheckStatus = 'verified' | 'missing' | 'insufficient';

export type ProbeGapRevisionChange =
  | 'regressed'
  | 'recovered'
  | 'persistentGap'
  | 'verified'
  | 'requirementAdded'
  | 'requirementRemoved';

export interface ProbeGapRevisionDeltaInput {
  readonly baseline: ProbeRequirementBatchInput;
  readonly candidate: ProbeRequirementBatchInput;
}

export interface ProbeGapRevisionSideState {
  readonly target: ProbeRequirementTarget;
  readonly status: ProbeGapRevisionCheckStatus;
  readonly requiredContextTokens?: number;
}

export interface ProbeGapRevisionDeltaEntry {
  readonly alias: string;
  readonly capability: ProbeRequirementCapability;
  readonly change: ProbeGapRevisionChange;
  readonly targetChanged: boolean;
  readonly contextLimitChanged: boolean;
  readonly baseline: ProbeGapRevisionSideState | null;
  readonly candidate: ProbeGapRevisionSideState | null;
}

export interface ProbeGapRevisionDeltaSummary {
  readonly regressed: number;
  readonly recovered: number;
  readonly persistentGap: number;
  readonly verified: number;
  readonly requirementAdded: number;
  readonly requirementRemoved: number;
  readonly targetChanged: number;
  readonly contextLimitChanged: number;
}

export interface ProbeGapRevisionDelta {
  readonly tenantId: string;
  readonly baseline: ProbeGapInventory;
  readonly candidate: ProbeGapInventory;
  readonly entries: readonly ProbeGapRevisionDeltaEntry[];
  readonly summary: ProbeGapRevisionDeltaSummary;
}

interface KeyedCheckState {
  readonly alias: string;
  readonly capability: ProbeRequirementCapability;
  readonly side: ProbeGapRevisionSideState;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sameTarget(left: ProbeRequirementTarget, right: ProbeRequirementTarget): boolean {
  return (
    left.modelId === right.modelId &&
    left.modelVersion === right.modelVersion &&
    left.connectionId === right.connectionId &&
    left.connectionVersion === right.connectionVersion
  );
}

function checkKey(alias: string, capability: ProbeRequirementCapability): string {
  return JSON.stringify([alias, capability]);
}

function freezeSideState(state: ProbeGapRevisionSideState): ProbeGapRevisionSideState {
  const target = Object.freeze({ ...state.target });
  return Object.freeze(
    state.requiredContextTokens === undefined
      ? { target, status: state.status }
      : { target, status: state.status, requiredContextTokens: state.requiredContextTokens },
  );
}

function indexChecks(
  input: ProbeRequirementBatchInput,
  inventory: ProbeGapInventory,
): Map<string, KeyedCheckState> {
  const contextLimitsByAlias = new Map<string, number>();
  for (const requirement of input.requirements) {
    if (requirement.requiredContextTokens !== undefined) {
      contextLimitsByAlias.set(requirement.alias, requirement.requiredContextTokens);
    }
  }

  const indexed = new Map<string, KeyedCheckState>();
  for (const route of inventory.validation.routes) {
    for (const check of route.checks) {
      const requiredContextTokens =
        check.capability === 'context' ? contextLimitsByAlias.get(route.alias) : undefined;
      const side = freezeSideState(
        requiredContextTokens === undefined
          ? { target: route.target, status: check.status }
          : { target: route.target, status: check.status, requiredContextTokens },
      );
      indexed.set(checkKey(route.alias, check.capability), {
        alias: route.alias,
        capability: check.capability,
        side,
      });
    }
  }
  return indexed;
}

function classifyChange(
  baseline: ProbeGapRevisionSideState | null,
  candidate: ProbeGapRevisionSideState | null,
): ProbeGapRevisionChange {
  if (!baseline) return 'requirementAdded';
  if (!candidate) return 'requirementRemoved';
  if (baseline.status === 'verified' && candidate.status !== 'verified') return 'regressed';
  if (baseline.status !== 'verified' && candidate.status === 'verified') return 'recovered';
  if (baseline.status === 'verified' && candidate.status === 'verified') return 'verified';
  return 'persistentGap';
}

/**
 * Compare two same-tenant synthetic probe batches using buildProbeGapInventory
 * so capability validation regressions, recoveries, persistent gaps, and
 * requirement changes remain visible across model or connection revisions.
 *
 * This helper retains each side's authoritative ProbeGapInventory unchanged. It
 * never credits a removed requirement or alias as a successful probe, and it
 * does not schedule probes or modify activation policy.
 */
export function buildProbeGapRevisionDelta(
  input: ProbeGapRevisionDeltaInput,
): ProbeGapRevisionDelta {
  const baseline = buildProbeGapInventory(input.baseline);
  const candidate = buildProbeGapInventory(input.candidate);

  if (input.baseline.tenantId !== input.candidate.tenantId) {
    throw new TypeError('Probe gap revision delta requires matching tenantId values');
  }

  const baselineChecks = indexChecks(input.baseline, baseline);
  const candidateChecks = indexChecks(input.candidate, candidate);
  const allKeys = new Set<string>([...baselineChecks.keys(), ...candidateChecks.keys()]);

  const mutableEntries: ProbeGapRevisionDeltaEntry[] = [];
  const counts = {
    regressed: 0,
    recovered: 0,
    persistentGap: 0,
    verified: 0,
    requirementAdded: 0,
    requirementRemoved: 0,
    targetChanged: 0,
    contextLimitChanged: 0,
  };

  for (const key of allKeys) {
    const baseRecord = baselineChecks.get(key) ?? null;
    const candRecord = candidateChecks.get(key) ?? null;
    const meta = (candRecord ?? baseRecord)!;
    const baseSide = baseRecord?.side ?? null;
    const candSide = candRecord?.side ?? null;
    const change = classifyChange(baseSide, candSide);
    const targetChanged =
      baseSide !== null && candSide !== null && !sameTarget(baseSide.target, candSide.target);
    const contextLimitChanged =
      baseSide !== null &&
      candSide !== null &&
      meta.capability === 'context' &&
      baseSide.requiredContextTokens !== candSide.requiredContextTokens;

    counts[change] += 1;
    if (targetChanged) counts.targetChanged += 1;
    if (contextLimitChanged) counts.contextLimitChanged += 1;

    mutableEntries.push(
      Object.freeze({
        alias: meta.alias,
        capability: meta.capability,
        change,
        targetChanged,
        contextLimitChanged,
        baseline: baseSide,
        candidate: candSide,
      }),
    );
  }

  mutableEntries.sort(
    (left, right) =>
      compareStrings(left.alias, right.alias) ||
      (CAPABILITY_RANK.get(left.capability) ?? 0) - (CAPABILITY_RANK.get(right.capability) ?? 0),
  );

  return Object.freeze({
    tenantId: input.baseline.tenantId,
    baseline,
    candidate,
    entries: Object.freeze(mutableEntries),
    summary: Object.freeze(counts),
  });
}
