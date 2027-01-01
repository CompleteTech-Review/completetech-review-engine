import { buildPlanHierarchy, type HierarchyInput } from './plan-hierarchy.js';
import type { FieldType, ProjectInventory } from './project-additions.js';

export type HierarchyLevel = 'program' | 'epic' | 'feature' | 'task';

export type LevelLabels = Readonly<Record<HierarchyLevel, string>>;

export const DEFAULT_LEVEL_LABELS: LevelLabels = Object.freeze({
  program: 'Program',
  epic: 'Epic',
  feature: 'Feature',
  task: 'Task',
});

export type LevelFieldDefinition = Readonly<{
  name: 'Level';
  type: FieldType;
  options: readonly string[];
  /** Exact label per hierarchy level; defaults to Program, Epic, Feature, Task. */
  labels?: LevelLabels;
}>;

export type ComponentFieldDefinition = Readonly<{
  name: 'Component';
  type: FieldType;
  options: readonly string[];
}>;

export type ComponentAssignment = Readonly<{
  issueKey: string;
  /** Explicit approved component name(s); omitted issues are never guessed or inherited. */
  components: readonly string[];
}>;

export type ObservedProjectItem = Readonly<{
  id: string;
  issueKey: string;
  /** Optional item-level Project ID assertion; when present it must match the inventory Project. */
  projectId?: string;
}>;

/** One complete, bounded Project inventory including observed Project item identities. */
export type LevelComponentProjectInventory = ProjectInventory &
  Readonly<{
    items: readonly ObservedProjectItem[];
  }>;

export type LevelComponentFieldInput = Readonly<{
  projectId: string;
  hierarchy: HierarchyInput;
  /** Explicit approved component assignments keyed by buildPlanHierarchy issue key. */
  componentAssignments: readonly ComponentAssignment[];
  fields: Readonly<{
    level: LevelFieldDefinition;
    component: ComponentFieldDefinition;
  }>;
}>;

export type LevelComponentFieldValueProposal = Readonly<{
  issueKey: string;
  itemId: string;
  fieldName: 'Level' | 'Component';
  fieldId: string;
  value: string | readonly string[];
}>;

export type ConfigurationIssue =
  | Readonly<{ kind: 'missing_field'; fieldName: 'Level' | 'Component' }>
  | Readonly<{
      kind: 'field_type_conflict';
      fieldName: 'Level' | 'Component';
      fieldId: string;
      expectedType: FieldType;
      actualType: string;
    }>
  | Readonly<{
      kind: 'missing_option';
      fieldName: 'Level' | 'Component';
      fieldId: string;
      optionName: string;
    }>
  | Readonly<{
      kind: 'missing_item';
      issueKey: string;
    }>;

export type LevelComponentProposalResult =
  | Readonly<{
      status: 'ready';
      projectId: string;
      fields: Readonly<{
        level: Readonly<{ fieldId: string; type: FieldType }>;
        component: Readonly<{ fieldId: string; type: FieldType }>;
      }>;
      proposals: readonly LevelComponentFieldValueProposal[];
      unassignedComponentIssueKeys: readonly string[];
    }>
  | Readonly<{
      status: 'unresolved';
      projectId: string;
      issues: readonly ConfigurationIssue[];
      unassignedComponentIssueKeys: readonly string[];
    }>;

export type LevelComponentFieldObservation = Readonly<{
  projectId: string;
  itemId: string;
  fieldId: string;
  value: string | readonly string[];
}>;

export type LevelComponentReadbackEntry = Readonly<{
  issueKey: string;
  itemId: string;
  fieldName: 'Level' | 'Component';
  fieldId: string;
  status: 'verified' | 'mismatch' | 'pending';
  expected: string | readonly string[];
  observed?: string | readonly string[];
}>;

export type LevelComponentReadbackResult =
  | Readonly<{
      status: 'unresolved';
      projectId: string;
      issues: readonly ConfigurationIssue[];
      unassignedComponentIssueKeys: readonly string[];
    }>
  | Readonly<{
      status: 'ready';
      projectId: string;
      complete: boolean;
      verified: boolean;
      entries: readonly LevelComponentReadbackEntry[];
      verifiedEntries: readonly LevelComponentReadbackEntry[];
      pendingEntries: readonly LevelComponentReadbackEntry[];
      mismatchedEntries: readonly LevelComponentReadbackEntry[];
      unassignedComponentIssueKeys: readonly string[];
    }>;

const FIELD_TYPES: readonly FieldType[] = ['text', 'single_select', 'multi_select'];
const HIERARCHY_LEVELS: readonly HierarchyLevel[] = ['program', 'epic', 'feature', 'task'];

function valid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function list(value: unknown, max: number): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > max || Array.from(value).some((v) => v === undefined))
    throw new Error('invalid or oversized list');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateFieldDefinition(
  field: unknown,
  expectedName: 'Level' | 'Component',
): Readonly<{ name: 'Level' | 'Component'; type: FieldType; options: readonly string[] }> {
  if (!field || typeof field !== 'object') throw new Error(`invalid ${expectedName} definition`);
  const candidate = field as { name?: unknown; type?: unknown; options?: unknown };
  if (
    candidate.name !== expectedName ||
    typeof candidate.type !== 'string' ||
    !FIELD_TYPES.includes(candidate.type as FieldType)
  )
    throw new Error(`invalid ${expectedName} definition`);
  list(candidate.options, 500);
  const optionNames = new Set<string>();
  for (const option of candidate.options) {
    if (!valid(option) || optionNames.has(option))
      throw new Error(`invalid or duplicate ${expectedName} option definition`);
    optionNames.add(option);
  }
  if (candidate.type === 'text' && candidate.options.length > 0)
    throw new Error(`text ${expectedName} field cannot have options`);
  return {
    name: expectedName,
    type: candidate.type as FieldType,
    options: candidate.options as readonly string[],
  };
}

function resolveLevelLabels(labels: LevelLabels | undefined): LevelLabels {
  const resolved = labels ?? DEFAULT_LEVEL_LABELS;
  if (!resolved || typeof resolved !== 'object') throw new Error('invalid Level labels');
  const seen = new Set<string>();
  for (const level of HIERARCHY_LEVELS) {
    const label = resolved[level];
    if (!valid(label) || seen.has(label)) throw new Error('invalid or ambiguous Level labels');
    seen.add(label);
  }
  return resolved;
}

function sameValue(left: string | readonly string[], right: string | readonly string[]): boolean {
  if (typeof left === 'string' || typeof right === 'string') return left === right;
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function issueRank(issue: ConfigurationIssue): number {
  switch (issue.kind) {
    case 'missing_field':
      return 0;
    case 'field_type_conflict':
      return 1;
    case 'missing_option':
      return 2;
    case 'missing_item':
      return 3;
  }
}

function fieldRank(fieldName: 'Level' | 'Component'): number {
  return fieldName === 'Level' ? 0 : 1;
}

function compareConfigIssues(left: ConfigurationIssue, right: ConfigurationIssue): number {
  const rankDiff = issueRank(left) - issueRank(right);
  if (rankDiff !== 0) return rankDiff;
  if (left.kind === 'missing_item' && right.kind === 'missing_item')
    return compare(left.issueKey, right.issueKey);
  if (left.kind !== 'missing_item' && right.kind !== 'missing_item') {
    const fieldDiff = fieldRank(left.fieldName) - fieldRank(right.fieldName);
    if (fieldDiff !== 0) return fieldDiff;
    if (left.kind === 'missing_option' && right.kind === 'missing_option')
      return compare(left.optionName, right.optionName);
  }
  return 0;
}

/**
 * Propose Level and Component field values offline from buildPlanHierarchy and explicit approved
 * component assignments against one complete Project inventory. Performs no remote reads or writes
 * and never creates fields/options or guesses missing components.
 */
export function proposeLevelComponentFieldValues(
  input: LevelComponentFieldInput,
  inventory: LevelComponentProjectInventory,
): LevelComponentProposalResult {
  if (
    !input ||
    !inventory ||
    !valid(input.projectId) ||
    inventory.projectId !== input.projectId ||
    inventory.complete !== true
  )
    throw new Error('invalid Project inventory binding');
  if (!input.hierarchy || typeof input.hierarchy !== 'object' || !input.hierarchy.scopeIssue)
    throw new Error('invalid hierarchy input');
  list(input.hierarchy.releases, 10000);
  list(input.hierarchy.candidates, 10000);
  list(input.componentAssignments, 10000);
  list(inventory.fields, 500);
  list(inventory.views, 500);
  list(inventory.items, 10000);
  if (!input.fields || typeof input.fields !== 'object')
    throw new Error('invalid field definitions');

  const levelDef = validateFieldDefinition(input.fields.level, 'Level');
  const componentDef = validateFieldDefinition(input.fields.component, 'Component');
  const levelLabels = resolveLevelLabels(input.fields.level.labels);

  const hierarchy = buildPlanHierarchy(input.hierarchy);
  const hierarchyByKey = new Map<string, (typeof hierarchy.issues)[number]>();
  for (const issue of hierarchy.issues) {
    if (!valid(issue.key)) throw new Error('invalid hierarchy issue key');
    hierarchyByKey.set(issue.key, issue);
    if (levelDef.type !== 'text') {
      const label = levelLabels[issue.level];
      if (!levelDef.options.includes(label))
        throw new Error('derived Level label is not an expected option');
    }
  }

  const componentOptionSet = new Set(componentDef.options);
  const componentAssignments = new Map<string, readonly string[]>();
  for (const assignment of input.componentAssignments) {
    if (!assignment || !valid(assignment.issueKey)) throw new Error('invalid component assignment');
    if (!hierarchyByKey.has(assignment.issueKey))
      throw new Error('unknown issue key in component assignment');
    if (componentAssignments.has(assignment.issueKey))
      throw new Error('duplicate component assignment');
    list(assignment.components, 500);
    const seenComponents = new Set<string>();
    for (const component of assignment.components) {
      if (!valid(component) || seenComponents.has(component))
        throw new Error('invalid or duplicate component value');
      seenComponents.add(component);
      if (componentDef.type !== 'text' && !componentOptionSet.has(component))
        throw new Error('component value is not an expected option');
    }
    if (componentDef.type === 'single_select' || componentDef.type === 'text') {
      if (seenComponents.size === 0)
        throw new Error('empty component assignment for single-value field');
      if (seenComponents.size > 1) throw new Error('multiple components for single-value field');
    }
    componentAssignments.set(assignment.issueKey, [...seenComponents].sort(compare));
  }

  // Validate complete Project inventory structural integrity and isolate option namespaces per field.
  const ids = new Set<string>([inventory.projectId]);
  const addId = (id: unknown) => {
    if (!valid(id) || ids.has(id)) throw new Error('invalid or duplicate inventory ID');
    ids.add(id);
  };

  type IndexedField = Readonly<{
    id: string;
    name: string;
    type: string;
    optionsByName: ReadonlyMap<string, string>;
  }>;
  const observedFields = new Map<string, IndexedField>();
  for (const field of inventory.fields) {
    if (!field || !valid(field.name) || !valid(field.type) || observedFields.has(field.name))
      throw new Error('invalid or duplicate inventory field');
    addId(field.id);
    list(field.options, 500);
    const optionsByName = new Map<string, string>();
    for (const option of field.options) {
      if (!option || !valid(option.name) || optionsByName.has(option.name))
        throw new Error('ambiguous or duplicate option');
      addId(option.id);
      optionsByName.set(option.name, option.id);
    }
    observedFields.set(field.name, {
      id: field.id,
      name: field.name,
      type: field.type,
      optionsByName,
    });
  }

  const viewNames = new Set<string>();
  for (const view of inventory.views) {
    if (!view || !valid(view.name) || viewNames.has(view.name))
      throw new Error('invalid or duplicate inventory view');
    viewNames.add(view.name);
    addId(view.id);
  }

  const itemIdByIssueKey = new Map<string, string>();
  for (const item of inventory.items) {
    if (!item || !valid(item.issueKey)) throw new Error('invalid inventory item');
    if (item.projectId !== undefined) {
      if (!valid(item.projectId) || item.projectId !== input.projectId)
        throw new Error('cross-project inventory item');
    }
    if (itemIdByIssueKey.has(item.issueKey)) throw new Error('ambiguous duplicate inventory item');
    addId(item.id);
    itemIdByIssueKey.set(item.issueKey, item.id);
  }

  const unassignedComponentIssueKeys = [...hierarchyByKey.keys()]
    .filter((issueKey) => !componentAssignments.has(issueKey))
    .sort(compare);

  const configIssues: ConfigurationIssue[] = [];
  const missingOptionKeys = new Set<string>();
  const addMissingOption = (
    fieldName: 'Level' | 'Component',
    fieldId: string,
    optionName: string,
  ) => {
    const key = `${fieldName}\0${optionName}`;
    if (missingOptionKeys.has(key)) return;
    missingOptionKeys.add(key);
    configIssues.push({ kind: 'missing_option', fieldName, fieldId, optionName });
  };

  const levelObserved = observedFields.get('Level');
  let levelReady = false;
  if (!levelObserved) {
    configIssues.push({ kind: 'missing_field', fieldName: 'Level' });
  } else if (levelObserved.type !== levelDef.type) {
    configIssues.push({
      kind: 'field_type_conflict',
      fieldName: 'Level',
      fieldId: levelObserved.id,
      expectedType: levelDef.type,
      actualType: levelObserved.type,
    });
  } else {
    levelReady = true;
  }

  const componentObserved = observedFields.get('Component');
  let componentReady = false;
  if (!componentObserved) {
    configIssues.push({ kind: 'missing_field', fieldName: 'Component' });
  } else if (componentObserved.type !== componentDef.type) {
    configIssues.push({
      kind: 'field_type_conflict',
      fieldName: 'Component',
      fieldId: componentObserved.id,
      expectedType: componentDef.type,
      actualType: componentObserved.type,
    });
  } else {
    componentReady = true;
  }

  const resolvedIssues: { issue: (typeof hierarchy.issues)[number]; itemId: string }[] = [];
  for (const issue of hierarchy.issues) {
    const itemId = itemIdByIssueKey.get(issue.key);
    if (!itemId) {
      configIssues.push({ kind: 'missing_item', issueKey: issue.key });
    } else {
      resolvedIssues.push({ issue, itemId });
    }
    if (levelReady && levelDef.type !== 'text') {
      const label = levelLabels[issue.level];
      if (!levelObserved!.optionsByName.has(label)) {
        addMissingOption('Level', levelObserved!.id, label);
      }
    }
    const assignedComponents = componentAssignments.get(issue.key);
    if (assignedComponents && componentReady && componentDef.type !== 'text') {
      for (const componentName of assignedComponents) {
        if (!componentObserved!.optionsByName.has(componentName)) {
          addMissingOption('Component', componentObserved!.id, componentName);
        }
      }
    }
  }

  if (configIssues.length > 0) {
    configIssues.sort(compareConfigIssues);
    return {
      status: 'unresolved',
      projectId: input.projectId,
      issues: configIssues,
      unassignedComponentIssueKeys,
    };
  }

  resolvedIssues.sort((left, right) => compare(left.itemId, right.itemId));
  const proposals: LevelComponentFieldValueProposal[] = [];
  for (const { issue, itemId } of resolvedIssues) {
    const levelLabel = levelLabels[issue.level];
    const levelValue =
      levelDef.type === 'text'
        ? levelLabel
        : levelDef.type === 'single_select'
          ? levelObserved!.optionsByName.get(levelLabel)!
          : [levelObserved!.optionsByName.get(levelLabel)!];
    proposals.push({
      issueKey: issue.key,
      itemId,
      fieldName: 'Level',
      fieldId: levelObserved!.id,
      value: levelValue,
    });

    const assignedComponents = componentAssignments.get(issue.key);
    if (assignedComponents !== undefined) {
      const componentValue =
        componentDef.type === 'text'
          ? assignedComponents[0]!
          : componentDef.type === 'single_select'
            ? componentObserved!.optionsByName.get(assignedComponents[0]!)!
            : assignedComponents
                .map((name) => componentObserved!.optionsByName.get(name)!)
                .sort(compare);
      proposals.push({
        issueKey: issue.key,
        itemId,
        fieldName: 'Component',
        fieldId: componentObserved!.id,
        value: componentValue,
      });
    }
  }

  return {
    status: 'ready',
    projectId: input.projectId,
    fields: {
      level: { fieldId: levelObserved!.id, type: levelDef.type },
      component: { fieldId: componentObserved!.id, type: componentDef.type },
    },
    proposals,
    unassignedComponentIssueKeys,
  };
}

/**
 * Compare scoped Project readback observations against proposals recomputed from buildPlanHierarchy,
 * explicit approved component assignments, and one complete Project inventory.
 */
export function compareLevelComponentReadback(
  input: LevelComponentFieldInput,
  inventory: LevelComponentProjectInventory,
  observations: readonly LevelComponentFieldObservation[],
): LevelComponentReadbackResult {
  const proposalResult = proposeLevelComponentFieldValues(input, inventory);
  list(observations, 20000);

  for (const observation of observations) {
    if (
      !observation ||
      !valid(observation.projectId) ||
      !valid(observation.itemId) ||
      !valid(observation.fieldId)
    )
      throw new Error('invalid Level or Component field observation');
    if (observation.projectId !== input.projectId)
      throw new Error('cross-project readback observation');
  }

  if (proposalResult.status === 'unresolved') {
    return {
      status: 'unresolved',
      projectId: proposalResult.projectId,
      issues: proposalResult.issues,
      unassignedComponentIssueKeys: proposalResult.unassignedComponentIssueKeys,
    };
  }

  const allowedItemIds = new Set(proposalResult.proposals.map((p) => p.itemId));
  const levelFieldId = proposalResult.fields.level.fieldId;
  const componentFieldId = proposalResult.fields.component.fieldId;
  const expectedByItemField = new Map<string, LevelComponentFieldValueProposal>();
  for (const proposal of proposalResult.proposals) {
    expectedByItemField.set(`${proposal.itemId}\0${proposal.fieldId}`, proposal);
  }

  const observedByItemField = new Map<string, string | readonly string[]>();
  for (const observation of observations) {
    if (!allowedItemIds.has(observation.itemId))
      throw new Error('observation references an unknown item');
    if (observation.fieldId !== levelFieldId && observation.fieldId !== componentFieldId)
      throw new Error('stale or unexpected field identity');

    const key = `${observation.itemId}\0${observation.fieldId}`;
    if (!expectedByItemField.has(key))
      throw new Error('observation references an unassigned Component item');
    if (observedByItemField.has(key)) throw new Error('duplicate field observation');

    let value: string | readonly string[];
    if (typeof observation.value === 'string') {
      value = observation.value;
    } else if (
      Array.isArray(observation.value) &&
      observation.value.length <= 500 &&
      Array.from(observation.value).every((id: unknown) => valid(id))
    ) {
      if (new Set(observation.value).size !== observation.value.length)
        throw new Error('duplicate observed option');
      value = [...observation.value].sort(compare);
    } else {
      throw new Error('invalid observed field value');
    }
    observedByItemField.set(key, value);
  }

  const entries: LevelComponentReadbackEntry[] = [];
  const verifiedEntries: LevelComponentReadbackEntry[] = [];
  const pendingEntries: LevelComponentReadbackEntry[] = [];
  const mismatchedEntries: LevelComponentReadbackEntry[] = [];

  for (const proposal of proposalResult.proposals) {
    const key = `${proposal.itemId}\0${proposal.fieldId}`;
    const expected = Array.isArray(proposal.value)
      ? [...proposal.value].sort(compare)
      : proposal.value;
    const observed = observedByItemField.get(key);
    if (observed === undefined) {
      const entry: LevelComponentReadbackEntry = {
        issueKey: proposal.issueKey,
        itemId: proposal.itemId,
        fieldName: proposal.fieldName,
        fieldId: proposal.fieldId,
        status: 'pending',
        expected,
      };
      entries.push(entry);
      pendingEntries.push(entry);
    } else if (sameValue(expected, observed)) {
      const entry: LevelComponentReadbackEntry = {
        issueKey: proposal.issueKey,
        itemId: proposal.itemId,
        fieldName: proposal.fieldName,
        fieldId: proposal.fieldId,
        status: 'verified',
        expected,
        observed,
      };
      entries.push(entry);
      verifiedEntries.push(entry);
    } else {
      const entry: LevelComponentReadbackEntry = {
        issueKey: proposal.issueKey,
        itemId: proposal.itemId,
        fieldName: proposal.fieldName,
        fieldId: proposal.fieldId,
        status: 'mismatch',
        expected,
        observed,
      };
      entries.push(entry);
      mismatchedEntries.push(entry);
    }
  }

  return {
    status: 'ready',
    projectId: proposalResult.projectId,
    complete: pendingEntries.length === 0,
    verified: pendingEntries.length === 0 && mismatchedEntries.length === 0,
    entries,
    verifiedEntries,
    pendingEntries,
    mismatchedEntries,
    unassignedComponentIssueKeys: proposalResult.unassignedComponentIssueKeys,
  };
}
