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
const mapping = [
  { specialistId: 'api-shield', optionId: 'opt_api' },
  { specialistId: 'doc-smith', optionId: 'opt_docs' },
];
const associations: IssueAssociations = {
  binding,
  referencedIssueNumbers: [101, 202],
  closingIssueNumbers: [202],
  itemByIssue: new Map([
    [101, 'item-101'],
    [202, 'item-202'],
  ]),
};
const floor = {
  classification: classifyChangedAreas(['src/api.ts']),
  context: { labels: [], risk: 'low' as const },
  conditions: {},
  policy: { mandatoryAgents: ['house-style'] },
};
const page = (
  items: SpecialistsFieldRead['items'],
  hasNextPage: boolean,
  endCursor: string | null,
  at = observedAt,
): SpecialistsFieldPage => ({ projectId, fieldId, observedAt: at, items, hasNextPage, endCursor });

function setup(
  readPage: SpecialistsFieldPageReader,
  extra: { maxPages?: number; signal?: AbortSignal } = {},
) {
  return {
    projectId,
    fieldId,
    binding,
    associations,
    mapping,
    readPage,
    maxReadAgeMs: 100,
    maxPages: extra.maxPages ?? 5,
    now: 1_050,
    floor,
    ...(extra.signal ? { signal: extra.signal } : {}),
  };
}

describe('paginated Specialists field adapter', () => {
  it('retains identities, deduplicates shared referenced and closing issues, and routes final-page specialists', async () => {
    const requests: Array<{ cursor: string | null; itemIds: readonly string[] }> = [];
    const result = await evaluateReferencedIssueSpecialistsPages(
      setup(async (request) => {
        requests.push({ cursor: request.cursor, itemIds: request.itemIds });
        return request.cursor === null
          ? page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'next')
          : page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null);
      }),
    );
    expect(requests).toEqual([
      { cursor: null, itemIds: ['item-101', 'item-202'] },
      { cursor: 'next', itemIds: ['item-101', 'item-202'] },
    ]);
    expect(result.mandatoryAgents).toEqual([
      'api-shield',
      'clean-code',
      'doc-smith',
      'house-style',
    ]);
  });

  it('rejects duplicate and unrelated item records without routing partial data', async () => {
    for (const items of [
      [
        { itemId: 'item-101', optionIds: [] },
        { itemId: 'item-101', optionIds: [] },
      ],
      [{ itemId: 'item-unrelated', optionIds: ['opt_api'] }],
    ]) {
      await expect(
        evaluateReferencedIssueSpecialistsPages(setup(async () => page(items, false, null))),
      ).rejects.toThrow();
    }
  });

  it('rejects a cursor loop', async () => {
    await expect(
      evaluateReferencedIssueSpecialistsPages(
        setup(async (request) =>
          page([{ itemId: request.cursor ? 'item-202' : 'item-101', optionIds: [] }], true, 'loop'),
        ),
      ),
    ).rejects.toThrow(/cursor/);
  });

  it('rejects stale and cross-page observation identity', async () => {
    await expect(
      evaluateReferencedIssueSpecialistsPages(
        setup(async () =>
          page(
            [
              { itemId: 'item-101', optionIds: [] },
              { itemId: 'item-202', optionIds: [] },
            ],
            false,
            null,
            new Date(900).toISOString(),
          ),
        ),
      ),
    ).rejects.toThrow(/stale/);
    await expect(
      evaluateReferencedIssueSpecialistsPages(
        setup(async (request) =>
          request.cursor === null
            ? page([{ itemId: 'item-101', optionIds: [] }], true, 'next')
            : page(
                [{ itemId: 'item-202', optionIds: [] }],
                false,
                null,
                new Date(900).toISOString(),
              ),
        ),
      ),
    ).rejects.toThrow(/observation|stale/i);
  });

  it('passes cancellation to the reader and returns no partial routing result', async () => {
    const controller = new AbortController();
    const readPage: SpecialistsFieldPageReader = async (request) => {
      if (request.cursor === null)
        return page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'next');
      controller.abort();
      return page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null);
    };
    await expect(
      evaluateReferencedIssueSpecialistsPages(setup(readPage, { signal: controller.signal })),
    ).rejects.toThrow(/cancel/i);
  });

  it('fails a page read without exposing a partial routing result', async () => {
    let calls = 0;
    await expect(
      evaluateReferencedIssueSpecialistsPages(
        setup(async (request) => {
          calls += 1;
          if (request.cursor === null)
            return page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'next');
          throw new Error('reader failed');
        }),
      ),
    ).rejects.toThrow('reader failed');
    expect(calls).toBe(2);
  });
});
