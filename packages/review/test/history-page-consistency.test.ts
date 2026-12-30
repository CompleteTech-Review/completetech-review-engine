import { describe, expect, it, vi } from 'vitest';
import type { HistoricalResult } from '../src/result-history.js';
import { readBoundResultHistory, type ResultHistoryBinding } from '../src/result-history-reader.js';
import {
  createPaginatedHistoryReader,
  readPaginatedResultHistory,
  type ReadPaginatedResultHistoryInput,
  type ResultHistoryPage,
  type ResultHistoryPageReader,
  type ResultHistoryPageRequest,
} from '../src/history-page-consistency.js';

const head = 'a'.repeat(40);
const oldHead = 'b'.repeat(40);
const olderHead = 'c'.repeat(40);
const revision = 'inv-rev-1';
const binding: ResultHistoryBinding = {
  tenantId: 'tenant-1',
  repositoryId: 42,
  pullRequestNumber: 7,
};

const page = (overrides: Partial<ResultHistoryPage> = {}): ResultHistoryPage => ({
  binding: { ...binding },
  revision,
  complete: true,
  nextCursor: null,
  results: [],
  ...overrides,
});

const read = (
  readPage: ResultHistoryPageReader,
  overrides: Partial<ReadPaginatedResultHistoryInput> = {},
) =>
  readPaginatedResultHistory({
    binding,
    expectedHeadSha: head,
    requiredAgents: ['security'],
    getCurrentHead: () => head,
    maxPages: 5,
    readPage,
    ...overrides,
  });

const fromPages = (pages: readonly ResultHistoryPage[]): ResultHistoryPageReader => {
  let index = 0;
  return async () => {
    const next = pages[index];
    index += 1;
    if (!next) throw new Error('Unexpected extra page read');
    return next;
  };
};

describe('paginated result history consistency', () => {
  it('reads a current result on the final page and retains an older blocker as stale', async () => {
    const olderBlocker: HistoricalResult = {
      id: 'res-old-blocker',
      agentId: 'security',
      headSha: olderHead,
      outcome: 'blocking',
    };
    const staleSuccess: HistoricalResult = {
      id: 'res-stale-ok',
      agentId: 'quality',
      headSha: oldHead,
      outcome: 'non_blocking',
    };
    const currentResult: HistoricalResult = {
      id: 'res-current',
      agentId: 'security',
      headSha: head,
      outcome: 'non_blocking',
    };

    const requests: ResultHistoryPageRequest[] = [];
    const pages = [
      page({ complete: false, nextCursor: 'cursor-2', results: [olderBlocker] }),
      page({ complete: false, nextCursor: 'cursor-3', results: [staleSuccess] }),
      page({ complete: true, nextCursor: null, results: [currentResult] }),
    ];

    const result = await read(async (request) => {
      requests.push(request);
      return pages[requests.length - 1]!;
    });

    expect(requests).toEqual([
      { binding, cursor: null },
      { binding, cursor: 'cursor-2' },
      { binding, cursor: 'cursor-3' },
    ]);
    expect(result).toEqual({
      status: 'available',
      history: [
        { ...olderBlocker, stale: true },
        { ...staleSuccess, stale: true },
        { ...currentResult, stale: false },
      ],
      conclusion: 'non_blocking',
    });
  });

  it('keeps an older blocker visible without letting stale rows satisfy a missing current result', async () => {
    const olderBlocker: HistoricalResult = {
      id: 'res-old-blocker',
      agentId: 'security',
      headSha: oldHead,
      outcome: 'blocking',
    };

    const result = await read(
      fromPages([
        page({ complete: false, nextCursor: 'p2', results: [olderBlocker] }),
        page({ complete: true, nextCursor: null, results: [] }),
      ]),
    );

    expect(result).toEqual({
      status: 'available',
      history: [{ ...olderBlocker, stale: true }],
      conclusion: 'incomplete',
    });
  });

  it('plugs createPaginatedHistoryReader directly into readBoundResultHistory', async () => {
    const currentResult: HistoricalResult = {
      id: 'res-1',
      agentId: 'security',
      headSha: head,
      outcome: 'non_blocking',
    };
    const readFixture = createPaginatedHistoryReader({
      maxPages: 3,
      readPage: fromPages([
        page({ complete: false, nextCursor: 'p2', results: [] }),
        page({ complete: true, results: [currentResult] }),
      ]),
    });

    await expect(
      readBoundResultHistory({
        binding,
        expectedHeadSha: head,
        requiredAgents: ['security'],
        getCurrentHead: () => head,
        readFixture,
      }),
    ).resolves.toEqual({
      status: 'available',
      history: [{ ...currentResult, stale: false }],
      conclusion: 'non_blocking',
    });
  });

  it('snapshots each page before the next read reuses its buffers', async () => {
    const sharedBinding = { ...binding };
    const sharedRow: {
      id: string;
      agentId: string;
      headSha: string;
      outcome: HistoricalResult['outcome'];
    } = {
      id: 'res-old',
      agentId: 'security',
      headSha: oldHead,
      outcome: 'blocking',
    };
    const sharedResults: HistoricalResult[] = [sharedRow];
    const sharedPage = {
      binding: sharedBinding,
      revision,
      complete: false,
      nextCursor: 'p2' as string | null,
      results: sharedResults,
    };

    let call = 0;
    const result = await read(async () => {
      call += 1;
      if (call === 1) return sharedPage;
      // Mutate every buffer in place before returning page 2.
      sharedRow.id = 'res-current';
      sharedRow.headSha = head;
      sharedRow.outcome = 'non_blocking';
      sharedResults[0] = sharedRow;
      sharedPage.complete = true;
      sharedPage.nextCursor = null;
      return sharedPage;
    });

    expect(result).toEqual({
      status: 'available',
      history: [
        {
          id: 'res-old',
          agentId: 'security',
          headSha: oldHead,
          outcome: 'blocking',
          stale: true,
        },
        {
          id: 'res-current',
          agentId: 'security',
          headSha: head,
          outcome: 'non_blocking',
          stale: false,
        },
      ],
      conclusion: 'non_blocking',
    });
  });

  it('rejects repeated cursors and stops reading', async () => {
    const readPage = vi.fn(async ({ cursor }: ResultHistoryPageRequest) => {
      if (cursor === null) {
        return page({ complete: false, nextCursor: 'cursor-a', results: [] });
      }
      return page({ complete: false, nextCursor: 'cursor-a', results: [] });
    });

    await expect(read(readPage, { maxPages: 5 })).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('rejects a cycle returning to an earlier cursor', async () => {
    const readPage = vi.fn(async ({ cursor }: ResultHistoryPageRequest) => {
      if (cursor === null) return page({ complete: false, nextCursor: 'c1' });
      if (cursor === 'c1') return page({ complete: false, nextCursor: 'c2' });
      return page({ complete: false, nextCursor: 'c1' });
    });

    await expect(read(readPage, { maxPages: 10 })).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    expect(readPage).toHaveBeenCalledTimes(3);
  });

  it('rejects an inventory revision change across pages without exposing partial rows', async () => {
    const readPage = vi.fn(
      fromPages([
        page({
          revision: 'inv-rev-1',
          complete: false,
          nextCursor: 'p2',
          results: [{ id: 'res-1', agentId: 'security', headSha: head, outcome: 'blocking' }],
        }),
        page({
          revision: 'inv-rev-2',
          complete: true,
          nextCursor: null,
          results: [{ id: 'res-2', agentId: 'quality', headSha: head, outcome: 'non_blocking' }],
        }),
      ]),
    );

    await expect(read(readPage)).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('rejects mid-read head movement and stops requesting further pages', async () => {
    let currentHead = head;
    const readPage = vi.fn(async ({ cursor }: ResultHistoryPageRequest) => {
      if (cursor === null) {
        currentHead = oldHead;
        return page({
          complete: false,
          nextCursor: 'p2',
          results: [{ id: 'res-1', agentId: 'security', headSha: head, outcome: 'non_blocking' }],
        });
      }
      return page({ complete: true, nextCursor: null, results: [] });
    });

    await expect(read(readPage, { getCurrentHead: () => currentHead })).resolves.toEqual({
      status: 'unavailable',
      reason: 'changed_head',
    });
    expect(readPage).toHaveBeenCalledTimes(1);
  });

  it('detects mid-read head movement even if the head flips back before the final check', async () => {
    let checks = 0;
    const getCurrentHead = vi.fn(() => {
      checks += 1;
      // Check 1 (before read): head. Check 2 (between pages): oldHead. Check 3 (after read): head.
      return checks === 2 ? oldHead : head;
    });
    const readPage = vi.fn(async () => page({ complete: false, nextCursor: 'p2', results: [] }));

    await expect(read(readPage, { getCurrentHead })).resolves.toEqual({
      status: 'unavailable',
      reason: 'changed_head',
    });
    expect(readPage).toHaveBeenCalledTimes(1);
  });

  it('returns partial_inventory when the caller page budget is exhausted before completion', async () => {
    const readPage = vi.fn(async ({ cursor }: ResultHistoryPageRequest) => {
      const next = cursor === null ? 'p2' : cursor === 'p2' ? 'p3' : 'p4';
      return page({
        complete: false,
        nextCursor: next,
        results: [
          {
            id: `res-${cursor ?? 'p1'}`,
            agentId: 'security',
            headSha: head,
            outcome: 'non_blocking',
          },
        ],
      });
    });

    await expect(read(readPage, { maxPages: 2 })).resolves.toEqual({
      status: 'unavailable',
      reason: 'partial_inventory',
    });
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('requires an explicitly complete terminal page', async () => {
    const readPage = vi.fn(
      fromPages([
        page({
          complete: false,
          nextCursor: null,
          results: [{ id: 'res-1', agentId: 'security', headSha: head, outcome: 'non_blocking' }],
        }),
      ]),
    );

    await expect(read(readPage)).resolves.toEqual({
      status: 'unavailable',
      reason: 'partial_inventory',
    });
  });

  it('rejects a complete page that still carries a next cursor', async () => {
    await expect(
      read(fromPages([page({ complete: true, nextCursor: 'extra', results: [] })])),
    ).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
  });

  it('rejects a binding mismatch on a later page without reading further', async () => {
    const readPage = vi.fn(
      fromPages([
        page({ complete: false, nextCursor: 'p2', results: [] }),
        page({
          binding: { ...binding, pullRequestNumber: 99 },
          complete: true,
          nextCursor: null,
          results: [],
        }),
      ]),
    );

    await expect(read(readPage)).resolves.toEqual({
      status: 'unavailable',
      reason: 'scope_mismatch',
    });
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('rejects duplicate result identities across pages and never exposes partial conclusions', async () => {
    const duplicate: HistoricalResult = {
      id: 'dup-id',
      agentId: 'security',
      headSha: head,
      outcome: 'blocking',
    };
    const readPage = vi.fn(
      fromPages([
        page({ complete: false, nextCursor: 'p2', results: [duplicate] }),
        page({
          complete: false,
          nextCursor: 'p3',
          results: [{ ...duplicate, outcome: 'non_blocking' }],
        }),
        page({ complete: true, nextCursor: null, results: [] }),
      ]),
    );

    await expect(read(readPage)).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('never exposes partial rows when a later page read fails', async () => {
    const readPage = vi.fn(async ({ cursor }: ResultHistoryPageRequest) => {
      if (cursor === null) {
        return page({
          complete: false,
          nextCursor: 'p2',
          results: [{ id: 'res-1', agentId: 'security', headSha: head, outcome: 'blocking' }],
        });
      }
      throw new Error('offline page read failure');
    });

    const result = await read(readPage);
    expect(result).toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    expect('history' in result).toBe(false);
    expect('conclusion' in result).toBe(false);
  });

  it('rejects invalid page budgets and invalid opaque tokens', async () => {
    const reader = fromPages([page()]);
    await expect(read(reader, { maxPages: 0 })).resolves.toEqual({
      status: 'unavailable',
      reason: 'scope_mismatch',
    });
    await expect(read(reader, { maxPages: -1 })).resolves.toEqual({
      status: 'unavailable',
      reason: 'scope_mismatch',
    });
    await expect(read(reader, { maxPages: 1.5 })).resolves.toEqual({
      status: 'unavailable',
      reason: 'scope_mismatch',
    });
    await expect(read(reader, { maxPages: Number.POSITIVE_INFINITY })).resolves.toEqual({
      status: 'unavailable',
      reason: 'scope_mismatch',
    });
    expect(() => createPaginatedHistoryReader({ maxPages: 0, readPage: reader })).toThrow();

    await expect(read(fromPages([page({ revision: '' })]))).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
    await expect(read(fromPages([page({ complete: false, nextCursor: '   ' })]))).resolves.toEqual({
      status: 'unavailable',
      reason: 'read_failed',
    });
  });

  it('reads page results by index so a custom iterator cannot hide rows', async () => {
    const results: HistoricalResult[] = [
      { id: 'res-ok', agentId: 'security', headSha: head, outcome: 'non_blocking' },
      { id: 'res-block', agentId: 'quality', headSha: head, outcome: 'blocking' },
    ];
    Object.defineProperty(results, Symbol.iterator, {
      value: function* () {
        yield results[0]!;
      },
    });

    await expect(
      read(fromPages([page({ results })]), { requiredAgents: ['security', 'quality'] }),
    ).resolves.toEqual({
      status: 'available',
      history: [
        { ...results[0]!, stale: false },
        { ...results[1]!, stale: false },
      ],
      conclusion: 'blocking',
    });
  });
});
