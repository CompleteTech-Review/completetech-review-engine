import { describe, expect, it } from 'vitest';
import { classifyChangedAreas } from '@ctr/core';
import {
  evaluateReferencedIssueSpecialistsPages,
  type SpecialistsFieldPage,
  type SpecialistsFieldPageReader,
} from '../src/specialist-field-pages.js';
import type {
  IssueAssociations,
  SpecialistsFieldRead,
} from '../src/referenced-issue-specialists.js';

const binding = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: '0123456789abcdef0123456789abcdef01234567',
};
const projectId = 'PVT_project';
const fieldId = 'PVTSSF_specialists';
const observedAt = new Date(1_000).toISOString();
const page = (
  items: SpecialistsFieldRead['items'],
  hasNextPage: boolean,
  endCursor: string | null,
): SpecialistsFieldPage => ({ projectId, fieldId, observedAt, items, hasNextPage, endCursor });

const floor = {
  classification: classifyChangedAreas(['src/api.ts']),
  context: { labels: [], risk: 'low' as const },
  conditions: {},
  policy: { mandatoryAgents: ['house-style'] },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function requestInput(
  readPage: SpecialistsFieldPageReader,
  associations: IssueAssociations,
  mapping: Array<{ specialistId: string; optionId: string }>,
  mutableFloor: typeof floor,
  maxPages = 4,
) {
  return {
    projectId,
    fieldId,
    binding,
    associations,
    mapping,
    readPage,
    maxReadAgeMs: 100,
    maxPages,
    now: 1_050,
    floor: mutableFloor,
  };
}

describe('paginated Specialists request isolation', () => {
  it('keeps the original item set and routing inputs across deferred page reads', async () => {
    const referencedIssueNumbers = [101, 202];
    const itemByIssue = new Map([
      [101, 'item-101'],
      [202, 'item-202'],
    ]);
    const associations: IssueAssociations = {
      binding,
      referencedIssueNumbers,
      closingIssueNumbers: [],
      itemByIssue,
    };
    const mapping = [
      { specialistId: 'api-shield', optionId: 'opt_api' },
      { specialistId: 'doc-smith', optionId: 'opt_docs' },
    ];
    const mutableFloor = structuredClone(floor);
    const firstRead = deferred<SpecialistsFieldPage>();
    const requests: Array<{ itemIds: readonly string[]; cursor: string | null }> = [];
    const input = requestInput(
      async (request) => {
        requests.push({ itemIds: request.itemIds, cursor: request.cursor });
        if (request.cursor === null) {
          (request.itemIds as string[]).splice(0, request.itemIds.length, 'item-injected');
          return firstRead.promise;
        }
        return page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null);
      },
      associations,
      mapping,
      mutableFloor,
    );

    const resultPromise = evaluateReferencedIssueSpecialistsPages(input);
    await Promise.resolve();
    referencedIssueNumbers.splice(0, 2, 303);
    itemByIssue.set(101, 'item-mutated');
    itemByIssue.set(202, 'item-mutated-2');
    mapping.splice(0, mapping.length, { specialistId: 'injected', optionId: 'opt_api' });
    mutableFloor.policy.mandatoryAgents.splice(0, 1, 'changed-floor');
    firstRead.resolve(page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'next'));

    const result = await resultPromise;
    expect(requests).toEqual([
      { itemIds: ['item-injected'], cursor: null },
      { itemIds: ['item-101', 'item-202'], cursor: 'next' },
    ]);
    expect(result.mandatoryAgents).toEqual([
      'api-shield',
      'clean-code',
      'doc-smith',
      'house-style',
    ]);
  });

  it('enforces the original page cap even if the caller raises it while a read is pending', async () => {
    const associations: IssueAssociations = {
      binding,
      referencedIssueNumbers: [101],
      closingIssueNumbers: [],
      itemByIssue: new Map([[101, 'item-101']]),
    };
    const firstRead = deferred<SpecialistsFieldPage>();
    let calls = 0;
    const input = requestInput(
      async () => {
        calls += 1;
        return firstRead.promise;
      },
      associations,
      [{ specialistId: 'api-shield', optionId: 'opt_api' }],
      structuredClone(floor),
      1,
    );
    const resultPromise = evaluateReferencedIssueSpecialistsPages(input);
    await Promise.resolve();
    input.maxPages = 10;
    firstRead.resolve(page([{ itemId: 'item-101', optionIds: [] }], true, 'next'));

    await expect(resultPromise).rejects.toThrow(/page limit/);
    expect(calls).toBe(1);
  });

  it('rejects mismatched deferred pages without returning partial routing', async () => {
    const associations: IssueAssociations = {
      binding,
      referencedIssueNumbers: [101, 202],
      closingIssueNumbers: [],
      itemByIssue: new Map([
        [101, 'item-101'],
        [202, 'item-202'],
      ]),
    };
    const secondRead = deferred<SpecialistsFieldPage>();
    const input = requestInput(
      async (request) =>
        request.cursor === null
          ? page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'next')
          : secondRead.promise,
      associations,
      [{ specialistId: 'api-shield', optionId: 'opt_api' }],
      structuredClone(floor),
    );
    const resultPromise = evaluateReferencedIssueSpecialistsPages(input);
    await Promise.resolve();
    secondRead.resolve({
      ...page([{ itemId: 'item-202', optionIds: [] }], false, null),
      fieldId: 'wrong',
    });

    await expect(resultPromise).rejects.toThrow(/mismatched Specialists page identity/);
  });
});
