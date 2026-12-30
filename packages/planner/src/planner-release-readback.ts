import {
  proposeReleaseFieldValues,
  type ReleaseFieldInput,
  type ReleaseMilestoneObservation,
} from './release-field-values.js';
import type { ProjectInventory } from './project-additions.js';

export type ReleaseFieldObservation = Readonly<{
  projectId: string;
  itemId: string;
  fieldId: string;
  value: string | readonly string[];
}>;

export type ReleaseFieldReadbackItem = Readonly<{
  itemId: string;
  expected: string | readonly string[];
  observed?: string | readonly string[];
}>;

export type PlannerReleaseReadback = Readonly<{
  complete: boolean;
  verified: readonly ReleaseFieldReadbackItem[];
  missing: readonly ReleaseFieldReadbackItem[];
  mismatches: readonly ReleaseFieldReadbackItem[];
}>;

function valid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function sameValue(left: string | readonly string[], right: string | readonly string[]): boolean {
  if (typeof left === 'string' || typeof right === 'string') return left === right;
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/** Compare exact Project item Release values with proposals derived from complete observations. */
export function comparePlannerReleaseReadback(
  input: ReleaseFieldInput,
  milestones: ReleaseMilestoneObservation,
  inventory: ProjectInventory,
  observations: readonly ReleaseFieldObservation[],
): PlannerReleaseReadback {
  const proposals = proposeReleaseFieldValues(input, milestones, inventory);
  if (!Array.isArray(observations) || observations.length > 10000)
    throw new Error('invalid or oversized observations');

  const expectedByItem = new Map(proposals.map((proposal) => [proposal.itemId, proposal]));
  const observedByItem = new Map<string, string | readonly string[]>();
  for (const observation of observations) {
    if (
      !observation ||
      !valid(observation.projectId) ||
      !valid(observation.itemId) ||
      !valid(observation.fieldId)
    )
      throw new Error('invalid Release field observation');
    if (observation.projectId !== input.projectId) continue;
    const proposal = expectedByItem.get(observation.itemId);
    if (!proposal) throw new Error('observation references an unknown item');
    if (observation.fieldId !== proposal.fieldId) throw new Error('stale Release field identity');
    if (observedByItem.has(observation.itemId))
      throw new Error('duplicate Release item observation');

    let value: string | readonly string[];
    if (typeof observation.value === 'string') {
      if (!valid(observation.value)) throw new Error('invalid observed Release text');
      value = observation.value;
    } else if (
      Array.isArray(observation.value) &&
      observation.value.length <= 500 &&
      observation.value.every((id: unknown) => valid(id))
    ) {
      if (new Set(observation.value).size !== observation.value.length)
        throw new Error('duplicate observed Release option');
      value = [...observation.value].sort();
    } else {
      throw new Error('invalid observed Release value');
    }
    observedByItem.set(observation.itemId, value);
  }

  const verified: ReleaseFieldReadbackItem[] = [];
  const missing: ReleaseFieldReadbackItem[] = [];
  const mismatches: ReleaseFieldReadbackItem[] = [];
  for (const proposal of proposals) {
    const expected = proposal.value;
    const normalizedExpected = Array.isArray(expected) ? [...expected].sort() : expected;
    const observed = observedByItem.get(proposal.itemId);
    const evidence = { itemId: proposal.itemId, expected: normalizedExpected };
    if (observed === undefined) missing.push(evidence);
    else if (sameValue(normalizedExpected, observed)) verified.push({ ...evidence, observed });
    else mismatches.push({ ...evidence, observed });
  }

  return { complete: missing.length === 0, verified, missing, mismatches };
}
