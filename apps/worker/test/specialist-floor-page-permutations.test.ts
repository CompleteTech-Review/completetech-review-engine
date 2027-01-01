import { describe, expect, it } from 'vitest';
import { classifyChangedAreas, evaluateRoutingFloor } from '@ctr/core';
import { evaluateReferencedIssueSpecialists } from '../src/referenced-issue-specialists.js';
import {
  evaluateReferencedIssueSpecialistsPages,
  type SpecialistsFieldPage,
  type SpecialistsFieldPageReader,
} from '../src/specialist-field-pages.js';
import type {
  IssueAssociations,
  SpecialistsFieldRead,
  TrustedSpecialistOption,
} from '../src/referenced-issue-specialists.js';

const binding = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: '0123456789abcdef0123456789abcdef01234567',
};
const projectId = 'PVT_project';
const fieldId = 'PVTSSF_specialists';
const observedAt = new Date(1_000).toISOString();
const now = 1_050;
const maxReadAgeMs = 100;

/** Small trusted option catalog including one specialist already in the mandatory floor. */
const catalog: readonly TrustedSpecialistOption[] = [
  { specialistId: 'house-style', optionId: 'opt_house' },
  { specialistId: 'doc-smith', optionId: 'opt_docs' },
  { specialistId: 'test-pilot', optionId: 'opt_tests' },
];
const specialistByOption = new Map(catalog.map((entry) => [entry.optionId, entry.specialistId]));

const floor = {
  classification: classifyChangedAreas(['src/api.ts']),
  context: { labels: [], risk: 'low' as const },
  conditions: {},
  policy: { mandatoryAgents: ['house-style'] },
};

const baseline = evaluateRoutingFloor(floor);

const itemByIssue = new Map<number, string>([
  [101, 'item-101'],
  [202, 'item-202'],
  [303, 'item-303'],
]);

const associationShapes: ReadonlyArray<{
  name: string;
  referencedIssueNumbers: readonly number[];
  closingIssueNumbers: readonly number[];
}> = [
  { name: 'distinct-order', referencedIssueNumbers: [101, 202], closingIssueNumbers: [303] },
  {
    name: 'reversed-shared',
    referencedIssueNumbers: [303, 101],
    closingIssueNumbers: [202, 101],
  },
  {
    name: 'all-shared-reversed',
    referencedIssueNumbers: [202, 303, 101],
    closingIssueNumbers: [101, 202, 303],
  },
];

const pageBreaks: ReadonlyArray<readonly number[]> = [[3], [1, 2], [2, 1], [1, 1, 1]];

function makeSubsets(options: readonly TrustedSpecialistOption[]): string[][] {
  const subsets: string[][] = [];
  const total = 1 << options.length;
  for (let mask = 0; mask < total; mask += 1) {
    const subset: string[] = [];
    for (let index = 0; index < options.length; index += 1) {
      if ((mask & (1 << index)) !== 0) subset.push(options[index]!.optionId);
    }
    subsets.push(subset);
  }
  return subsets;
}

const catalogSubsets = makeSubsets(catalog);

function makeAssociations(shape: (typeof associationShapes)[number]): IssueAssociations {
  return {
    binding,
    referencedIssueNumbers: shape.referencedIssueNumbers,
    closingIssueNumbers: shape.closingIssueNumbers,
    itemByIssue,
  };
}

function expectedItemIds(associations: IssueAssociations): string[] {
  const issues = new Set([
    ...associations.referencedIssueNumbers,
    ...associations.closingIssueNumbers,
  ]);
  return [...issues].map((issueNumber) => associations.itemByIssue.get(issueNumber)!);
}

function expectedMandatoryAgents(selectedOptionIds: readonly string[]): string[] {
  const selectedSpecialists = selectedOptionIds.map((optionId) => {
    const specialistId = specialistByOption.get(optionId);
    if (!specialistId) throw new Error(`missing mapping for ${optionId}`);
    return specialistId;
  });
  return [...new Set([...baseline.mandatoryAgents, ...selectedSpecialists])].sort();
}

function chunkBySizes<T>(items: readonly T[], sizes: readonly number[]): T[][] {
  const pages: T[][] = [];
  let offset = 0;
  for (const size of sizes) {
    pages.push(items.slice(offset, offset + size));
    offset += size;
  }
  if (offset !== items.length) throw new Error('page break sizes do not cover all items');
  return pages;
}

function makePageReader(
  pages: ReadonlyArray<SpecialistsFieldRead['items']>,
  overrides?: {
    observedAtForPage?: (pageIndex: number) => string;
    projectIdForPage?: (pageIndex: number) => string;
    fieldIdForPage?: (pageIndex: number) => string;
    endCursorForPage?: (pageIndex: number, hasNextPage: boolean) => string | null;
  },
): {
  readPage: SpecialistsFieldPageReader;
  requests: Array<{ cursor: string | null; itemIds: readonly string[] }>;
} {
  const requests: Array<{ cursor: string | null; itemIds: readonly string[] }> = [];
  const cursorToIndex = new Map<string, number>();
  pages.forEach((_, index) => {
    if (index > 0) cursorToIndex.set(`cursor-${index}`, index);
  });

  const readPage: SpecialistsFieldPageReader = async (request) => {
    requests.push({ cursor: request.cursor, itemIds: request.itemIds });
    const pageIndex = request.cursor === null ? 0 : cursorToIndex.get(request.cursor);
    if (pageIndex === undefined) throw new Error(`unexpected cursor: ${String(request.cursor)}`);
    const hasNextPage = pageIndex < pages.length - 1;
    const endCursor = overrides?.endCursorForPage
      ? overrides.endCursorForPage(pageIndex, hasNextPage)
      : hasNextPage
        ? `cursor-${pageIndex + 1}`
        : null;
    const page: SpecialistsFieldPage = {
      projectId: overrides?.projectIdForPage?.(pageIndex) ?? projectId,
      fieldId: overrides?.fieldIdForPage?.(pageIndex) ?? fieldId,
      observedAt: overrides?.observedAtForPage?.(pageIndex) ?? observedAt,
      items: pages[pageIndex]!,
      hasNextPage,
      endCursor,
    };
    return page;
  };

  return { readPage, requests };
}

function runSingleRead(associations: IssueAssociations, items: SpecialistsFieldRead['items']) {
  return evaluateReferencedIssueSpecialists({
    projectId,
    fieldId,
    binding,
    associations,
    mapping: catalog,
    reader: {
      readSpecialistsField: async () => ({
        projectId,
        fieldId,
        complete: true,
        observedAt,
        items,
      }),
    },
    maxReadAgeMs,
    now,
    floor,
  });
}

function runPagedRead(
  associations: IssueAssociations,
  readPage: SpecialistsFieldPageReader,
  maxPages = 5,
) {
  return evaluateReferencedIssueSpecialistsPages({
    projectId,
    fieldId,
    binding,
    associations,
    mapping: catalog,
    readPage,
    maxReadAgeMs,
    maxPages,
    now,
    floor,
  });
}

function countOccurrences(values: readonly string[], target: string): number {
  return values.filter((value) => value === target).length;
}

describe('additive routing invariant across linked-issue page permutations', () => {
  it('includes a baseline floor agent in the trusted option catalog', () => {
    expect(baseline.mandatoryAgents).toEqual(['clean-code', 'house-style']);
    expect(catalog.some((entry) => baseline.mandatoryAgents.includes(entry.specialistId))).toBe(
      true,
    );
  });

  it('matches baseline union and single-read helper across all catalog subsets, issue orders, shared links, and page breaks', async () => {
    let combinations = 0;

    for (const subset of catalogSubsets) {
      const expected = expectedMandatoryAgents(subset);
      for (const shape of associationShapes) {
        const associations = makeAssociations(shape);
        const scopedItemIds = expectedItemIds(associations);

        const distributedItems: SpecialistsFieldRead['items'] = scopedItemIds.map((itemId) => ({
          itemId,
          optionIds: [],
        }));
        subset.forEach((optionId, index) => {
          const target = distributedItems[index % distributedItems.length]!;
          (target.optionIds as string[]).push(optionId);
        });

        const singleResult = await runSingleRead(associations, distributedItems);
        expect(singleResult.mandatoryAgents).toEqual(expected);
        expect(singleResult.mandatoryAgents).toHaveLength(expected.length);

        for (const sizes of pageBreaks) {
          const pagedItems = chunkBySizes(distributedItems, sizes);
          const { readPage, requests } = makePageReader(pagedItems);
          const pagedResult = await runPagedRead(associations, readPage);

          expect(pagedResult.tableVersion).toBe(baseline.tableVersion);
          expect(pagedResult.tableVersion).toBe(singleResult.tableVersion);
          expect(pagedResult.mandatoryAgents).toEqual(singleResult.mandatoryAgents);
          expect(pagedResult.mandatoryAgents).toEqual(expected);
          expect(pagedResult.mandatoryAgents).toHaveLength(expected.length);

          for (const floorAgent of baseline.mandatoryAgents) {
            expect(countOccurrences(pagedResult.mandatoryAgents, floorAgent)).toBe(1);
          }

          expect(requests).toHaveLength(sizes.length);
          for (const request of requests) {
            expect(request.itemIds).toEqual(scopedItemIds);
            expect(new Set(request.itemIds).size).toBe(scopedItemIds.length);
          }

          combinations += 1;
        }
      }
    }

    expect(combinations).toBe(catalogSubsets.length * associationShapes.length * pageBreaks.length);
  });

  it('deduplicates repeated specialist selections across distinct items and page breaks', async () => {
    const associations = makeAssociations(associationShapes[1]!);
    const scopedItemIds = expectedItemIds(associations);

    for (const subset of catalogSubsets.filter((entry) => entry.length > 0)) {
      const expected = expectedMandatoryAgents(subset);
      const duplicateItems: SpecialistsFieldRead['items'] = [
        { itemId: scopedItemIds[0]!, optionIds: [...subset] },
        { itemId: scopedItemIds[1]!, optionIds: [] },
        { itemId: scopedItemIds[2]!, optionIds: [...subset] },
      ];
      const singleResult = await runSingleRead(associations, duplicateItems);

      for (const sizes of pageBreaks) {
        const { readPage } = makePageReader(chunkBySizes(duplicateItems, sizes));
        const pagedResult = await runPagedRead(associations, readPage);

        expect(pagedResult.mandatoryAgents).toEqual(singleResult.mandatoryAgents);
        expect(pagedResult.mandatoryAgents).toEqual(expected);
        expect(pagedResult.mandatoryAgents).toHaveLength(expected.length);

        for (const agent of expected) {
          expect(countOccurrences(pagedResult.mandatoryAgents, agent)).toBe(1);
        }
      }
    }
  });

  it('preserves the floor when removing selections step by step, including a floor member', async () => {
    const associations = makeAssociations(associationShapes[0]!);
    const scopedItemIds = expectedItemIds(associations);
    const removalStages: string[][] = [
      ['opt_house', 'opt_docs', 'opt_tests'],
      ['opt_docs', 'opt_tests'],
      ['opt_docs'],
      [],
    ];

    let previousCount = Number.POSITIVE_INFINITY;
    for (const stage of removalStages) {
      const items: SpecialistsFieldRead['items'] = [
        { itemId: scopedItemIds[0]!, optionIds: stage },
        { itemId: scopedItemIds[1]!, optionIds: [] },
        { itemId: scopedItemIds[2]!, optionIds: [] },
      ];
      const singleResult = await runSingleRead(associations, items);
      const { readPage } = makePageReader(chunkBySizes(items, [1, 1, 1]));
      const pagedResult = await runPagedRead(associations, readPage);
      const expected = expectedMandatoryAgents(stage);

      expect(pagedResult.mandatoryAgents).toEqual(singleResult.mandatoryAgents);
      expect(pagedResult.mandatoryAgents).toEqual(expected);
      expect(pagedResult.mandatoryAgents).toHaveLength(expected.length);
      expect(pagedResult.mandatoryAgents.length).toBeLessThanOrEqual(previousCount);
      previousCount = pagedResult.mandatoryAgents.length;

      for (const floorAgent of baseline.mandatoryAgents) {
        expect(pagedResult.mandatoryAgents).toContain(floorAgent);
        expect(countOccurrences(pagedResult.mandatoryAgents, floorAgent)).toBe(1);
      }
    }

    // Removing the floor member option must leave 'house-style' in the mandatory floor.
    expect(baseline.mandatoryAgents).toContain('house-style');
    const emptyItems: SpecialistsFieldRead['items'] = scopedItemIds.map((itemId) => ({
      itemId,
      optionIds: [],
    }));
    const { readPage } = makePageReader(chunkBySizes(emptyItems, [1, 1, 1]));
    const emptyResult = await runPagedRead(associations, readPage);
    expect(emptyResult.mandatoryAgents).toEqual(baseline.mandatoryAgents);
    expect(emptyResult.mandatoryAgents).toHaveLength(baseline.mandatoryAgents.length);
  });

  it('yields identical identities and counts when moving the only selected item to the last page', async () => {
    const associations = makeAssociations(associationShapes[2]!);
    const scopedItemIds = expectedItemIds(associations);

    for (const subset of catalogSubsets.filter((entry) => entry.length > 0)) {
      const expected = expectedMandatoryAgents(subset);
      const selectedFirst: SpecialistsFieldRead['items'] = [
        { itemId: scopedItemIds[0]!, optionIds: [...subset] },
        { itemId: scopedItemIds[1]!, optionIds: [] },
        { itemId: scopedItemIds[2]!, optionIds: [] },
      ];
      const selectedLast: SpecialistsFieldRead['items'] = [
        { itemId: scopedItemIds[1]!, optionIds: [] },
        { itemId: scopedItemIds[2]!, optionIds: [] },
        { itemId: scopedItemIds[0]!, optionIds: [...subset] },
      ];

      const singleFirst = await runSingleRead(associations, selectedFirst);
      const singleLast = await runSingleRead(associations, selectedLast);

      for (const sizes of [
        [2, 1],
        [1, 1, 1],
      ] as const) {
        const firstReader = makePageReader(chunkBySizes(selectedFirst, sizes));
        const lastReader = makePageReader(chunkBySizes(selectedLast, sizes));
        const firstPaged = await runPagedRead(associations, firstReader.readPage);
        const lastPaged = await runPagedRead(associations, lastReader.readPage);

        expect(firstPaged.mandatoryAgents).toEqual(singleFirst.mandatoryAgents);
        expect(lastPaged.mandatoryAgents).toEqual(singleLast.mandatoryAgents);
        expect(lastPaged.mandatoryAgents).toEqual(firstPaged.mandatoryAgents);
        expect(lastPaged.mandatoryAgents).toEqual(expected);
        expect(lastPaged.mandatoryAgents).toHaveLength(expected.length);
      }
    }
  });

  it('rejects missing or inconsistent pages without returning a partial route', async () => {
    const associations = makeAssociations(associationShapes[0]!);
    const scopedItemIds = expectedItemIds(associations);
    const firstPageItem = { itemId: scopedItemIds[0]!, optionIds: ['opt_docs'] };
    const secondPageItem = { itemId: scopedItemIds[1]!, optionIds: ['opt_tests'] };
    const thirdPageItem = { itemId: scopedItemIds[2]!, optionIds: [] };

    // Missing final page item.
    const missingReader = makePageReader([[firstPageItem], [secondPageItem]]);
    await expect(runPagedRead(associations, missingReader.readPage)).rejects.toThrow(
      /incomplete Specialists item inventory/,
    );
    expect(missingReader.requests).toHaveLength(2);

    // Duplicate item across pages.
    const duplicateReader = makePageReader([[firstPageItem], [firstPageItem, thirdPageItem]]);
    await expect(runPagedRead(associations, duplicateReader.readPage)).rejects.toThrow(
      /unexpected or duplicate Specialists item across pages/,
    );

    // Unrelated item on a later page.
    const unrelatedReader = makePageReader([
      [firstPageItem],
      [{ itemId: 'item-unrelated', optionIds: ['opt_docs'] }, thirdPageItem],
    ]);
    await expect(runPagedRead(associations, unrelatedReader.readPage)).rejects.toThrow(
      /unexpected or duplicate Specialists item across pages/,
    );

    // Incoherent observation timestamp across pages.
    const timestampReader = makePageReader([[firstPageItem], [secondPageItem], [thirdPageItem]], {
      observedAtForPage: (index) => (index === 2 ? new Date(1_010).toISOString() : observedAt),
    });
    await expect(runPagedRead(associations, timestampReader.readPage)).rejects.toThrow(
      /incoherent Specialists observation identity across pages/,
    );

    // Mismatched projectId on a later page.
    const projectReader = makePageReader([[firstPageItem], [secondPageItem], [thirdPageItem]], {
      projectIdForPage: (index) => (index === 1 ? 'PVT_other' : projectId),
    });
    await expect(runPagedRead(associations, projectReader.readPage)).rejects.toThrow(
      /mismatched Specialists page identity/,
    );

    // Mismatched fieldId on a later page.
    const fieldReader = makePageReader([[firstPageItem], [secondPageItem], [thirdPageItem]], {
      fieldIdForPage: (index) => (index === 2 ? 'PVTSSF_other' : fieldId),
    });
    await expect(runPagedRead(associations, fieldReader.readPage)).rejects.toThrow(
      /mismatched Specialists page identity/,
    );

    // Final page with a non-null cursor.
    const trailingCursorReader = makePageReader(
      [[firstPageItem], [secondPageItem], [thirdPageItem]],
      {
        endCursorForPage: (index, hasNextPage) => (hasNextPage ? `cursor-${index + 1}` : 'extra'),
      },
    );
    await expect(runPagedRead(associations, trailingCursorReader.readPage)).rejects.toThrow(
      /final Specialists page has a cursor/,
    );

    // Repeated cursor across pages.
    const repeatedCursorReader = makePageReader(
      [[firstPageItem], [secondPageItem], [thirdPageItem]],
      {
        endCursorForPage: (_, hasNextPage) => (hasNextPage ? 'cursor-1' : null),
      },
    );
    await expect(runPagedRead(associations, repeatedCursorReader.readPage)).rejects.toThrow(
      /invalid or repeated Specialists page cursor/,
    );

    // Unknown option ID on the last page fails the whole evaluation.
    const unknownOptionReader = makePageReader([
      [firstPageItem],
      [secondPageItem],
      [{ itemId: scopedItemIds[2]!, optionIds: ['opt_unknown'] }],
    ]);
    await expect(runPagedRead(associations, unknownOptionReader.readPage)).rejects.toThrow(
      /unknown Specialists option ID/,
    );
  });
});
