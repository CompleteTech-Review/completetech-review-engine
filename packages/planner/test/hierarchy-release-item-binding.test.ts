import { describe, expect, it } from 'vitest';
import { buildPlanHierarchy } from '../src/plan-hierarchy.js';
import { bindHierarchyReleaseItems } from '../src/hierarchy-release-item-binding.js';
import { comparePlannerReleaseReadback } from '../src/planner-release-readback.js';
import type { ProjectInventory } from '../src/project-additions.js';
import type { ReleaseMilestoneObservation } from '../src/release-field-values.js';

const hierarchy = buildPlanHierarchy({
  scopeIssue: { id: 'scope', title: 'Scope' },
  releases: [
    { id: 'r1', title: 'M4' },
    { id: 'r2', title: 'M5' },
  ],
  candidates: [
    { id: 'epic-1', title: 'Epic one', level: 'epic', parent: 'scope', release: 'r1' },
    { id: 'feature-1', title: 'Feature one', level: 'feature', parent: 'epic-1', release: 'r2' },
    { id: 'task-1', title: 'Task one', level: 'task', parent: 'feature-1', release: 'r1' },
    { id: 'task-2', title: 'Unscheduled task', level: 'task', parent: 'feature-1' },
    { id: 'epic-2', title: 'Epic two', level: 'epic', parent: 'scope', release: 'r2' },
    { id: 'feature-2', title: 'Feature two', level: 'feature', parent: 'epic-2' },
    { id: 'task-3', title: 'Task three', level: 'task', parent: 'feature-2', release: 'r2' },
  ],
});
const itemMappings = hierarchy.issues.map(({ key }, index) => ({
  issueKey: key,
  itemId: `item-${index}`,
}));
const milestoneMappings = [
  { milestoneKey: 'milestone:r2', milestoneId: 'ms-5' },
  { milestoneKey: 'milestone:r1', milestoneId: 'ms-4' },
];
const milestones: ReleaseMilestoneObservation = {
  projectId: 'project',
  complete: true,
  milestones: [
    { id: 'ms-4', title: 'M4' },
    { id: 'ms-5', title: 'M5' },
  ],
};
const inventory: ProjectInventory = {
  projectId: 'project',
  complete: true,
  views: [],
  fields: [
    {
      name: 'Release',
      type: 'single_select',
      id: 'release-field',
      options: [
        { name: 'M4', id: 'option-4' },
        { name: 'M5', id: 'option-5' },
      ],
    },
  ],
};
const field = { name: 'Release' as const, type: 'single_select' as const, options: ['M4', 'M5'] };

describe('hierarchy Release item binding', () => {
  it('binds only explicitly released issues through caller mappings and readback detects swaps', () => {
    const result = bindHierarchyReleaseItems(
      { projectId: 'project', hierarchy, itemMappings, milestoneMappings, field },
      milestones,
      inventory,
    );
    expect(result.input.itemIds).toHaveLength(5);
    expect(result.input.itemIds).not.toContain(
      itemMappings.find(({ issueKey }) => issueKey === 'issue:task-2')!.itemId,
    );
    expect(result.proposals.map(({ itemId, value }) => [itemId, value])).toEqual([
      [itemMappings.find(({ issueKey }) => issueKey === 'issue:epic-1')!.itemId, 'option-4'],
      [itemMappings.find(({ issueKey }) => issueKey === 'issue:feature-1')!.itemId, 'option-5'],
      [itemMappings.find(({ issueKey }) => issueKey === 'issue:task-1')!.itemId, 'option-4'],
      [itemMappings.find(({ issueKey }) => issueKey === 'issue:epic-2')!.itemId, 'option-5'],
      [itemMappings.find(({ issueKey }) => issueKey === 'issue:task-3')!.itemId, 'option-5'],
    ]);
    const observations = result.proposals.map((proposal, index) => ({
      projectId: 'project',
      itemId: proposal.itemId,
      fieldId: proposal.fieldId,
      value: index === 0 ? 'option-5' : proposal.value,
    }));
    const readback = comparePlannerReleaseReadback(
      result.input,
      milestones,
      inventory,
      observations,
    );
    expect(readback.complete).toBe(true);
    expect(readback.mismatches).toEqual([
      { itemId: result.proposals[0]!.itemId, expected: 'option-4', observed: 'option-5' },
    ]);
  });

  it('is stable when explicit mappings are reordered', () => {
    const first = bindHierarchyReleaseItems(
      { projectId: 'project', hierarchy, itemMappings, milestoneMappings, field },
      milestones,
      inventory,
    );
    const reordered = bindHierarchyReleaseItems(
      {
        projectId: 'project',
        hierarchy,
        itemMappings: [...itemMappings].reverse(),
        milestoneMappings: [...milestoneMappings].reverse(),
        field,
      },
      milestones,
      inventory,
    );
    expect(reordered).toEqual(first);
  });

  it('rejects duplicate destinations, stale IDs, changed titles, and mismatched Projects', () => {
    const base = { projectId: 'project', hierarchy, itemMappings, milestoneMappings, field };
    expect(() =>
      bindHierarchyReleaseItems(
        {
          ...base,
          itemMappings: itemMappings.map((mapping, index) =>
            index ? { ...mapping, itemId: itemMappings[0]!.itemId } : mapping,
          ),
        },
        milestones,
        inventory,
      ),
    ).toThrow(/duplicate/i);
    expect(() =>
      bindHierarchyReleaseItems(
        {
          ...base,
          milestoneMappings: [
            { milestoneKey: 'milestone:r1', milestoneId: 'ms-4' },
            { milestoneKey: 'milestone:r2', milestoneId: 'ms-4' },
          ],
        },
        milestones,
        inventory,
      ),
    ).toThrow(/duplicate/i);
    expect(() =>
      bindHierarchyReleaseItems(
        {
          ...base,
          milestoneMappings: [
            { milestoneKey: 'milestone:r1', milestoneId: 'stale' },
            { milestoneKey: 'milestone:r2', milestoneId: 'ms-5' },
          ],
        },
        milestones,
        inventory,
      ),
    ).toThrow(/title/i);
    expect(() =>
      bindHierarchyReleaseItems(
        base,
        {
          ...milestones,
          milestones: [
            { id: 'ms-4', title: 'Renamed' },
            { id: 'ms-5', title: 'M5' },
          ],
        },
        inventory,
      ),
    ).toThrow(/title/i);
    expect(() =>
      bindHierarchyReleaseItems({ ...base, projectId: 'other' }, milestones, inventory),
    ).toThrow();
  });
});
