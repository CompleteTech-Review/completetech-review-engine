import type { buildPlanHierarchy } from './plan-hierarchy.js';
import {
  proposeReleaseFieldValues,
  type ReleaseFieldDefinition,
  type ReleaseFieldInput,
  type ReleaseMilestoneObservation,
  type ReleaseFieldProposal,
} from './release-field-values.js';
import type { ProjectInventory } from './project-additions.js';

type PlanHierarchy = ReturnType<typeof buildPlanHierarchy>;

export type HierarchyReleaseItemBindingInput = Readonly<{
  projectId: string;
  hierarchy: PlanHierarchy;
  /** One explicit Project item mapping for every hierarchy issue. */
  itemMappings: readonly Readonly<{ issueKey: string; itemId: string }>[];
  /** One explicit observed milestone ID mapping for every decided milestone. */
  milestoneMappings: readonly Readonly<{ milestoneKey: string; milestoneId: string }>[];
  field: ReleaseFieldDefinition;
}>;

export type HierarchyReleaseItemBindingResult = Readonly<{
  input: ReleaseFieldInput;
  proposals: readonly ReleaseFieldProposal[];
}>;

function valid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

/** Bind decided hierarchy releases to explicit Project item and observed milestone identities. */
export function bindHierarchyReleaseItems(
  input: HierarchyReleaseItemBindingInput,
  milestones: ReleaseMilestoneObservation,
  inventory: ProjectInventory,
): HierarchyReleaseItemBindingResult {
  if (!input || !input.hierarchy || !valid(input.projectId))
    throw new Error('invalid hierarchy binding');

  const issueKeys = new Set(input.hierarchy.issues.map(({ key }) => key));
  const itemByIssue = new Map<string, string>();
  const itemIds = new Set<string>();
  if (!Array.isArray(input.itemMappings) || input.itemMappings.length !== issueKeys.size)
    throw new Error('missing or extra issue-to-item mapping');
  for (const mapping of input.itemMappings) {
    if (
      !mapping ||
      !issueKeys.has(mapping.issueKey) ||
      itemByIssue.has(mapping.issueKey) ||
      !valid(mapping.itemId) ||
      itemIds.has(mapping.itemId)
    )
      throw new Error('invalid or duplicate issue-to-item mapping destination');
    itemByIssue.set(mapping.issueKey, mapping.itemId);
    itemIds.add(mapping.itemId);
  }

  const releaseByKey = new Map(input.hierarchy.milestones.map(({ key, title }) => [key, title]));
  const observedById = new Map(milestones?.milestones?.map(({ id, title }) => [id, title]) ?? []);
  const milestoneByKey = new Map<string, string>();
  const milestoneIds = new Set<string>();
  if (
    !Array.isArray(input.milestoneMappings) ||
    input.milestoneMappings.length !== releaseByKey.size
  )
    throw new Error('missing or extra milestone-key-to-ID mapping');
  for (const mapping of input.milestoneMappings) {
    if (
      !mapping ||
      !releaseByKey.has(mapping.milestoneKey) ||
      milestoneByKey.has(mapping.milestoneKey) ||
      !valid(mapping.milestoneId) ||
      milestoneIds.has(mapping.milestoneId)
    )
      throw new Error('invalid or duplicate milestone mapping destination');
    const expectedTitle = releaseByKey.get(mapping.milestoneKey)!;
    if (observedById.get(mapping.milestoneId) !== expectedTitle)
      throw new Error('observed milestone title does not match decided release');
    milestoneByKey.set(mapping.milestoneKey, mapping.milestoneId);
    milestoneIds.add(mapping.milestoneId);
  }

  const assignments = input.hierarchy.issues.flatMap((issue) => {
    if (issue.milestone === undefined) return [];
    const milestoneId = milestoneByKey.get(issue.milestone);
    const itemId = itemByIssue.get(issue.key);
    if (!milestoneId || !itemId) throw new Error('missing issue or decided milestone mapping');
    return [{ itemId, milestoneId }];
  });
  const releaseInput: ReleaseFieldInput = {
    projectId: input.projectId,
    itemIds: assignments.map(({ itemId }) => itemId),
    assignments,
    field: input.field,
  };
  return {
    input: releaseInput,
    proposals: proposeReleaseFieldValues(releaseInput, milestones, inventory),
  };
}
