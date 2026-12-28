import type { ProjectInventory } from './project-additions.js';

/** All identifiers and the mapping come from a caller-trusted, approved source. */
export type SpecialistsFieldInput = Readonly<{
  projectId: string;
  itemIds: readonly string[];
  assignments: readonly Readonly<{ itemId: string; specialistIds: readonly string[] }>[];
  mapping: readonly Readonly<{ specialistId: string; optionId: string }>[];
}>;

export type SpecialistsFieldProposal = Readonly<{
  itemId: string;
  fieldId: string;
  optionIds: readonly string[];
}>;

function valid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function list(value: unknown, max: number): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > max || Array.from(value).some((v) => v === undefined))
    throw new Error('invalid or oversized list');
}

/** Propose values only; caller establishes approval, scope, item identity and freshness. */
export function proposeSpecialistsFieldValues(
  input: SpecialistsFieldInput,
  inventory: ProjectInventory,
): SpecialistsFieldProposal[] {
  if (
    !input ||
    !inventory ||
    !valid(input.projectId) ||
    inventory.projectId !== input.projectId ||
    inventory.complete !== true
  )
    throw new Error('invalid Project inventory binding');
  list(input.itemIds, 10000);
  list(input.assignments, 10000);
  list(input.mapping, 500);
  list(inventory.fields, 500);
  list(inventory.views, 500);

  const ids = new Set<string>([inventory.projectId]);
  const addId = (id: unknown) => {
    if (!valid(id) || ids.has(id)) throw new Error('invalid or duplicate inventory ID');
    ids.add(id);
  };
  const names = new Set<string>();
  let specialistsField: ProjectInventory['fields'][number] | undefined;
  for (const field of inventory.fields) {
    if (!field || !valid(field.name) || !valid(field.type) || names.has(field.name))
      throw new Error('invalid or duplicate inventory field');
    names.add(field.name);
    addId(field.id);
    list(field.options, 500);
    const optionNames = new Set<string>();
    for (const option of field.options) {
      if (!option || !valid(option.name) || optionNames.has(option.name))
        throw new Error('invalid or duplicate option');
      optionNames.add(option.name);
      addId(option.id);
    }
    if (field.name === 'Specialists') specialistsField = field;
  }
  const viewNames = new Set<string>();
  for (const view of inventory.views) {
    if (!view || !valid(view.name) || viewNames.has(view.name))
      throw new Error('invalid or duplicate view');
    viewNames.add(view.name);
    addId(view.id);
  }
  if (!specialistsField || !['single_select', 'multi_select'].includes(specialistsField.type))
    throw new Error('missing or unsupported Specialists field');

  const observedOptions = new Set(specialistsField.options.map((option) => option.id));
  const mapping = new Map<string, string>();
  const mappedOptions = new Set<string>();
  for (const entry of input.mapping) {
    if (
      !entry ||
      !valid(entry.specialistId) ||
      !valid(entry.optionId) ||
      mapping.has(entry.specialistId) ||
      mappedOptions.has(entry.optionId) ||
      !observedOptions.has(entry.optionId)
    )
      throw new Error('invalid or ambiguous specialist mapping');
    mapping.set(entry.specialistId, entry.optionId);
    mappedOptions.add(entry.optionId);
  }
  const itemIds = new Set<string>();
  for (const id of input.itemIds) {
    if (!valid(id) || itemIds.has(id)) throw new Error('invalid or duplicate item');
    itemIds.add(id);
  }
  const assignments = new Map<string, readonly string[]>();
  for (const assignment of input.assignments) {
    if (
      !assignment ||
      !valid(assignment.itemId) ||
      !itemIds.has(assignment.itemId) ||
      assignments.has(assignment.itemId)
    )
      throw new Error('unknown or duplicate item assignment');
    list(assignment.specialistIds, 500);
    const members = new Set<string>();
    for (const specialist of assignment.specialistIds) {
      if (!valid(specialist) || members.has(specialist) || !mapping.has(specialist))
        throw new Error('invalid, duplicate or unmapped specialist');
      members.add(specialist);
    }
    if (specialistsField.type === 'single_select' && members.size > 1)
      throw new Error('multiple specialists in single-select field');
    assignments.set(assignment.itemId, [...members].sort());
  }
  if (assignments.size !== itemIds.size) throw new Error('missing item assignment');
  return [...itemIds].sort().map((itemId) => ({
    itemId,
    fieldId: specialistsField.id,
    optionIds: assignments.get(itemId)!.map((specialist) => mapping.get(specialist)!),
  }));
}
