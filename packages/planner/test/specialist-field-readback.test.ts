import { describe, expect, it } from 'vitest';
import {
  compareSpecialistsFieldReadback,
  type SpecialistsFieldObservation,
} from '../src/specialist-field-readback.js';
import type { SpecialistsFieldInput } from '../src/specialists-field-values.js';
import type { ProjectInventory } from '../src/project-additions.js';

const inventory: ProjectInventory = {
  projectId: 'project',
  complete: true,
  views: [],
  fields: [
    {
      name: 'Specialists',
      type: 'multi_select',
      id: 'field-current',
      options: [
        { name: 'Alpha display', id: 'option-a' },
        { name: 'Beta display', id: 'option-b' },
        { name: 'Gamma display', id: 'option-c' },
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
    { itemId: 'item-2', specialistIds: ['gamma'] },
  ],
  mapping: [
    { specialistId: 'alpha', optionId: 'option-a' },
    { specialistId: 'beta', optionId: 'option-b' },
    { specialistId: 'gamma', optionId: 'option-c' },
  ],
};
const observed = (...entries: SpecialistsFieldObservation[]): SpecialistsFieldObservation[] =>
  entries;
const row = (itemId: string, optionIds: string[]): SpecialistsFieldObservation => ({
  projectId: 'project',
  itemId,
  fieldId: 'field-current',
  optionIds,
});

describe('Specialists field readback', () => {
  it('verifies every item independent of option order', () => {
    expect(
      compareSpecialistsFieldReadback(
        input,
        inventory,
        observed(
          row('item-2', ['option-c']),
          row('item-empty', []),
          row('item-1', ['option-b', 'option-a']),
        ),
      ),
    ).toEqual({
      complete: true,
      verified: true,
      items: [
        { itemId: 'item-1', status: 'verified', missingOptionIds: [], unexpectedOptionIds: [] },
        { itemId: 'item-2', status: 'verified', missingOptionIds: [], unexpectedOptionIds: [] },
        { itemId: 'item-empty', status: 'verified', missingOptionIds: [], unexpectedOptionIds: [] },
      ],
    });
  });

  it('distinguishes an absent read from a confirmed empty value', () => {
    const result = compareSpecialistsFieldReadback(
      input,
      inventory,
      observed(row('item-empty', [])),
    );
    expect(result.complete).toBe(false);
    expect(result.verified).toBe(false);
    expect(result.items).toEqual([
      {
        itemId: 'item-1',
        status: 'pending',
        missingOptionIds: ['option-a', 'option-b'],
        unexpectedOptionIds: [],
      },
      {
        itemId: 'item-2',
        status: 'pending',
        missingOptionIds: ['option-c'],
        unexpectedOptionIds: [],
      },
      { itemId: 'item-empty', status: 'verified', missingOptionIds: [], unexpectedOptionIds: [] },
    ]);
  });

  it('reports missing and unexpected selections per item', () => {
    const result = compareSpecialistsFieldReadback(
      input,
      inventory,
      observed(
        row('item-1', ['option-a']),
        row('item-2', ['option-c', 'option-b']),
        row('item-empty', []),
      ),
    );
    expect(result.verified).toBe(false);
    expect(result.items).toEqual([
      {
        itemId: 'item-1',
        status: 'mismatch',
        missingOptionIds: ['option-b'],
        unexpectedOptionIds: [],
      },
      {
        itemId: 'item-2',
        status: 'mismatch',
        missingOptionIds: [],
        unexpectedOptionIds: ['option-b'],
      },
      { itemId: 'item-empty', status: 'verified', missingOptionIds: [], unexpectedOptionIds: [] },
    ]);
  });

  it('rejects conflicting duplicate observations and a recreated same-name field', () => {
    expect(() =>
      compareSpecialistsFieldReadback(
        input,
        inventory,
        observed(row('item-1', ['option-a']), row('item-1', ['option-b'])),
      ),
    ).toThrow('conflicting duplicate');
    expect(() =>
      compareSpecialistsFieldReadback(input, inventory, [
        { ...row('item-1', ['option-a', 'option-b']), fieldId: 'field-recreated' },
      ]),
    ).toThrow('stale Specialists field identity');
  });

  it('rejects incomplete inventories before reporting a result', () => {
    expect(() =>
      compareSpecialistsFieldReadback(
        input,
        { ...inventory, complete: false } as unknown as ProjectInventory,
        [],
      ),
    ).toThrow('invalid Project inventory binding');
  });
});
