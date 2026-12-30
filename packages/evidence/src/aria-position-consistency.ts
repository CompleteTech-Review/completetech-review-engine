import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaObservation,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

/** Checks set-level aria-posinset/aria-setsize consistency from normalized observations. */
export const ARIA_POSITION_CONSISTENCY_VERSION = '1.0.0';
export const ARIA_POSITION_CONSISTENCY_MAX_ITEMS = ARIA_RULE_EVIDENCE_MAX_ITEMS;

export type AriaPositionOwnership = 'resolved' | 'unresolved';
export type AriaPositionConflictKind = 'duplicate_posinset' | 'conflicting_set_size';

export interface AriaPositionObservation extends AriaObservation {
  readonly itemId: string;
  readonly ownership: AriaPositionOwnership;
  readonly setId?: string;
  readonly posInSet?: number;
  readonly setSize?: number;
}

export interface AriaPositionDiagnostic extends AriaRuleDiagnostic {
  readonly conflict: AriaPositionConflictKind;
  readonly setId: string;
  readonly itemId: string;
  readonly value: number;
  readonly conflictingValues: readonly number[];
}

export interface AriaPositionConsistencyResult {
  readonly validatorVersion: typeof ARIA_POSITION_CONSISTENCY_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaPositionDiagnostic[];
  readonly unresolvedOwnership: number;
  readonly unknownSizeCount: number;
  readonly evaluatedSetCount: number;
}

interface PendingConflict {
  readonly conflict: AriaPositionConflictKind;
  readonly setId: string;
  readonly itemId: string;
  readonly value: number;
  readonly conflictingValues: readonly number[];
  readonly observation: AriaObservation;
}

interface SetAccumulator {
  readonly positionCounts: Map<number, number>;
  readonly knownSizes: Set<number>;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validSetSize(value: unknown): value is number {
  return value === -1 || positive(value);
}

/**
 * Detects duplicate explicit aria-posinset values and conflicting known aria-setsize
 * values among items explicitly associated with the same set. Individual attribute
 * validation, DOM order inference, browser execution, and WCAG rule authoring are
 * intentionally out of scope.
 */
export function evaluateAriaPositionConsistency(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AriaPositionObservation[],
): AriaPositionConsistencyResult {
  if (!Array.isArray(observations) || observations.length > ARIA_POSITION_CONSISTENCY_MAX_ITEMS)
    throw new Error('invalid normalized input');

  // Guard against sparse arrays before reading entries or delegating to the mapper.
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
  }

  // Validate provenance, mappings, rules, and every source location up front.
  mapAriaRuleEvidence(provenance, mappings, observations);

  const seenItems = new Set<string>();
  const sets = new Map<string, SetAccumulator>();
  const resolved: Array<{ readonly setId: string; readonly observation: AriaPositionObservation }> =
    [];
  let unresolvedOwnership = 0;
  let unknownSizeCount = 0;

  for (let i = 0; i < observations.length; i++) {
    const observation = observations[i]!;
    if (!identifier(observation.itemId) || seenItems.has(observation.itemId))
      throw new Error('invalid normalized input');
    seenItems.add(observation.itemId);

    if (observation.ownership !== 'resolved' && observation.ownership !== 'unresolved')
      throw new Error('invalid normalized input');

    if (observation.posInSet !== undefined && !positive(observation.posInSet))
      throw new Error('invalid normalized input');
    if (observation.setSize !== undefined && !validSetSize(observation.setSize))
      throw new Error('invalid normalized input');

    if (observation.ownership === 'unresolved') {
      if (observation.setId !== undefined) throw new Error('invalid normalized input');
      unresolvedOwnership++;
      continue;
    }

    if (!identifier(observation.setId)) throw new Error('invalid normalized input');
    const setId = observation.setId;
    let acc = sets.get(setId);
    if (!acc) {
      acc = { positionCounts: new Map(), knownSizes: new Set() };
      sets.set(setId, acc);
    }
    if (observation.posInSet !== undefined) {
      acc.positionCounts.set(
        observation.posInSet,
        (acc.positionCounts.get(observation.posInSet) ?? 0) + 1,
      );
    }
    if (observation.setSize === -1) {
      unknownSizeCount++;
    } else if (observation.setSize !== undefined) {
      acc.knownSizes.add(observation.setSize);
    }
    resolved.push({ setId, observation });
  }

  const pending: PendingConflict[] = [];
  for (const { setId, observation } of resolved) {
    const acc = sets.get(setId)!;
    if (
      observation.posInSet !== undefined &&
      (acc.positionCounts.get(observation.posInSet) ?? 0) > 1
    ) {
      pending.push({
        conflict: 'duplicate_posinset',
        setId,
        itemId: observation.itemId,
        value: observation.posInSet,
        conflictingValues: [observation.posInSet],
        observation,
      });
    }
    if (
      observation.setSize !== undefined &&
      observation.setSize !== -1 &&
      acc.knownSizes.size > 1
    ) {
      const sortedSizes = [...acc.knownSizes].sort((a, b) => a - b);
      pending.push({
        conflict: 'conflicting_set_size',
        setId,
        itemId: observation.itemId,
        value: observation.setSize,
        conflictingValues: sortedSizes,
        observation,
      });
    }
  }

  const mapped = mapAriaRuleEvidence(
    provenance,
    mappings,
    pending.map((entry) => entry.observation),
  );

  const diagnostics: AriaPositionDiagnostic[] = pending.map((entry, index) => ({
    conflict: entry.conflict,
    setId: entry.setId,
    itemId: entry.itemId,
    value: entry.value,
    conflictingValues: entry.conflictingValues,
    ...mapped.diagnostics[index]!,
  }));

  return {
    validatorVersion: ARIA_POSITION_CONSISTENCY_VERSION,
    mappingVersion: mapped.mappingVersion,
    diagnostics,
    unresolvedOwnership,
    unknownSizeCount,
    evaluatedSetCount: sets.size,
  };
}
