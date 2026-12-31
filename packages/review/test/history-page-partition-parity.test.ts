import { describe, expect, it, vi } from 'vitest';
import {
  projectResultHistory,
  type HistoricalResult,
  type ResultOutcome,
} from '../src/result-history.js';
import { readBoundResultHistory, type ResultHistoryBinding } from '../src/result-history-reader.js';
import {
  createPaginatedHistoryReader,
  readPaginatedResultHistory,
  type ResultHistoryPage,
  type ResultHistoryPageReader,
  type ResultHistoryPageRequest,
} from '../src/history-page-consistency.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const HEAD_C = 'c'.repeat(40);
const HEAD_NEXT = 'd'.repeat(40);
const REVISION = 'inv-rev-1';
const CHANGED_REVISION = 'inv-rev-2';
const REQUIRED_AGENTS = ['security', 'quality', 'perf'] as const;

const BINDING: ResultHistoryBinding = {
  tenantId: 'tenant-1',
  repositoryId: 42,
  pullRequestNumber: 7,
};

/**
 * Enumerate every contiguous non-empty page split of an ordered array.
 * For length n >= 1 there are 2^(n - 1) splits, corresponding to every subset
 * of the n - 1 internal boundaries.
 */
function contiguousPartitions<T>(items: readonly T[]): T[][][] {
  if (items.length === 0) return [[[]]];
  const splits: T[][][] = [];
  const boundaryCount = items.length - 1;
  const totalMasks = 1 << boundaryCount;
  for (let mask = 0; mask < totalMasks; mask += 1) {
    const pages: T[][] = [];
    let start = 0;
    for (let boundary = 0; boundary < boundaryCount; boundary += 1) {
      if ((mask & (1 << boundary)) !== 0) {
        pages.push(items.slice(start, boundary + 1));
        start = boundary + 1;
      }
    }
    pages.push(items.slice(start));
    splits.push(pages);
  }
  return splits;
}

function buildPages(
  chunks: readonly (readonly HistoricalResult[])[],
  revisionForPage: (pageIndex: number) => string = () => REVISION,
): ResultHistoryPage[] {
  return chunks.map((results, index) => {
    const isLast = index === chunks.length - 1;
    return {
      binding: { ...BINDING },
      revision: revisionForPage(index),
      complete: isLast,
      nextCursor: isLast ? null : `cursor-${index + 2}`,
      results,
    };
  });
}

function makePageReader(
  pages: readonly ResultHistoryPage[],
  requests: ResultHistoryPageRequest[],
): ResultHistoryPageReader {
  let index = 0;
  return async (request) => {
    requests.push(request);
    const next = pages[index];
    index += 1;
    if (!next) {
      throw new Error(`Unexpected extra page read at index ${index - 1}`);
    }
    return next;
  };
}

interface ParityScenario {
  readonly name: string;
  readonly headSha: string;
  readonly requiredAgents: readonly string[];
  readonly results: readonly HistoricalResult[];
  readonly expectedStaleFlags: readonly boolean[];
  readonly expectedConclusion: ResultOutcome;
}

const BASE_HISTORY: readonly HistoricalResult[] = [
  { id: 'res-1', agentId: 'security', headSha: HEAD_C, outcome: 'blocking' },
  { id: 'res-2', agentId: 'quality', headSha: HEAD_B, outcome: 'blocking' },
  { id: 'res-3', agentId: 'security', headSha: HEAD_A, outcome: 'non_blocking' },
  { id: 'res-4', agentId: 'quality', headSha: HEAD_A, outcome: 'non_blocking' },
  { id: 'res-5', agentId: 'perf', headSha: HEAD_A, outcome: 'incomplete' },
];

const CURRENT_BLOCKER_HISTORY: readonly HistoricalResult[] = [
  { id: 'blk-1', agentId: 'security', headSha: HEAD_C, outcome: 'blocking' },
  { id: 'blk-2', agentId: 'quality', headSha: HEAD_B, outcome: 'non_blocking' },
  { id: 'blk-3', agentId: 'security', headSha: HEAD_A, outcome: 'non_blocking' },
  { id: 'blk-4', agentId: 'quality', headSha: HEAD_A, outcome: 'blocking' },
  { id: 'blk-5', agentId: 'perf', headSha: HEAD_A, outcome: 'non_blocking' },
];

const MISSING_REQUIRED_HISTORY: readonly HistoricalResult[] = [
  { id: 'mis-1', agentId: 'security', headSha: HEAD_C, outcome: 'blocking' },
  { id: 'mis-2', agentId: 'perf', headSha: HEAD_B, outcome: 'non_blocking' },
  { id: 'mis-3', agentId: 'security', headSha: HEAD_A, outcome: 'non_blocking' },
  { id: 'mis-4', agentId: 'quality', headSha: HEAD_A, outcome: 'non_blocking' },
];

const EARLIER_PASSING_HISTORY: readonly HistoricalResult[] = [
  { id: 'adv-1', agentId: 'security', headSha: HEAD_C, outcome: 'blocking' },
  { id: 'adv-2', agentId: 'security', headSha: HEAD_A, outcome: 'non_blocking' },
  { id: 'adv-3', agentId: 'quality', headSha: HEAD_A, outcome: 'non_blocking' },
  { id: 'adv-4', agentId: 'perf', headSha: HEAD_A, outcome: 'non_blocking' },
];

const ADVANCED_HEAD_HISTORY: readonly HistoricalResult[] = [
  ...EARLIER_PASSING_HISTORY,
  { id: 'adv-5', agentId: 'security', headSha: HEAD_NEXT, outcome: 'non_blocking' },
];

const PARITY_SCENARIOS: readonly ParityScenario[] = [
  {
    name: 'stale blockers, current nonblocking evidence and an incomplete required specialist',
    headSha: HEAD_A,
    requiredAgents: REQUIRED_AGENTS,
    results: BASE_HISTORY,
    expectedStaleFlags: [true, true, false, false, false],
    expectedConclusion: 'incomplete',
  },
  {
    name: 'current blocker overrides current nonblocking evidence and stale rows',
    headSha: HEAD_A,
    requiredAgents: REQUIRED_AGENTS,
    results: CURRENT_BLOCKER_HISTORY,
    expectedStaleFlags: [true, true, false, false, false],
    expectedConclusion: 'blocking',
  },
  {
    name: 'missing required agent stays incomplete despite a stale success for that agent',
    headSha: HEAD_A,
    requiredAgents: REQUIRED_AGENTS,
    results: MISSING_REQUIRED_HISTORY,
    expectedStaleFlags: [true, true, false, false],
    expectedConclusion: 'incomplete',
  },
  {
    name: 'new head turns earlier passing successes stale and makes the conclusion incomplete',
    headSha: HEAD_NEXT,
    requiredAgents: REQUIRED_AGENTS,
    results: ADVANCED_HEAD_HISTORY,
    expectedStaleFlags: [true, true, true, true, false],
    expectedConclusion: 'incomplete',
  },
];

describe('history page partition parity', () => {
  it('establishes that the earlier head history was non_blocking before HEAD_NEXT arrived', () => {
    const projected = projectResultHistory({
      headSha: HEAD_A,
      requiredAgents: REQUIRED_AGENTS,
      results: EARLIER_PASSING_HISTORY,
    });

    expect(projected.history.map((row) => row.stale)).toEqual([true, false, false, false]);
    expect(projected.conclusion).toBe('non_blocking');
  });

  for (const scenario of PARITY_SCENARIOS) {
    it(`preserves parity across every contiguous page split for: ${scenario.name}`, async () => {
      const expectedHistory = scenario.results.map((row, index) => ({
        id: row.id,
        agentId: row.agentId,
        headSha: row.headSha,
        outcome: row.outcome,
        stale: scenario.expectedStaleFlags[index]!,
      }));

      const direct = projectResultHistory({
        headSha: scenario.headSha,
        requiredAgents: scenario.requiredAgents,
        results: scenario.results,
      });

      expect(direct).toEqual({
        history: expectedHistory,
        conclusion: scenario.expectedConclusion,
      });

      const splits = contiguousPartitions(scenario.results);
      expect(splits).toHaveLength(1 << (scenario.results.length - 1));

      for (const split of splits) {
        const requests: ResultHistoryPageRequest[] = [];
        const pages = buildPages(split);
        const result = await readPaginatedResultHistory({
          binding: BINDING,
          expectedHeadSha: scenario.headSha,
          requiredAgents: scenario.requiredAgents,
          getCurrentHead: () => scenario.headSha,
          maxPages: pages.length,
          readPage: makePageReader(pages, requests),
        });

        expect(result).toEqual({
          status: 'available',
          history: expectedHistory,
          conclusion: scenario.expectedConclusion,
        });
        expect(result).toEqual({
          status: 'available',
          ...direct,
        });
        expect(requests).toHaveLength(pages.length);
        for (const [pageIndex, request] of requests.entries()) {
          expect(request.binding).toEqual(BINDING);
          expect(request.cursor).toBe(pageIndex === 0 ? null : `cursor-${pageIndex + 1}`);
        }
      }
    });
  }

  it('matches readBoundResultHistory when wired through createPaginatedHistoryReader for every base split', async () => {
    const direct = projectResultHistory({
      headSha: HEAD_A,
      requiredAgents: REQUIRED_AGENTS,
      results: BASE_HISTORY,
    });
    const expectedHistory = BASE_HISTORY.map((row, index) => ({
      ...row,
      stale: [true, true, false, false, false][index]!,
    }));

    for (const split of contiguousPartitions(BASE_HISTORY)) {
      const requests: ResultHistoryPageRequest[] = [];
      const pages = buildPages(split);
      const readFixture = createPaginatedHistoryReader({
        maxPages: pages.length,
        readPage: makePageReader(pages, requests),
      });

      const result = await readBoundResultHistory({
        binding: BINDING,
        expectedHeadSha: HEAD_A,
        requiredAgents: REQUIRED_AGENTS,
        getCurrentHead: () => HEAD_A,
        readFixture,
      });

      expect(result).toEqual({
        status: 'available',
        history: expectedHistory,
        conclusion: 'incomplete',
      });
      expect(result).toEqual({
        status: 'available',
        ...direct,
      });
      expect(requests.every((request) => request.binding.tenantId === BINDING.tenantId)).toBe(true);
      expect(
        requests.every((request) => request.binding.repositoryId === BINDING.repositoryId),
      ).toBe(true);
      expect(
        requests.every(
          (request) => request.binding.pullRequestNumber === BINDING.pullRequestNumber,
        ),
      ).toBe(true);
    }
  });

  it('fails without exposing partial history when a duplicate ID crosses any page boundary', async () => {
    const duplicateBase: readonly HistoricalResult[] = [
      { id: 'dup-res', agentId: 'security', headSha: HEAD_B, outcome: 'blocking' },
      { id: 'ok-1', agentId: 'quality', headSha: HEAD_A, outcome: 'non_blocking' },
      { id: 'ok-2', agentId: 'perf', headSha: HEAD_A, outcome: 'non_blocking' },
      { id: 'dup-res', agentId: 'security', headSha: HEAD_A, outcome: 'non_blocking' },
    ];

    expect(() =>
      projectResultHistory({
        headSha: HEAD_A,
        requiredAgents: REQUIRED_AGENTS,
        results: duplicateBase,
      }),
    ).toThrow('Invalid result history');

    const multiPageSplits = contiguousPartitions(duplicateBase).filter(
      (split) => split.length >= 2,
    );
    expect(multiPageSplits.length).toBe(7);

    for (const split of multiPageSplits) {
      const requests: ResultHistoryPageRequest[] = [];
      const pages = buildPages(split);
      const readPage = vi.fn(makePageReader(pages, requests));

      const result = await readPaginatedResultHistory({
        binding: BINDING,
        expectedHeadSha: HEAD_A,
        requiredAgents: REQUIRED_AGENTS,
        getCurrentHead: () => HEAD_A,
        maxPages: pages.length,
        readPage,
      });

      expect(result).toEqual({
        status: 'unavailable',
        reason: 'read_failed',
      });
      expect('history' in result).toBe(false);
      expect('conclusion' in result).toBe(false);
      expect(readPage).toHaveBeenCalledTimes(pages.length);
    }
  });

  it('fails without exposing partial history when the duplicate ID lands on an intermediate page', async () => {
    const duplicateEarly: readonly HistoricalResult[] = [
      { id: 'dup-mid', agentId: 'security', headSha: HEAD_C, outcome: 'blocking' },
      { id: 'dup-mid', agentId: 'quality', headSha: HEAD_A, outcome: 'non_blocking' },
      { id: 'tail-res', agentId: 'perf', headSha: HEAD_A, outcome: 'non_blocking' },
    ];

    const requests: ResultHistoryPageRequest[] = [];
    const pages = buildPages([[duplicateEarly[0]!], [duplicateEarly[1]!], [duplicateEarly[2]!]]);
    const readPage = vi.fn(makePageReader(pages, requests));

    const result = await readPaginatedResultHistory({
      binding: BINDING,
      expectedHeadSha: HEAD_A,
      requiredAgents: REQUIRED_AGENTS,
      getCurrentHead: () => HEAD_A,
      maxPages: 3,
      readPage,
    });

    expect(result).toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    expect('history' in result).toBe(false);
    expect('conclusion' in result).toBe(false);
    // Stops immediately at page 2 without fetching page 3.
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('fails without exposing partial history when revision changes midway across any multi-page split', async () => {
    const multiPageSplits = contiguousPartitions(BASE_HISTORY).filter((split) => split.length >= 2);
    expect(multiPageSplits.length).toBe(15);

    for (const split of multiPageSplits) {
      for (let changeAt = 1; changeAt < split.length; changeAt += 1) {
        const requests: ResultHistoryPageRequest[] = [];
        const pages = buildPages(split, (pageIndex) =>
          pageIndex >= changeAt ? CHANGED_REVISION : REVISION,
        );
        const readPage = vi.fn(makePageReader(pages, requests));

        const result = await readPaginatedResultHistory({
          binding: BINDING,
          expectedHeadSha: HEAD_A,
          requiredAgents: REQUIRED_AGENTS,
          getCurrentHead: () => HEAD_A,
          maxPages: pages.length,
          readPage,
        });

        expect(result).toEqual({
          status: 'unavailable',
          reason: 'read_failed',
        });
        expect('history' in result).toBe(false);
        expect('conclusion' in result).toBe(false);
        expect(readPage).toHaveBeenCalledTimes(changeAt + 1);
      }
    }
  });
});
