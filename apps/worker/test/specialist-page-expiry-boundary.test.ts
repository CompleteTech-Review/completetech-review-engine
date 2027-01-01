import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyChangedAreas } from '@ctr/core';
import {
  evaluateReferencedIssueSpecialistsPages,
  type SpecialistsFieldPage,
  type SpecialistsFieldPageReader,
} from '../src/specialist-field-pages.js';
import type {
  IssueAssociations,
  ReviewBinding,
  SpecialistsFieldRead,
} from '../src/referenced-issue-specialists.js';

const projectId = 'PVT_project';
const fieldId = 'PVTSSF_specialists';
const observedAtMs = 1_000;
const observedAt = new Date(observedAtMs).toISOString();
const maxReadAgeMs = 100;

const binding: ReviewBinding = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: '0123456789abcdef0123456789abcdef01234567',
};

const otherBinding: ReviewBinding = {
  repositoryId: '42',
  pullNumber: 8,
  headSha: 'fedcba9876543210fedcba9876543210fedcba98',
};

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

const otherAssociations: IssueAssociations = {
  binding: otherBinding,
  referencedIssueNumbers: [303],
  closingIssueNumbers: [],
  itemByIssue: new Map([[303, 'item-303']]),
};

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

function page(
  items: SpecialistsFieldRead['items'],
  hasNextPage: boolean,
  endCursor: string | null,
  at = observedAt,
): SpecialistsFieldPage {
  return { projectId, fieldId, observedAt: at, items, hasNextPage, endCursor };
}

function makeInput(
  readPage: SpecialistsFieldPageReader,
  options: {
    binding?: ReviewBinding;
    associations?: IssueAssociations;
    now?: number;
  } = {},
) {
  return {
    projectId,
    fieldId,
    binding: options.binding ?? binding,
    associations: options.associations ?? associations,
    mapping,
    readPage,
    maxReadAgeMs,
    maxPages: 5,
    floor: structuredClone(floor),
    ...(options.now === undefined ? {} : { now: options.now }),
  };
}

describe('paginated Specialists expiry boundary', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_050);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('routes all mapped specialists when a delayed final page finishes exactly on the age limit', async () => {
    const finalPage = deferred<SpecialistsFieldPage>();
    const requests: Array<{ cursor: string | null; itemIds: readonly string[] }> = [];

    const resultPromise = evaluateReferencedIssueSpecialistsPages(
      makeInput(async (request) => {
        requests.push({ cursor: request.cursor, itemIds: request.itemIds });
        if (request.cursor === null) {
          return page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'page-2');
        }
        return finalPage.promise;
      }),
    );

    await Promise.resolve();
    vi.setSystemTime(observedAtMs + maxReadAgeMs);
    finalPage.resolve(page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null));

    const result = await resultPromise;
    expect(requests).toEqual([
      { cursor: null, itemIds: ['item-101', 'item-202'] },
      { cursor: 'page-2', itemIds: ['item-101', 'item-202'] },
    ]);
    expect(result.mandatoryAgents).toEqual([
      'api-shield',
      'clean-code',
      'doc-smith',
      'house-style',
    ]);
  });

  it('rejects without partial routing when a delayed final page finishes 1ms beyond the limit, then accepts a fresh retry', async () => {
    const finalPage = deferred<SpecialistsFieldPage>();
    const expiredPromise = evaluateReferencedIssueSpecialistsPages(
      makeInput(async (request) =>
        request.cursor === null
          ? page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'page-2')
          : finalPage.promise,
      ),
    );

    await Promise.resolve();
    vi.setSystemTime(observedAtMs + maxReadAgeMs + 1);
    finalPage.resolve(page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null));

    await expect(expiredPromise).rejects.toThrow(/stale Specialists field observation/);

    const freshAt = new Date(Date.now()).toISOString();
    const retryResult = await evaluateReferencedIssueSpecialistsPages(
      makeInput(async (request) =>
        request.cursor === null
          ? page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'page-2', freshAt)
          : page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null, freshAt),
      ),
    );
    expect(retryResult.mandatoryAgents).toEqual([
      'api-shield',
      'clean-code',
      'doc-smith',
      'house-style',
    ]);
  });

  it('preserves mandatory routing when every item on a fresh paginated read has empty selections', async () => {
    const result = await evaluateReferencedIssueSpecialistsPages(
      makeInput(async (request) =>
        request.cursor === null
          ? page([{ itemId: 'item-101', optionIds: [] }], true, 'page-2')
          : page([{ itemId: 'item-202', optionIds: [] }], false, null),
      ),
    );
    expect(result.mandatoryAgents).toEqual(['clean-code', 'house-style']);
  });

  it('isolates an independent concurrent PR finishing earlier from an expired PR read', async () => {
    const slowFinalPage = deferred<SpecialistsFieldPage>();
    const fastFinalPage = deferred<SpecialistsFieldPage>();

    const slowPromise = evaluateReferencedIssueSpecialistsPages(
      makeInput(async (request) =>
        request.cursor === null
          ? page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'page-2')
          : slowFinalPage.promise,
      ),
    );
    const fastPromise = evaluateReferencedIssueSpecialistsPages(
      makeInput(
        async (request) =>
          request.cursor === null
            ? page([{ itemId: 'item-303', optionIds: ['opt_docs'] }], true, 'page-2')
            : fastFinalPage.promise,
        { binding: otherBinding, associations: otherAssociations },
      ),
    );

    await Promise.resolve();
    vi.setSystemTime(observedAtMs + maxReadAgeMs - 10);
    fastFinalPage.resolve(page([], false, null));
    const fastResult = await fastPromise;
    expect(fastResult.mandatoryAgents).toEqual(['clean-code', 'doc-smith', 'house-style']);

    vi.setSystemTime(observedAtMs + maxReadAgeMs + 1);
    slowFinalPage.resolve(page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null));
    await expect(slowPromise).rejects.toThrow(/stale Specialists field observation/);
  });

  it('rejects a future observedAt timestamp on both default clock and explicit now fixtures', async () => {
    const futureAt = new Date(1_051).toISOString();
    const reader: SpecialistsFieldPageReader = async (request) =>
      request.cursor === null
        ? page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'page-2', futureAt)
        : page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null, futureAt);

    await expect(evaluateReferencedIssueSpecialistsPages(makeInput(reader))).rejects.toThrow(
      /stale Specialists field observation/,
    );
    await expect(
      evaluateReferencedIssueSpecialistsPages(makeInput(reader, { now: 1_050 })),
    ).rejects.toThrow(/stale Specialists field observation/);
  });

  it('matches the default clock path against explicit now fixtures at exact limit and limit + 1ms', async () => {
    const reader: SpecialistsFieldPageReader = async (request) =>
      request.cursor === null
        ? page([{ itemId: 'item-101', optionIds: ['opt_api'] }], true, 'page-2')
        : page([{ itemId: 'item-202', optionIds: ['opt_docs'] }], false, null);

    vi.setSystemTime(observedAtMs + maxReadAgeMs);
    const defaultAtLimit = await evaluateReferencedIssueSpecialistsPages(makeInput(reader));
    const explicitAtLimit = await evaluateReferencedIssueSpecialistsPages(
      makeInput(reader, { now: observedAtMs + maxReadAgeMs }),
    );
    expect(defaultAtLimit.mandatoryAgents).toEqual(explicitAtLimit.mandatoryAgents);
    expect(defaultAtLimit.mandatoryAgents).toEqual([
      'api-shield',
      'clean-code',
      'doc-smith',
      'house-style',
    ]);

    vi.setSystemTime(observedAtMs + maxReadAgeMs + 1);
    await expect(evaluateReferencedIssueSpecialistsPages(makeInput(reader))).rejects.toThrow(
      /stale Specialists field observation/,
    );
    await expect(
      evaluateReferencedIssueSpecialistsPages(
        makeInput(reader, { now: observedAtMs + maxReadAgeMs + 1 }),
      ),
    ).rejects.toThrow(/stale Specialists field observation/);
  });
});
