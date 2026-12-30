import { describe, expect, it } from 'vitest';
import {
  comparePlannerReleaseReadback,
  type ReleaseFieldObservation,
} from '../src/planner-release-readback.js';
import type {
  ReleaseFieldInput,
  ReleaseMilestoneObservation,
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
        { name: 'Customer option', id: 'option-extra' },
      ],
    },
  ],
};
const milestones: ReleaseMilestoneObservation = {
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
const row = (itemId: string, value: string | readonly string[]): ReleaseFieldObservation => ({
  projectId: 'project',
  itemId,
  fieldId: 'release-field',
  value,
});

describe('Planner Release field readback', () => {
  it('verifies exact resolved option IDs while retaining unrelated inventory options', () => {
    expect(
      comparePlannerReleaseReadback(input, milestones, inventory, [
        row('item-2', 'option-m5'),
        row('item-1', 'option-m4'),
      ]),
    ).toEqual({
      complete: true,
      verified: [
        { itemId: 'item-1', expected: 'option-m4', observed: 'option-m4' },
        { itemId: 'item-2', expected: 'option-m5', observed: 'option-m5' },
      ],
      missing: [],
      mismatches: [],
    });
  });

  it('reports missing readback separately from value mismatches', () => {
    expect(
      comparePlannerReleaseReadback(input, milestones, inventory, [row('item-1', 'option-m5')]),
    ).toEqual({
      complete: false,
      verified: [],
      missing: [{ itemId: 'item-2', expected: 'option-m5' }],
      mismatches: [{ itemId: 'item-1', expected: 'option-m4', observed: 'option-m5' }],
    });
  });

  it('supports renamed milestones using fresh milestone and option identities', () => {
    const refreshedMilestones: ReleaseMilestoneObservation = {
      projectId: 'project',
      complete: true,
      milestones: [{ id: 'milestone-renamed', title: 'M4 renamed' }],
    };
    const refreshedInventory: ProjectInventory = {
      ...inventory,
      fields: [
        {
          ...inventory.fields[0]!,
          options: [
            { name: 'M4 renamed', id: 'option-renamed' },
            { name: 'Customer option', id: 'option-extra' },
          ],
        },
      ],
    };
    const refreshedInput: ReleaseFieldInput = {
      ...input,
      itemIds: ['item-1'],
      assignments: [{ itemId: 'item-1', milestoneId: 'milestone-renamed' }],
      field: { name: 'Release', type: 'single_select', options: ['M4 renamed'] },
    };
    expect(
      comparePlannerReleaseReadback(refreshedInput, refreshedMilestones, refreshedInventory, [
        row('item-1', 'option-renamed'),
      ]).verified,
    ).toEqual([{ itemId: 'item-1', expected: 'option-renamed', observed: 'option-renamed' }]);
  });

  it('compares text exactly and supported multi-select values by option membership', () => {
    const textInventory: ProjectInventory = {
      ...inventory,
      fields: [{ ...inventory.fields[0]!, type: 'text', options: [] }],
    };
    expect(
      comparePlannerReleaseReadback(
        { ...input, field: { name: 'Release', type: 'text', options: [] } },
        milestones,
        textInventory,
        [row('item-1', 'M4')],
      ).verified,
    ).toHaveLength(1);

    const multiInventory: ProjectInventory = {
      ...inventory,
      fields: [{ ...inventory.fields[0]!, type: 'multi_select' }],
    };
    expect(
      comparePlannerReleaseReadback(
        { ...input, field: { ...input.field, type: 'multi_select' } },
        milestones,
        multiInventory,
        [row('item-1', ['option-m4'])],
      ).verified,
    ).toHaveLength(1);
  });

  it('reports unusual observed text exactly without hiding other item results', () => {
    const textInventory: ProjectInventory = {
      ...inventory,
      fields: [{ ...inventory.fields[0]!, type: 'text', options: [] }],
    };
    for (const observedText of ['M4 ', '', 'x'.repeat(257)]) {
      const result = comparePlannerReleaseReadback(
        { ...input, field: { name: 'Release', type: 'text', options: [] } },
        milestones,
        textInventory,
        [row('item-1', observedText), row('item-2', 'M5')],
      );
      expect(result).toEqual({
        complete: true,
        verified: [{ itemId: 'item-2', expected: 'M5', observed: 'M5' }],
        missing: [],
        mismatches: [{ itemId: 'item-1', expected: 'M4', observed: observedText }],
      });
    }
  });

  it('rejects duplicate item observations, stale field identities and unknown items', () => {
    expect(() =>
      comparePlannerReleaseReadback(input, milestones, inventory, [
        row('item-1', 'option-m4'),
        row('item-1', 'option-m4'),
      ]),
    ).toThrow('duplicate Release item observation');
    expect(() =>
      comparePlannerReleaseReadback(input, milestones, inventory, [
        { ...row('item-1', 'option-m4'), fieldId: 'recreated-field' },
      ]),
    ).toThrow('stale Release field identity');
    expect(() =>
      comparePlannerReleaseReadback(input, milestones, inventory, [
        row('unknown-item', 'option-m4'),
      ]),
    ).toThrow('unknown item');
  });

  it('reports obsolete option identities as mismatches and rejects duplicate observed options', () => {
    const mismatch = comparePlannerReleaseReadback(input, milestones, inventory, [
      row('item-1', 'old-option-id'),
    ]);
    expect(mismatch.mismatches).toEqual([
      { itemId: 'item-1', expected: 'option-m4', observed: 'old-option-id' },
    ]);
    const multiInventory: ProjectInventory = {
      ...inventory,
      fields: [{ ...inventory.fields[0]!, type: 'multi_select' }],
    };
    expect(() =>
      comparePlannerReleaseReadback(
        { ...input, field: { ...input.field, type: 'multi_select' } },
        milestones,
        multiInventory,
        [row('item-1', ['option-m4', 'option-m4'])],
      ),
    ).toThrow('duplicate observed Release option');
  });

  it('fails closed when the Release field is missing or the inventory is incomplete', () => {
    expect(() =>
      comparePlannerReleaseReadback(input, milestones, { ...inventory, fields: [] }, []),
    ).toThrow('missing or mismatched Release field');
    expect(() =>
      comparePlannerReleaseReadback(
        input,
        milestones,
        { ...inventory, complete: false } as unknown as ProjectInventory,
        [],
      ),
    ).toThrow('invalid Project observation binding');
  });
});
