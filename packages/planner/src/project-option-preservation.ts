import { FIELD_NAMES, type ProjectInventory } from './project-additions.js';
import type { planProjectAdditions } from './project-additions.js';

type Field = ProjectInventory['fields'][number];
type Option = Field['options'][number];
type Proposal = ReturnType<typeof planProjectAdditions>['operations'][number];
type Discrepancy = Readonly<{
  kind:
    | 'observation_incomplete'
    | 'inventory_invalid'
    | 'field_replaced'
    | 'field_renamed'
    | 'field_type_changed'
    | 'field_disappeared'
    | 'option_replaced'
    | 'option_renamed'
    | 'option_moved'
    | 'option_disappeared'
    | 'proposed_field_missing'
    | 'proposed_option_missing';
  fieldId?: string;
  optionId?: string;
  name?: string;
}>;
type IndexedInventory = {
  fieldsById: Map<string, Field>;
  fieldsByName: Map<string, Field>;
  optionsById: Map<string, { field: Field; option: Option }>;
};

function validString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function indexInventory(fields: readonly Field[]): IndexedInventory | undefined {
  if (!Array.isArray(fields) || fields.length > 500) return undefined;
  const fieldsById = new Map<string, Field>();
  const fieldsByName = new Map<string, Field>();
  const optionsById = new Map<string, { field: Field; option: Option }>();
  const allIds = new Set<string>();
  for (const field of fields) {
    if (
      !field ||
      !validString(field.id) ||
      !validString(field.name) ||
      !validString(field.type) ||
      fieldsById.has(field.id) ||
      fieldsByName.has(field.name) ||
      allIds.has(field.id) ||
      !Array.isArray(field.options) ||
      field.options.length > 500
    )
      return undefined;
    allIds.add(field.id);
    const optionNames = new Set<string>();
    for (const option of field.options) {
      if (
        !option ||
        !validString(option.id) ||
        !validString(option.name) ||
        optionNames.has(option.name) ||
        optionsById.has(option.id) ||
        allIds.has(option.id)
      )
        return undefined;
      optionNames.add(option.name);
      allIds.add(option.id);
      optionsById.set(option.id, { field, option });
    }
    fieldsById.set(field.id, field);
    fieldsByName.set(field.name, field);
  }
  return { fieldsById, fieldsByName, optionsById };
}

/** Compare complete offline field and option inventories for the same Project. */
export function verifyProjectOptionPreservation(
  before: ProjectInventory,
  after: ProjectInventory,
  proposals: readonly Proposal[],
) {
  if (!before || !after || before.projectId !== after.projectId)
    throw new Error('Project inventory binding mismatch');
  if (!Array.isArray(proposals)) throw new Error('invalid field and option proposals');

  const fieldProposals = proposals.filter((item) => item?.kind === 'create_field');
  const optionProposals = proposals.filter((item) => item?.kind === 'create_option');
  if (fieldProposals.length + optionProposals.length > 1_000) throw new Error('invalid proposals');
  const fieldNames = fieldProposals.map((item) => item.field?.name);
  const optionKeys = optionProposals.map((item) => `${item.fieldId}\0${item.name}`);
  if (
    fieldNames.some((name) => !FIELD_NAMES.includes(name as (typeof FIELD_NAMES)[number])) ||
    new Set(fieldNames).size !== fieldNames.length ||
    optionProposals.some((item) => !validString(item.fieldId) || !validString(item.name)) ||
    new Set(optionKeys).size !== optionKeys.length
  )
    throw new Error('invalid field and option proposals');

  const discrepancies: Discrepancy[] = [];
  if (before.complete !== true || after.complete !== true) {
    discrepancies.push({ kind: 'observation_incomplete' });
    return { status: 'incomplete' as const, discrepancies };
  }
  const oldInventory = indexInventory(before.fields);
  const newInventory = indexInventory(after.fields);
  if (!oldInventory || !newInventory) {
    discrepancies.push({ kind: 'inventory_invalid' });
    return { status: 'incomplete' as const, discrepancies };
  }

  for (const oldField of before.fields) {
    const sameId = newInventory.fieldsById.get(oldField.id);
    if (!sameId) {
      const sameName = newInventory.fieldsByName.get(oldField.name);
      discrepancies.push(
        sameName
          ? { kind: 'field_replaced', fieldId: oldField.id, name: oldField.name }
          : { kind: 'field_disappeared', fieldId: oldField.id, name: oldField.name },
      );
      continue;
    }
    if (sameId.name !== oldField.name)
      discrepancies.push({ kind: 'field_renamed', fieldId: oldField.id, name: oldField.name });
    const sameName = newInventory.fieldsByName.get(oldField.name);
    if (sameName && sameName.id !== oldField.id)
      discrepancies.push({ kind: 'field_replaced', fieldId: oldField.id, name: oldField.name });
    if (sameId.type !== oldField.type)
      discrepancies.push({ kind: 'field_type_changed', fieldId: oldField.id, name: oldField.name });
  }

  for (const oldField of before.fields) {
    for (const oldOption of oldField.options) {
      const match = newInventory.optionsById.get(oldOption.id);
      if (!match) {
        const sameField = newInventory.fieldsById.get(oldField.id);
        const sameName = sameField?.options.find((option) => option.name === oldOption.name);
        discrepancies.push(
          sameName
            ? {
                kind: 'option_replaced',
                fieldId: oldField.id,
                optionId: oldOption.id,
                name: oldOption.name,
              }
            : {
                kind: 'option_disappeared',
                fieldId: oldField.id,
                optionId: oldOption.id,
                name: oldOption.name,
              },
        );
        continue;
      }
      if (match.option.name !== oldOption.name)
        discrepancies.push({
          kind: 'option_renamed',
          fieldId: oldField.id,
          optionId: oldOption.id,
          name: oldOption.name,
        });
      if (match.field.id !== oldField.id)
        discrepancies.push({
          kind: 'option_moved',
          fieldId: oldField.id,
          optionId: oldOption.id,
          name: oldOption.name,
        });
    }
  }

  for (const proposal of fieldProposals) {
    const matches = after.fields.filter(
      (field) => field.name === proposal.field.name && field.type === proposal.field.type,
    );
    if (matches.length !== 1)
      discrepancies.push({ kind: 'proposed_field_missing', name: proposal.field.name });
    else
      for (const optionName of proposal.field.options) {
        if (matches[0]!.options.filter((option) => option.name === optionName).length !== 1)
          discrepancies.push({
            kind: 'proposed_option_missing',
            fieldId: matches[0]!.id,
            name: optionName,
          });
      }
  }
  for (const proposal of optionProposals) {
    const matches =
      newInventory.fieldsById
        .get(proposal.fieldId)
        ?.options.filter((option) => option.name === proposal.name) ?? [];
    if (matches.length !== 1)
      discrepancies.push({
        kind: 'proposed_option_missing',
        fieldId: proposal.fieldId,
        name: proposal.name,
      });
  }

  const fieldIds = Object.fromEntries(after.fields.map((field) => [field.name, field.id]));
  const optionIds = Object.fromEntries(
    after.fields.map((field) => [
      field.name,
      Object.fromEntries(field.options.map((option) => [option.name, option.id])),
    ]),
  );
  return {
    status: discrepancies.length ? ('conflicts' as const) : ('verified' as const),
    discrepancies,
    fields: fieldIds,
    options: optionIds,
  };
}
