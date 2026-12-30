import type { ProjectInventory } from './project-additions.js';

export type ReleaseMilestoneObservation = Readonly<{
  projectId: string;
  complete: true;
  milestones: readonly Readonly<{ id: string; title: string }>[];
}>;

export type ReleaseFieldDefinition = Readonly<{
  name: 'Release';
  type: 'text' | 'single_select' | 'multi_select';
  options: readonly string[];
}>;

export type ReleaseFieldInput = Readonly<{
  projectId: string;
  itemIds: readonly string[];
  assignments: readonly Readonly<{ itemId: string; milestoneId: string }>[];
  field: ReleaseFieldDefinition;
}>;

export type ReleaseFieldProposal = Readonly<{
  itemId: string;
  fieldId: string;
  value: string | readonly string[];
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
export function proposeReleaseFieldValues(
  input: ReleaseFieldInput,
  milestoneObservation: ReleaseMilestoneObservation,
  inventory: ProjectInventory,
): ReleaseFieldProposal[] {
  if (
    !input ||
    !milestoneObservation ||
    !inventory ||
    !valid(input.projectId) ||
    milestoneObservation.projectId !== input.projectId ||
    inventory.projectId !== input.projectId ||
    milestoneObservation.complete !== true ||
    inventory.complete !== true
  )
    throw new Error('invalid Project observation binding');
  list(input.itemIds, 10000);
  list(input.assignments, 10000);
  list(milestoneObservation.milestones, 10000);
  list(input.field.options, 500);
  list(inventory.fields, 500);
  list(inventory.views, 500);
  if (
    input.field.name !== 'Release' ||
    !['text', 'single_select', 'multi_select'].includes(input.field.type) ||
    input.field.options.some((name) => !valid(name)) ||
    new Set(input.field.options).size !== input.field.options.length ||
    (input.field.type === 'text' && input.field.options.length > 0)
  )
    throw new Error('invalid expected Release definition');

  const ids = new Set<string>([input.projectId]);
  const addId = (id: unknown) => {
    if (!valid(id) || ids.has(id)) throw new Error('invalid or duplicate observation ID');
    ids.add(id);
  };
  const milestoneTitles = new Map<string, string>();
  const titles = new Set<string>();
  for (const milestone of milestoneObservation.milestones) {
    if (!milestone || !valid(milestone.title) || titles.has(milestone.title))
      throw new Error('invalid or duplicate observed milestone');
    addId(milestone.id);
    titles.add(milestone.title);
    milestoneTitles.set(milestone.id, milestone.title);
  }

  let releaseField: ProjectInventory['fields'][number] | undefined;
  const fieldNames = new Set<string>();
  for (const field of inventory.fields) {
    if (!field || !valid(field.name) || !valid(field.type) || fieldNames.has(field.name))
      throw new Error('invalid or duplicate inventory field');
    fieldNames.add(field.name);
    addId(field.id);
    list(field.options, 500);
    const optionNames = new Set<string>();
    for (const option of field.options) {
      if (!option || !valid(option.name) || optionNames.has(option.name))
        throw new Error('invalid or duplicate option');
      optionNames.add(option.name);
      addId(option.id);
    }
    if (field.name === 'Release') releaseField = field;
  }
  const viewNames = new Set<string>();
  for (const view of inventory.views) {
    if (!view || !valid(view.name) || viewNames.has(view.name))
      throw new Error('invalid or duplicate inventory view');
    viewNames.add(view.name);
    addId(view.id);
  }
  if (!releaseField || releaseField.type !== input.field.type)
    throw new Error('missing or mismatched Release field');

  const optionByName = new Map(releaseField.options.map(({ name, id }) => [name, id]));
  const itemIds = new Set<string>();
  for (const id of input.itemIds) {
    if (!valid(id) || itemIds.has(id)) throw new Error('invalid or duplicate item');
    itemIds.add(id);
  }
  const assignments = new Map<string, string>();
  for (const assignment of input.assignments) {
    if (
      !assignment ||
      !valid(assignment.itemId) ||
      !itemIds.has(assignment.itemId) ||
      assignments.has(assignment.itemId) ||
      !valid(assignment.milestoneId) ||
      !milestoneTitles.has(assignment.milestoneId)
    )
      throw new Error('unknown or duplicate item assignment or stale milestone');
    assignments.set(assignment.itemId, milestoneTitles.get(assignment.milestoneId)!);
  }
  if (assignments.size !== itemIds.size) throw new Error('missing item assignment');

  return [...itemIds].sort().map((itemId) => {
    const title = assignments.get(itemId)!;
    if (input.field.type === 'text') return { itemId, fieldId: releaseField!.id, value: title };
    if (!input.field.options.includes(title))
      throw new Error('milestone title is not an expected option');
    const optionId = optionByName.get(title);
    if (!optionId) throw new Error('missing observed Release option for milestone');
    return {
      itemId,
      fieldId: releaseField!.id,
      value: input.field.type === 'single_select' ? optionId : [optionId],
    };
  });
}
