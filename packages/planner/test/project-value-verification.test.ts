import { describe, expect, it } from 'vitest';
import {
  compareProjectValueVerification,
  type ProjectValueVerificationInput,
} from '../src/project-value-verification.js';
import type { ReleaseFieldObservation } from '../src/planner-release-readback.js';
import type {
  ReleaseFieldInput,
  ReleaseMilestoneObservation,
} from '../src/release-field-values.js';
import type { ProjectInventory } from '../src/project-additions.js';
import type { SpecialistsFieldInput } from '../src/specialists-field-values.js';
import type { SpecialistsFieldObservation } from '../src/specialist-field-readback.js';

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
        { name: 'M4', id: 'release-m4' },
        { name: 'M5', id: 'release-m5' },
      ],
    },
    {
      name: 'Specialists',
      type: 'multi_select',
      id: 'specialists-field',
      options: [
        { name: 'Alpha', id: 'specialist-alpha' },
        { name: 'Beta', id: 'specialist-beta' },
      ],
    },
  ],
};
const milestones: ReleaseMilestoneObservation = {
  projectId: 'project',
  complete: true,
  milestones: [
    { id: 'milestone-m4', title: 'M4' },
    { id: 'milestone-m5', title: 'M5' },
  ],
};
const release: ReleaseFieldInput = {
  projectId: 'project',
  itemIds: ['item-1', 'item-2'],
  assignments: [
    { itemId: 'item-1', milestoneId: 'milestone-m4' },
    { itemId: 'item-2', milestoneId: 'milestone-m5' },
  ],
  field: { name: 'Release', type: 'single_select', options: ['M4', 'M5'] },
};
const specialists: SpecialistsFieldInput = {
  projectId: 'project',
  itemIds: ['item-2', 'item-1'],
  assignments: [
    { itemId: 'item-1', specialistIds: ['alpha'] },
    { itemId: 'item-2', specialistIds: ['beta'] },
  ],
  mapping: [
    { specialistId: 'alpha', optionId: 'specialist-alpha' },
    { specialistId: 'beta', optionId: 'specialist-beta' },
  ],
};
const releaseRow = (itemId: string, value: string): ReleaseFieldObservation => ({
  projectId: 'project',
  itemId,
  fieldId: 'release-field',
  value,
});
const specialistsRow = (itemId: string, optionIds: string[]): SpecialistsFieldObservation => ({
  projectId: 'project',
  itemId,
  fieldId: 'specialists-field',
  optionIds,
});
const input = (
  overrides: Partial<ProjectValueVerificationInput> = {},
): ProjectValueVerificationInput => ({
  releaseInput: release,
  milestones,
  specialistsInput: specialists,
  inventory,
  releaseObservations: [releaseRow('item-1', 'release-m4'), releaseRow('item-2', 'release-m5')],
  specialistsObservations: [
    specialistsRow('item-1', ['specialist-alpha']),
    specialistsRow('item-2', ['specialist-beta']),
  ],
  ...overrides,
});

describe('Project Release and Specialists value verification', () => {
  it('verifies both fields from one complete inventory and the same approved item scope', () => {
    const result = compareProjectValueVerification(input());
    expect(result).toMatchObject({ complete: true, verified: true });
    expect(result.release.verified).toHaveLength(2);
    expect(result.specialists.verified).toBe(true);
  });

  it('does not verify a complete readback when specialists mismatch despite correct Release', () => {
    const result = compareProjectValueVerification(
      input({
        specialistsObservations: [
          specialistsRow('item-1', ['specialist-beta']),
          specialistsRow('item-2', ['specialist-beta']),
        ],
      }),
    );
    expect(result.complete).toBe(true);
    expect(result.verified).toBe(false);
    expect(result.release.mismatches).toEqual([]);
    expect(result.specialists.items[0]).toMatchObject({ itemId: 'item-1', status: 'mismatch' });
  });

  it('reports a missing Release assignment as an input error', () => {
    expect(() =>
      compareProjectValueVerification(
        input({ releaseInput: { ...release, assignments: release.assignments.slice(1) } }),
      ),
    ).toThrow('missing item assignment');
  });

  it('rejects specialist option IDs that are not in the shared Project inventory', () => {
    expect(() =>
      compareProjectValueVerification(
        input({
          specialistsInput: {
            ...specialists,
            mapping: [{ specialistId: 'alpha', optionId: 'foreign-project-option' }],
          },
        }),
      ),
    ).toThrow('invalid or ambiguous specialist mapping');
  });

  it('reports a read option ID from another Project as an unexpected value', () => {
    const result = compareProjectValueVerification(
      input({
        specialistsObservations: [
          specialistsRow('item-1', ['foreign-project-option']),
          specialistsRow('item-2', ['specialist-beta']),
        ],
      }),
    );
    expect(result.complete).toBe(true);
    expect(result.verified).toBe(false);
    expect(result.specialists.items[0]).toMatchObject({
      itemId: 'item-1',
      status: 'mismatch',
      unexpectedOptionIds: ['foreign-project-option'],
    });
  });

  it('accepts reordered observations and input item lists by item identity', () => {
    const result = compareProjectValueVerification(
      input({
        releaseInput: { ...release, itemIds: [...release.itemIds].reverse() },
        releaseObservations: [
          releaseRow('item-2', 'release-m5'),
          releaseRow('item-1', 'release-m4'),
        ],
        specialistsObservations: [
          specialistsRow('item-2', ['specialist-beta']),
          specialistsRow('item-1', ['specialist-alpha']),
        ],
      }),
    );
    expect(result.verified).toBe(true);
  });

  it('verifies an explicitly empty specialist set', () => {
    const emptyInput: SpecialistsFieldInput = {
      ...specialists,
      itemIds: ['item-1'],
      assignments: [{ itemId: 'item-1', specialistIds: [] }],
    };
    const result = compareProjectValueVerification(
      input({
        releaseInput: {
          ...release,
          itemIds: ['item-1'],
          assignments: [{ itemId: 'item-1', milestoneId: 'milestone-m4' }],
        },
        specialistsInput: emptyInput,
        releaseObservations: [releaseRow('item-1', 'release-m4')],
        specialistsObservations: [specialistsRow('item-1', [])],
      }),
    );
    expect(result.verified).toBe(true);
  });

  it('rejects different Project IDs and mixed approved item inventories before comparing', () => {
    expect(() =>
      compareProjectValueVerification(
        input({ specialistsInput: { ...specialists, projectId: 'other-project' } }),
      ),
    ).toThrow('Project scope mismatch');
    expect(() =>
      compareProjectValueVerification(
        input({ specialistsInput: { ...specialists, itemIds: ['item-1', 'item-3'] } }),
      ),
    ).toThrow('item scope mismatch');
  });

  it('keeps missing observations separate from unequal values', () => {
    const result = compareProjectValueVerification(
      input({
        releaseObservations: [releaseRow('item-1', 'release-m5')],
        specialistsObservations: [specialistsRow('item-1', ['specialist-alpha'])],
      }),
    );
    expect(result.complete).toBe(false);
    expect(result.verified).toBe(false);
    expect(result.release.missing.map(({ itemId }) => itemId)).toEqual(['item-2']);
    expect(result.release.mismatches.map(({ itemId }) => itemId)).toEqual(['item-1']);
    expect(result.specialists.items.map(({ status }) => status)).toEqual(['verified', 'pending']);
  });
});
