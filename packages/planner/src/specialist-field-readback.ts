import {
  proposeSpecialistsFieldValues,
  type SpecialistsFieldInput,
} from './specialists-field-values.js';
import type { ProjectInventory } from './project-additions.js';

export type SpecialistsFieldObservation = Readonly<{
  projectId: string;
  itemId: string;
  fieldId: string;
  optionIds: readonly string[];
}>;

export type SpecialistsFieldReadbackItem = Readonly<{
  itemId: string;
  status: 'verified' | 'mismatch' | 'pending';
  missingOptionIds: readonly string[];
  unexpectedOptionIds: readonly string[];
}>;

export type SpecialistsFieldReadback = Readonly<{
  complete: boolean;
  verified: boolean;
  items: readonly SpecialistsFieldReadbackItem[];
}>;

function valid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

/** Compare scoped observed values with values recomputed from approved inputs. */
export function compareSpecialistsFieldReadback(
  input: SpecialistsFieldInput,
  inventory: ProjectInventory,
  observations: readonly SpecialistsFieldObservation[],
): SpecialistsFieldReadback {
  const proposals = proposeSpecialistsFieldValues(input, inventory);
  if (!Array.isArray(observations) || observations.length > 10000)
    throw new Error('invalid or oversized observations');

  const expectedByItem = new Map(proposals.map((proposal) => [proposal.itemId, proposal]));
  const observedByItem = new Map<string, ReadonlySet<string>>();
  for (const observation of observations) {
    if (
      !observation ||
      !valid(observation.projectId) ||
      !valid(observation.itemId) ||
      !valid(observation.fieldId) ||
      !Array.isArray(observation.optionIds) ||
      observation.optionIds.length > 500 ||
      observation.optionIds.some((id: unknown) => !valid(id))
    )
      throw new Error('invalid Specialists field observation');
    const optionIds = observation.optionIds as readonly string[];
    if (observation.projectId !== input.projectId) continue;
    const proposal = expectedByItem.get(observation.itemId);
    if (!proposal) throw new Error('observation references an unknown item');
    if (observation.fieldId !== proposal.fieldId)
      throw new Error('stale Specialists field identity');
    const values = new Set<string>(optionIds);
    if (values.size !== optionIds.length) throw new Error('duplicate observed option');
    const previous = observedByItem.get(observation.itemId);
    if (previous && (previous.size !== values.size || [...previous].some((id) => !values.has(id))))
      throw new Error('conflicting duplicate Specialists field observations');
    observedByItem.set(observation.itemId, values);
  }

  const items = proposals.map(({ itemId, optionIds }) => {
    const observed = observedByItem.get(itemId);
    if (!observed)
      return {
        itemId,
        status: 'pending' as const,
        missingOptionIds: [...optionIds].sort(),
        unexpectedOptionIds: [],
      };
    const expected = new Set(optionIds);
    const missingOptionIds = [...expected].filter((id) => !observed.has(id)).sort();
    const unexpectedOptionIds = [...observed].filter((id) => !expected.has(id)).sort();
    return {
      itemId,
      status:
        missingOptionIds.length || unexpectedOptionIds.length
          ? ('mismatch' as const)
          : ('verified' as const),
      missingOptionIds,
      unexpectedOptionIds,
    };
  });
  const complete = items.every(({ status }) => status !== 'pending');
  return {
    complete,
    verified: complete && items.every(({ status }) => status === 'verified'),
    items,
  };
}
