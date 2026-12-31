import { describe, expect, it } from 'vitest';
import { classifyChangedAreas, evaluateRoutingFloor } from '@ctr/core';
import { proposeSpecialistsFieldValues, type SpecialistsFieldInput } from '@ctr/planner';
import {
  evaluateReferencedIssueSpecialistsPages,
  type SpecialistsFieldPageReader,
} from '../src/specialist-field-pages.js';
import type { IssueAssociations } from '../src/referenced-issue-specialists.js';

const projectId = 'PVT_synthetic_project';
const fieldId = 'PVTSSF_synthetic_specialists';
const binding = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: '0123456789abcdef0123456789abcdef01234567',
};
const observedAt = new Date(1_000).toISOString();
const inventory = {
  projectId,
  complete: true,
  views: [],
  fields: [
    {
      name: 'Specialists',
      type: 'multi_select',
      id: fieldId,
      options: [
        { name: 'API Shield', id: 'opt_api' },
        { name: 'Data Guard', id: 'opt_data' },
        { name: 'Doc Smith', id: 'opt_docs' },
        { name: 'Threat Sentinel', id: 'opt_threat' },
      ],
    },
  ],
} as const;
const mapping = [
  { specialistId: 'api-shield', optionId: 'opt_api' },
  { specialistId: 'data-guard', optionId: 'opt_data' },
  { specialistId: 'doc-smith', optionId: 'opt_docs' },
  { specialistId: 'threat-sentinel', optionId: 'opt_threat' },
] as const;
const associations: IssueAssociations = {
  binding,
  referencedIssueNumbers: [101, 202, 303],
  closingIssueNumbers: [202, 303],
  itemByIssue: new Map([
    [101, 'item-101'],
    [202, 'item-202'],
    [303, 'item-303'],
  ]),
};
const floor = {
  classification: classifyChangedAreas(['docs/guide.md']),
  context: { labels: ['handbook'], risk: 'low' as const },
  conditions: { 'handbook-editor': { paths: ['docs/**'], labels: ['handbook'] } },
  policy: { mandatoryAgents: ['house-style'] },
};
const baseInput: SpecialistsFieldInput = {
  projectId,
  itemIds: ['item-101', 'item-202', 'item-303', 'item-unrelated'],
  assignments: [
    { itemId: 'item-101', specialistIds: ['doc-smith', 'api-shield'] },
    { itemId: 'item-202', specialistIds: ['api-shield', 'threat-sentinel'] },
    { itemId: 'item-303', specialistIds: ['doc-smith', 'data-guard'] },
    { itemId: 'item-unrelated', specialistIds: ['data-guard'] },
  ],
  mapping,
};

function pageReader(
  values: ReadonlyMap<string, readonly string[]>,
  options: { omitItem?: string; changedFinalTimestamp?: boolean } = {},
): SpecialistsFieldPageReader {
  return async ({ cursor }) => {
    const secondPage = cursor === 'page-2';
    const itemIds = secondPage ? ['item-303'] : ['item-101', 'item-202'];
    const items = itemIds
      .filter((itemId) => itemId !== options.omitItem)
      .map((itemId) => ({ itemId, optionIds: values.get(itemId) ?? [] }));
    return {
      projectId,
      fieldId,
      observedAt:
        secondPage && options.changedFinalTimestamp ? new Date(1_001).toISOString() : observedAt,
      items,
      hasNextPage: !secondPage,
      endCursor: secondPage ? null : 'page-2',
    };
  };
}

function evaluate(readPage: SpecialistsFieldPageReader) {
  return evaluateReferencedIssueSpecialistsPages({
    projectId,
    fieldId,
    binding,
    associations,
    mapping,
    readPage,
    maxReadAgeMs: 100,
    maxPages: 3,
    now: 1_050,
    floor,
  });
}

function proposedValues(input: SpecialistsFieldInput): Map<string, readonly string[]> {
  return new Map(
    proposeSpecialistsFieldValues(input, inventory).map(({ itemId, optionIds }) => [
      itemId,
      optionIds,
    ]),
  );
}

describe('planned Specialists through the paginated reader', () => {
  it('adds the union from all closing issues over page partitions and excludes unrelated assignments', async () => {
    const values = proposedValues(baseInput);
    const baseline = evaluateRoutingFloor(floor);
    const result = await evaluate(pageReader(values));

    // Compute the expected specialist union from the original assignments, partitioned by page.
    const pageOneUnion = new Set(['api-shield', 'threat-sentinel']);
    const pageTwoUnion = new Set(['data-guard', 'doc-smith']);
    const expectedUnion = new Set([...pageOneUnion, ...pageTwoUnion]);
    const expectedFloor = [...new Set([...baseline.mandatoryAgents, ...expectedUnion])].sort();
    expect(result.mandatoryAgents).toEqual(expectedFloor);
    expect(result.mandatoryAgents).not.toContain('unrelated-agent');
    expect(values.get('item-unrelated')).toEqual(['opt_data']);
    expect(result.mandatoryAgents.filter((agent) => agent === 'api-shield')).toHaveLength(1);
    expect(result.mandatoryAgents.filter((agent) => agent === 'doc-smith')).toHaveLength(1);
  });

  it('preserves the original floor after assignments are removed from associated issues', async () => {
    const removedInput: SpecialistsFieldInput = {
      ...baseInput,
      assignments: baseInput.assignments.map((assignment) =>
        assignment.itemId !== 'item-unrelated' ? { ...assignment, specialistIds: [] } : assignment,
      ),
    };
    const result = await evaluate(pageReader(proposedValues(removedInput)));
    const baseline = evaluateRoutingFloor(floor);
    expect(result.mandatoryAgents).toEqual(baseline.mandatoryAgents);
    expect(result.mandatoryAgents).toContain('house-style');
    expect(result.mandatoryAgents).toContain('handbook-editor');
  });

  it('rejects a different final-page observation timestamp without returning partial routing', async () => {
    await expect(
      evaluate(pageReader(proposedValues(baseInput), { changedFinalTimestamp: true })),
    ).rejects.toThrow(/observation identity/i);
  });

  it('rejects incomplete page evidence without returning a partial routed result', async () => {
    await expect(
      evaluate(pageReader(proposedValues(baseInput), { omitItem: 'item-303' })),
    ).rejects.toThrow(/incomplete Specialists item inventory/i);
  });
});
