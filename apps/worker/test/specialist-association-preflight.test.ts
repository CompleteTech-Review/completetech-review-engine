import { describe, expect, it } from 'vitest';
import { classifyChangedAreas } from '@ctr/core';
import {
  evaluateReferencedIssueSpecialists,
  type IssueAssociations,
  type SpecialistsFieldRead,
} from '../src/referenced-issue-specialists.js';
import {
  evaluateReferencedIssueSpecialistsPages,
  type SpecialistsFieldPage,
} from '../src/specialist-field-pages.js';

const binding = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: '0123456789abcdef0123456789abcdef01234567',
};
const projectId = 'project-1';
const fieldId = 'specialists-1';
const mapping = [
  { specialistId: 'api-shield', optionId: 'api' },
  { specialistId: 'doc-smith', optionId: 'docs' },
];
const floor = {
  classification: classifyChangedAreas(['src/api.ts']),
  context: { labels: [], risk: 'low' as const },
  conditions: {},
  policy: { mandatoryAgents: ['house-style'] },
};
const baseAssociations: IssueAssociations = {
  binding,
  referencedIssueNumbers: [101, 202],
  closingIssueNumbers: [202],
  itemByIssue: new Map([
    [101, 'item-101'],
    [202, 'item-202'],
  ]),
};
const observedAt = new Date(1_000).toISOString();
const directRead = (items: SpecialistsFieldRead['items']): SpecialistsFieldRead => ({
  projectId,
  fieldId,
  complete: true,
  observedAt,
  items,
});
const page = (
  items: SpecialistsFieldRead['items'],
  hasNextPage = false,
  endCursor: string | null = null,
): SpecialistsFieldPage => ({ projectId, fieldId, observedAt, items, hasNextPage, endCursor });

function input(
  associations = baseAssociations,
  options: { mapping?: typeof mapping; binding?: typeof binding } = {},
) {
  return {
    projectId,
    fieldId,
    binding: options.binding ?? binding,
    associations,
    mapping: options.mapping ?? mapping,
    maxReadAgeMs: 100,
    now: 1_050,
    floor,
  };
}

describe('specialist association preflight parity', () => {
  it('rejects invalid scope, identities, counts, and mappings before either reader runs', async () => {
    const invalidInputs = [
      input({
        ...baseAssociations,
        binding: { ...binding, headSha: 'fedcba9876543210fedcba9876543210fedcba98' },
      }),
      input(baseAssociations, { binding: { ...binding, repositoryId: '9007199254740992' } }),
      input({ ...baseAssociations, referencedIssueNumbers: [Number.MAX_SAFE_INTEGER + 1] }),
      input({
        ...baseAssociations,
        referencedIssueNumbers: Array.from({ length: 1001 }, (_, index) => index + 1),
        itemByIssue: new Map(
          Array.from({ length: 1001 }, (_, index) => [index + 1, `item-${index + 1}`]),
        ),
      }),
      input(baseAssociations, {
        mapping: [
          { specialistId: 'api-shield', optionId: 'api' },
          { specialistId: 'api-shield', optionId: 'other-api' },
        ],
      }),
    ];

    for (const invalid of invalidInputs) {
      let directCalls = 0;
      let pageCalls = 0;
      await expect(
        evaluateReferencedIssueSpecialists({
          ...invalid,
          reader: {
            readSpecialistsField: async () => {
              directCalls += 1;
              return directRead([]);
            },
          },
        }),
      ).rejects.toThrow();
      await expect(
        evaluateReferencedIssueSpecialistsPages({
          ...invalid,
          maxPages: 4,
          readPage: async () => {
            pageCalls += 1;
            return page([]);
          },
        }),
      ).rejects.toThrow();
      expect(directCalls).toBe(0);
      expect(pageCalls).toBe(0);
    }
  });

  it('keeps an owned routing floor while either reader is pending', async () => {
    const items = [
      { itemId: 'item-101', optionIds: [] },
      { itemId: 'item-202', optionIds: [] },
    ];
    let releaseDirect!: (read: SpecialistsFieldRead) => void;
    const directFloor = structuredClone(floor);
    const directPending = evaluateReferencedIssueSpecialists({
      ...input(),
      floor: directFloor,
      reader: {
        readSpecialistsField: () => new Promise((resolve) => (releaseDirect = resolve)),
      },
    });
    directFloor.policy.mandatoryAgents = ['mutated-floor'];
    releaseDirect(directRead(items));
    const directResult = await directPending;

    let releasePage!: (result: SpecialistsFieldPage) => void;
    const pageFloor = structuredClone(floor);
    const pagePending = evaluateReferencedIssueSpecialistsPages({
      ...input(),
      floor: pageFloor,
      maxPages: 4,
      readPage: () => new Promise((resolve) => (releasePage = resolve)),
    });
    pageFloor.policy.mandatoryAgents = ['mutated-floor'];
    releasePage(page(items));
    const pageResult = await pagePending;

    for (const result of [directResult, pageResult]) {
      expect(result.mandatoryAgents).toContain('house-style');
      expect(result.mandatoryAgents).not.toContain('mutated-floor');
    }
  });

  it('returns the same routing result for overlapping associations and for empty selections', async () => {
    const items = [
      { itemId: 'item-101', optionIds: ['api', 'docs'] },
      { itemId: 'item-202', optionIds: ['docs'] },
    ];
    const direct = await evaluateReferencedIssueSpecialists({
      ...input(),
      reader: { readSpecialistsField: async () => directRead(items) },
    });
    const paginated = await evaluateReferencedIssueSpecialistsPages({
      ...input(),
      maxPages: 4,
      readPage: async () => page(items),
    });
    expect(paginated).toEqual(direct);
    expect(paginated.mandatoryAgents).toContain('house-style');
    expect(paginated.mandatoryAgents.filter((agent) => agent === 'doc-smith')).toHaveLength(1);

    const emptyItems = items.map(({ itemId }) => ({ itemId, optionIds: [] }));
    const directEmpty = await evaluateReferencedIssueSpecialists({
      ...input(),
      reader: { readSpecialistsField: async () => directRead(emptyItems) },
    });
    const paginatedEmpty = await evaluateReferencedIssueSpecialistsPages({
      ...input(),
      maxPages: 4,
      readPage: async () => page(emptyItems),
    });
    expect(paginatedEmpty).toEqual(directEmpty);
    expect(paginatedEmpty.mandatoryAgents).toContain('house-style');
    expect(paginatedEmpty.mandatoryAgents).not.toContain('api-shield');
    expect(paginatedEmpty.mandatoryAgents).not.toContain('doc-smith');
  });
});
