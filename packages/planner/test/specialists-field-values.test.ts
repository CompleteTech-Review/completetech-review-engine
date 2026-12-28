import { describe, expect, it } from 'vitest';
import {
  proposeSpecialistsFieldValues,
  type SpecialistsFieldInput,
} from '../src/specialists-field-values.js';
import type { ProjectInventory } from '../src/project-additions.js';

const inventory: ProjectInventory = {
  projectId: 'project',
  complete: true,
  views: [],
  fields: [
    {
      name: 'Specialists',
      type: 'multi_select',
      id: 'field',
      options: [
        { name: 'Alpha display', id: 'option-a' },
        { name: 'Beta display', id: 'option-b' },
      ],
    },
  ],
};
const input: SpecialistsFieldInput = {
  projectId: 'project',
  itemIds: ['item-2', 'item-1', 'item-empty'],
  assignments: [
    { itemId: 'item-1', specialistIds: ['beta', 'alpha'] },
    { itemId: 'item-empty', specialistIds: [] },
    { itemId: 'item-2', specialistIds: ['beta'] },
  ],
  mapping: [
    { specialistId: 'alpha', optionId: 'option-a' },
    { specialistId: 'beta', optionId: 'option-b' },
  ],
};

describe('Specialists field values', () => {
  it('proposes exact membership for every item, including explicit empty, using observed IDs', () => {
    const before = structuredClone({ input, inventory });
    expect(proposeSpecialistsFieldValues(input, inventory)).toEqual([
      { itemId: 'item-1', fieldId: 'field', optionIds: ['option-a', 'option-b'] },
      { itemId: 'item-2', fieldId: 'field', optionIds: ['option-b'] },
      { itemId: 'item-empty', fieldId: 'field', optionIds: [] },
    ]);
    expect({ input, inventory }).toEqual(before);
  });

  it('is deterministic under reordering of items, assignments, mappings, specialists and options', () => {
    const reordered = structuredClone(input);
    const reversedInventory = structuredClone(inventory);
    expect(
      proposeSpecialistsFieldValues(
        {
          ...reordered,
          itemIds: [...reordered.itemIds].reverse(),
          assignments: [...reordered.assignments]
            .reverse()
            .map((a) => ({ ...a, specialistIds: [...a.specialistIds].reverse() })),
          mapping: [...reordered.mapping].reverse(),
        },
        {
          ...reversedInventory,
          fields: reversedInventory.fields.map((f) => ({
            ...f,
            options: [...f.options].reverse(),
          })),
        },
      ),
    ).toEqual(proposeSpecialistsFieldValues(input, inventory));
  });

  it('rejects missing, extra and duplicate items or assignments and duplicate specialists', () => {
    for (const invalid of [
      { ...input, itemIds: [...input.itemIds, 'absent'] },
      { ...input, itemIds: ['item-1'] },
      { ...input, itemIds: [...input.itemIds, 'item-1'] },
      { ...input, assignments: [...input.assignments, input.assignments[0]!] },
      {
        ...input,
        assignments: [
          { itemId: 'item-1', specialistIds: ['alpha', 'alpha'] },
          ...input.assignments.slice(1),
        ],
      },
      { ...input, assignments: [{ itemId: 'item-1' }, ...input.assignments.slice(1)] },
    ])
      expect(() =>
        proposeSpecialistsFieldValues(invalid as SpecialistsFieldInput, inventory),
      ).toThrow();
  });

  it('rejects incomplete and wrong-scope observations, ambiguous fields and invalid options', () => {
    const field = inventory.fields[0]!;
    for (const invalid of [
      { ...inventory, projectId: 'other' },
      { ...inventory, complete: false },
      { ...inventory, fields: [] },
      { ...inventory, fields: [field, { ...field, id: 'another' }] },
      { ...inventory, fields: [{ ...field, type: 'text', options: [] }] },
      {
        ...inventory,
        fields: [{ ...field, options: [field.options[0]!, { name: 'other', id: 'option-a' }] }],
      },
      {
        ...inventory,
        fields: [
          { ...field, options: [field.options[0]!, { name: 'Alpha display', id: 'other' }] },
        ],
      },
    ])
      expect(() => proposeSpecialistsFieldValues(input, invalid as ProjectInventory)).toThrow();
  });

  it('refuses missing, stale, duplicate or many-to-one mappings instead of inferring names', () => {
    for (const mapping of [
      [],
      [input.mapping[0]!],
      [...input.mapping, input.mapping[0]!],
      [input.mapping[0]!, { specialistId: 'beta', optionId: 'option-a' }],
      [input.mapping[0]!, { specialistId: 'beta', optionId: 'missing' }],
    ])
      expect(() => proposeSpecialistsFieldValues({ ...input, mapping }, inventory)).toThrow();
  });

  it('allows single-select only when each assignment contains at most one specialist', () => {
    const single = {
      ...inventory,
      fields: inventory.fields.map((f) => ({ ...f, type: 'single_select' })),
    };
    expect(() => proposeSpecialistsFieldValues(input, single)).toThrow();
    const oneEach = {
      ...input,
      assignments: input.assignments.map((a) => ({
        ...a,
        specialistIds: a.specialistIds.slice(0, 1),
      })),
    };
    expect(proposeSpecialistsFieldValues(oneEach, single)).toHaveLength(3);
  });
});
