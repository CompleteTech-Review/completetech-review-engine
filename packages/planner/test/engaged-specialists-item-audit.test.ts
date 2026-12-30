import { describe, expect, it } from 'vitest';
import { auditEngagedSpecialistsByItem } from '../src/engaged-specialists-item-audit.js';
import type { SpecialistsFieldInput } from '../src/specialists-field-values.js';
import type { ProjectInventory } from '../src/project-additions.js';
import type { SpecialistsFieldObservation } from '../src/specialist-field-readback.js';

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
        { name: 'Alpha', id: 'option-a' },
        { name: 'Beta', id: 'option-b' },
        { name: 'Gamma', id: 'option-c' },
        { name: 'Delta', id: 'option-d' },
      ],
    },
  ],
};
const assignments: SpecialistsFieldInput = {
  projectId: 'project',
  itemIds: ['item-one', 'item-two'],
  assignments: [
    { itemId: 'item-one', specialistIds: ['alpha', 'beta'] },
    { itemId: 'item-two', specialistIds: ['gamma'] },
  ],
  mapping: [
    { specialistId: 'alpha', optionId: 'option-a' },
    { specialistId: 'beta', optionId: 'option-b' },
    { specialistId: 'gamma', optionId: 'option-c' },
    { specialistId: 'delta', optionId: 'option-d' },
  ],
};
const observation = (
  itemId: string,
  optionIds: string[],
  fieldId = 'field-current',
): SpecialistsFieldObservation => ({
  projectId: 'project',
  itemId,
  fieldId,
  optionIds,
});

describe('engaged specialists item audit', () => {
  it('keeps the deduplicated global contributor count distinct from item assignments', () => {
    const result = auditEngagedSpecialistsByItem(
      assignments,
      {
        rounds: [
          { questions: [{ specialistId: 'alpha' }, { specialistId: 'alpha' }] },
          { questions: [{ specialistId: 'gamma' }] },
        ],
        recommendations: [
          { specialistId: 'delta', text: 'private recommendation text', label: 'Recommended' },
        ],
      },
      inventory,
      [observation('item-one', ['option-a', 'option-b']), observation('item-two', ['option-c'])],
    );
    expect(result).toEqual({
      globalContributorCount: 3,
      items: [
        {
          itemId: 'item-one',
          assignedSpecialistsWithoutContribution: ['beta'],
          fieldStatus: 'verified',
          missingOptionIds: [],
          unexpectedOptionIds: [],
        },
        {
          itemId: 'item-two',
          assignedSpecialistsWithoutContribution: [],
          fieldStatus: 'verified',
          missingOptionIds: [],
          unexpectedOptionIds: [],
        },
      ],
      complete: true,
      verified: false,
    });
    expect(JSON.stringify(result)).not.toContain('private recommendation text');
  });

  it('counts recommendation-only contributors and ignores inactive invitees', () => {
    const result = auditEngagedSpecialistsByItem(
      assignments,
      {
        rounds: [{ questions: [{ specialistId: 'alpha' }] }],
        recommendations: [{ specialistId: 'gamma', text: 'text omitted', label: 'Caution' }],
        engagements: [{ specialistId: 'beta', active: false }],
      } as never,
      inventory,
      [],
    );
    expect(result.globalContributorCount).toBe(2);
    expect(result.items[0]?.assignedSpecialistsWithoutContribution).toEqual(['beta']);
    expect(result.items[1]?.assignedSpecialistsWithoutContribution).toEqual([]);
  });

  it('keeps different per-item assignments separate and reports option discrepancies separately', () => {
    const result = auditEngagedSpecialistsByItem(
      assignments,
      {
        rounds: [
          {
            questions: [
              { specialistId: 'alpha' },
              { specialistId: 'beta' },
              { specialistId: 'gamma' },
              { specialistId: 'delta' },
            ],
          },
        ],
        recommendations: [],
      },
      inventory,
      [observation('item-one', ['option-a', 'option-d']), observation('item-two', ['option-c'])],
    );
    expect(result.items).toEqual([
      {
        itemId: 'item-one',
        assignedSpecialistsWithoutContribution: [],
        fieldStatus: 'mismatch',
        missingOptionIds: ['option-b'],
        unexpectedOptionIds: ['option-d'],
      },
      {
        itemId: 'item-two',
        assignedSpecialistsWithoutContribution: [],
        fieldStatus: 'verified',
        missingOptionIds: [],
        unexpectedOptionIds: [],
      },
    ]);
  });

  it('reports missing observations as pending and assigned specialists without evidence', () => {
    const result = auditEngagedSpecialistsByItem(
      assignments,
      { rounds: [], recommendations: [] },
      inventory,
      [],
    );
    expect(result.complete).toBe(false);
    expect(result.verified).toBe(false);
    expect(
      result.items.map(({ fieldStatus, assignedSpecialistsWithoutContribution }) => [
        fieldStatus,
        assignedSpecialistsWithoutContribution,
      ]),
    ).toEqual([
      ['pending', ['alpha', 'beta']],
      ['pending', ['gamma']],
    ]);
  });

  it('rejects stale field identities', () => {
    expect(() =>
      auditEngagedSpecialistsByItem(assignments, { rounds: [], recommendations: [] }, inventory, [
        observation('item-one', ['option-a', 'option-b'], 'field-recreated'),
      ]),
    ).toThrow('stale Specialists field identity');
  });
});
