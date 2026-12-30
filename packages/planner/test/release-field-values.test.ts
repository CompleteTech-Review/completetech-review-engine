import { describe, expect, it } from 'vitest';
import {
  proposeReleaseFieldValues,
  type ReleaseFieldInput,
  type ReleaseMilestoneObservation,
} from '../src/release-field-values.js';
import type { ProjectInventory } from '../src/project-additions.js';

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
        { name: 'M4', id: 'option-m4' },
        { name: 'M5', id: 'option-m5' },
      ],
    },
  ],
};
const observation: ReleaseMilestoneObservation = {
  projectId: 'project',
  complete: true,
  milestones: [
    { id: 'milestone-4', title: 'M4' },
    { id: 'milestone-5', title: 'M5' },
  ],
};
const input: ReleaseFieldInput = {
  projectId: 'project',
  itemIds: ['item-2', 'item-1'],
  assignments: [
    { itemId: 'item-1', milestoneId: 'milestone-4' },
    { itemId: 'item-2', milestoneId: 'milestone-5' },
  ],
  field: { name: 'Release', type: 'single_select', options: ['M4', 'M5'] },
};

describe('Release field values', () => {
  it('resolves each observed milestone title to the existing option ID deterministically', () => {
    expect(proposeReleaseFieldValues(input, observation, inventory)).toEqual([
      { itemId: 'item-1', fieldId: 'release-field', value: 'option-m4' },
      { itemId: 'item-2', fieldId: 'release-field', value: 'option-m5' },
    ]);
  });

  it('uses the refreshed milestone identity and title after a rename', () => {
    const refreshed: ReleaseMilestoneObservation = {
      projectId: 'project',
      complete: true,
      milestones: [{ id: 'milestone-new', title: 'M4 renamed' }],
    };
    const refreshedInventory: ProjectInventory = {
      ...inventory,
      fields: [
        {
          ...inventory.fields[0]!,
          options: [{ name: 'M4 renamed', id: 'option-new' }],
        },
      ],
    };
    const refreshedInput: ReleaseFieldInput = {
      ...input,
      itemIds: ['item-1'],
      assignments: [{ itemId: 'item-1', milestoneId: 'milestone-new' }],
      field: { name: 'Release', type: 'single_select', options: ['M4 renamed'] },
    };
    expect(proposeReleaseFieldValues(refreshedInput, refreshed, refreshedInventory)).toEqual([
      { itemId: 'item-1', fieldId: 'release-field', value: 'option-new' },
    ]);
    expect(() =>
      proposeReleaseFieldValues(
        refreshedInput,
        { ...refreshed, milestones: [{ id: 'milestone-old', title: 'M4' }] },
        inventory,
      ),
    ).toThrow();
  });

  it('proposes the exact title for text and existing option membership for multi-select', () => {
    const textInventory = {
      ...inventory,
      fields: [{ ...inventory.fields[0]!, type: 'text', options: [] }],
    } as ProjectInventory;
    expect(
      proposeReleaseFieldValues(
        { ...input, field: { name: 'Release', type: 'text', options: [] } },
        observation,
        textInventory,
      )[0],
    ).toEqual({ itemId: 'item-1', fieldId: 'release-field', value: 'M4' });
    const multiInventory = {
      ...inventory,
      fields: [{ ...inventory.fields[0]!, type: 'multi_select' }],
    } as ProjectInventory;
    expect(
      proposeReleaseFieldValues(
        { ...input, field: { ...input.field, type: 'multi_select' } },
        observation,
        multiInventory,
      )[0],
    ).toEqual({ itemId: 'item-1', fieldId: 'release-field', value: ['option-m4'] });
  });

  it('rejects incomplete or mismatched observations and absent or mismatched fields', () => {
    for (const [milestones, projects] of [
      [observation, { ...inventory, projectId: 'other' }],
      [{ ...observation, complete: false }, inventory],
      [{ ...observation, projectId: 'other' }, inventory],
      [observation, { ...inventory, fields: [] }],
      [observation, { ...inventory, fields: [{ ...inventory.fields[0]!, type: 'text' }] }],
    ] as const)
      expect(() =>
        proposeReleaseFieldValues(input, milestones as ReleaseMilestoneObservation, projects),
      ).toThrow();
  });

  it('rejects missing evidence, stale options, duplicates and invalid item bindings', () => {
    const stale = {
      ...inventory,
      fields: [{ ...inventory.fields[0]!, options: [{ name: 'M5', id: 'option-m5' }] }],
    };
    for (const badInput of [
      { ...input, assignments: input.assignments.slice(1) },
      { ...input, assignments: [...input.assignments, input.assignments[0]!] },
      {
        ...input,
        assignments: [{ itemId: 'item-1', milestoneId: 'old-id' }, input.assignments[1]!],
      },
      { ...input, itemIds: [...input.itemIds, 'item-1'] },
      { ...input, field: { ...input.field, options: ['M5'] } },
    ])
      expect(() =>
        proposeReleaseFieldValues(badInput as ReleaseFieldInput, observation, inventory),
      ).toThrow();
    expect(() => proposeReleaseFieldValues(input, observation, stale)).toThrow('missing observed');
  });

  it('rejects duplicate milestone IDs and titles in the complete observation', () => {
    for (const milestones of [
      [
        { id: 'same', title: 'M4' },
        { id: 'same', title: 'M5' },
      ],
      [
        { id: 'm4', title: 'M4' },
        { id: 'm5', title: 'M4' },
      ],
    ])
      expect(() =>
        proposeReleaseFieldValues(input, { ...observation, milestones }, inventory),
      ).toThrow();
  });
});
