import type { ProjectInventory } from './project-additions.js';
import type { TriagedPlanResult } from './triaged-plan.js';

export type ProjectTriageFieldName = 'Priority' | 'Readiness' | 'Readiness Note' | 'Size';
export type ProjectTriageFieldDefinition = Readonly<{
  name: ProjectTriageFieldName;
  type: 'text' | 'single_select' | 'multi_select';
  options: readonly string[];
}>;
export type ApprovedIssueItemBinding = Readonly<{
  projectId: string;
  issueKey: string;
  itemId: string;
  approved: boolean;
}>;
export type ProjectTriageValuesInput = Readonly<{
  projectId: string;
  fields: readonly ProjectTriageFieldDefinition[];
  bindings: readonly ApprovedIssueItemBinding[];
}>;
export type ProjectTriageFieldProposal = Readonly<{
  issueKey: string;
  itemId: string;
  field: ProjectTriageFieldName;
  fieldId: string;
  value: string;
}>;
export type ProjectTriageUnresolved = Readonly<{
  issueKey?: string;
  itemId?: string;
  field: ProjectTriageFieldName;
  reason: 'missing_field' | 'conflicting_type' | 'missing_option';
  expectedType?: string;
  actualType?: string;
  option?: string;
}>;

const names: readonly ProjectTriageFieldName[] = [
  'Priority',
  'Readiness',
  'Readiness Note',
  'Size',
];
const expectedType = (name: ProjectTriageFieldName): 'text' | 'single_select' =>
  name === 'Readiness Note' ? 'text' : 'single_select';
const valid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Produces descriptive Project field values from a triaged plan and explicit approved bindings. */
export function proposeProjectTriageValues(
  input: ProjectTriageValuesInput,
  plan: TriagedPlanResult,
  inventory: ProjectInventory,
): { proposals: ProjectTriageFieldProposal[]; unresolved: ProjectTriageUnresolved[] } {
  if (
    !input ||
    !plan ||
    !inventory ||
    !valid(input.projectId) ||
    inventory.projectId !== input.projectId ||
    inventory.complete !== true
  )
    throw new Error('invalid Project observation binding');
  if (
    !Array.isArray(input.fields) ||
    input.fields.length !== names.length ||
    !Array.isArray(input.bindings) ||
    input.bindings.length !== plan.hierarchy.issues.length ||
    !Array.isArray(inventory.fields) ||
    inventory.fields.length > 500 ||
    !Array.isArray(inventory.views) ||
    inventory.views.length > 500
  )
    throw new Error('invalid or incomplete Project triage input');

  const definitions = new Map<ProjectTriageFieldName, ProjectTriageFieldDefinition>();
  for (const field of input.fields) {
    if (
      !field ||
      !names.includes(field.name) ||
      definitions.has(field.name) ||
      field.type !== expectedType(field.name) ||
      !Array.isArray(field.options) ||
      field.options.length > 500 ||
      (field.options as readonly unknown[]).some((option) => !valid(option)) ||
      new Set(field.options).size !== field.options.length ||
      (field.type === 'text' && field.options.length !== 0)
    )
      throw new Error('invalid expected Project triage field');
    definitions.set(field.name, field);
  }

  const ids = new Set<string>([input.projectId]);
  const addId = (id: unknown) => {
    if (!valid(id) || ids.has(id)) throw new Error('invalid or duplicate Project observation ID');
    ids.add(id);
  };
  const observed = new Map<string, (typeof inventory.fields)[number]>();
  for (const field of inventory.fields) {
    if (
      !field ||
      !valid(field.name) ||
      !valid(field.type) ||
      observed.has(field.name) ||
      !Array.isArray(field.options) ||
      field.options.length > 500
    )
      throw new Error('invalid or duplicate inventory field');
    addId(field.id);
    const options = field.options as ProjectInventory['fields'][number]['options'];
    const optionNames = new Set<string>();
    for (const option of options) {
      if (!option || !valid(option.name) || optionNames.has(option.name))
        throw new Error('invalid or duplicate inventory option');
      optionNames.add(option.name);
      addId(option.id);
    }
    observed.set(field.name, field);
  }
  const viewNames = new Set<string>();
  for (const view of inventory.views) {
    if (!view || !valid(view.name) || viewNames.has(view.name))
      throw new Error('invalid or duplicate inventory view');
    viewNames.add(view.name);
    addId(view.id);
  }

  const issueKeys = new Set(plan.hierarchy.issues.map(({ key }) => key));
  if (
    issueKeys.size !== plan.hierarchy.issues.length ||
    plan.triage.length !== issueKeys.size ||
    plan.triage.some(({ key }) => !issueKeys.has(key))
  )
    throw new Error('triaged plan issue identities do not match');
  const bindingByIssue = new Map<string, string>();
  const owners = new Set<string>();
  for (const binding of input.bindings) {
    if (
      !binding ||
      binding.projectId !== input.projectId ||
      binding.approved !== true ||
      !valid(binding.issueKey) ||
      !issueKeys.has(binding.issueKey) ||
      !valid(binding.itemId) ||
      bindingByIssue.has(binding.issueKey) ||
      owners.has(binding.itemId) ||
      ids.has(binding.itemId)
    )
      throw new Error('invalid, unapproved, duplicate, or cross-Project issue-to-item binding');
    bindingByIssue.set(binding.issueKey, binding.itemId);
    owners.add(binding.itemId);
    ids.add(binding.itemId);
  }
  if (bindingByIssue.size !== issueKeys.size)
    throw new Error('missing approved issue-to-item binding');

  const triageByKey = new Map(plan.triage.map((item) => [item.key, item]));
  const proposals: ProjectTriageFieldProposal[] = [];
  const unresolved: ProjectTriageUnresolved[] = [];
  for (const issueKey of [...issueKeys].sort(compare)) {
    const itemId = bindingByIssue.get(issueKey)!;
    const triage = triageByKey.get(issueKey)!;
    for (const name of names) {
      if (name === 'Readiness Note' && triage.readinessNote === undefined) continue;
      const value =
        name === 'Priority'
          ? triage.priority
          : name === 'Readiness'
            ? triage.readiness
            : name === 'Readiness Note'
              ? triage.readinessNote!
              : triage.size;
      const expected = definitions.get(name)!;
      const found = observed.get(name);
      if (!found) {
        unresolved.push({ issueKey, itemId, field: name, reason: 'missing_field' });
        continue;
      }
      if (found.type !== expected.type) {
        unresolved.push({
          issueKey,
          itemId,
          field: name,
          reason: 'conflicting_type',
          expectedType: expected.type,
          actualType: found.type,
        });
        continue;
      }
      let resolvedValue = value;
      if (expected.type === 'single_select') {
        const observedOptions = found.options as ProjectInventory['fields'][number]['options'];
        if (
          !expected.options.includes(value) ||
          !observedOptions.some((option) => option.name === value)
        ) {
          unresolved.push({
            issueKey,
            itemId,
            field: name,
            reason: 'missing_option',
            option: value,
          });
          continue;
        }
        resolvedValue = observedOptions.find((option) => option.name === value)!.id;
      }
      proposals.push({ issueKey, itemId, field: name, fieldId: found.id, value: resolvedValue });
    }
  }
  return { proposals, unresolved };
}
