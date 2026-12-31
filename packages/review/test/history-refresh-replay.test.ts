import { describe, expect, it } from 'vitest';
import {
  readPaginatedResultHistory,
  type ResultHistoryPage,
  type ResultHistoryPageReader,
  type ResultHistoryPageRequest,
} from '../src/history-page-consistency.js';
import type {
  BoundResultHistoryReadResult,
  ResultHistoryBinding,
} from '../src/result-history-reader.js';
import type { HistoricalResult } from '../src/result-history.js';

const binding: ResultHistoryBinding = {
  tenantId: 'tenant-1',
  repositoryId: 42,
  pullRequestNumber: 7,
};

const requiredAgents = ['security', 'quality'] as const;
const headA = 'a'.repeat(40);
const headB = 'b'.repeat(40);

interface LocalInventoryState {
  currentHead: string;
  revision: string;
  rows: HistoricalResult[];
}

function createLocalInventory(initialHead: string, initialRevision: string) {
  const state: LocalInventoryState = {
    currentHead: initialHead,
    revision: initialRevision,
    rows: [],
  };

  const makeReader = (options: {
    pageSize: number;
    onRequest?: (request: ResultHistoryPageRequest, pageIndex: number) => void;
    beforePage?: (pageIndex: number) => void;
  }): ResultHistoryPageReader => {
    let pageIndex = 0;

    return async (request: ResultHistoryPageRequest): Promise<ResultHistoryPage> => {
      options.beforePage?.(pageIndex);
      options.onRequest?.(request, pageIndex);

      const offset = request.cursor === null ? 0 : Number(request.cursor.slice('offset:'.length));
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > state.rows.length) {
        throw new Error(`Invalid test cursor: ${String(request.cursor)}`);
      }

      const slice = state.rows.slice(offset, offset + options.pageSize).map((row) => ({ ...row }));
      const nextOffset = offset + slice.length;
      const hasMore = nextOffset < state.rows.length;

      pageIndex += 1;

      return {
        binding: { ...binding },
        revision: state.revision,
        complete: !hasMore,
        nextCursor: hasMore ? `offset:${nextOffset}` : null,
        results: slice,
      };
    };
  };

  return {
    getCurrentHead: () => state.currentHead,
    setHead: (nextHead: string, nextRevision: string) => {
      state.currentHead = nextHead;
      state.revision = nextRevision;
    },
    setRevision: (nextRevision: string) => {
      state.revision = nextRevision;
    },
    append: (row: HistoricalResult, nextRevision?: string) => {
      state.rows.push({ ...row });
      if (nextRevision !== undefined) {
        state.revision = nextRevision;
      }
    },
    makeReader,
  };
}

const expectAvailable = (result: BoundResultHistoryReadResult) => {
  expect(result.status).toBe('available');
  if (result.status !== 'available') {
    throw new Error(`Expected available result, got ${result.reason}`);
  }
  return result;
};

describe('result history refresh replay', () => {
  it('replays a blocking head, incomplete advance, late old-head append, completion, and mid-read revision change', async () => {
    const inventory = createLocalInventory(headA, 'rev-1');

    // Step 1: complete blocking head (pageSize 1 -> 2 pages).
    const aSecurity: HistoricalResult = {
      id: 'res-a-security',
      agentId: 'security',
      headSha: headA,
      outcome: 'blocking',
    };
    const aQuality: HistoricalResult = {
      id: 'res-a-quality',
      agentId: 'quality',
      headSha: headA,
      outcome: 'non_blocking',
    };
    inventory.append(aSecurity);
    inventory.append(aQuality);

    const step1Requests: ResultHistoryPageRequest[] = [];
    const step1 = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headA,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({
          pageSize: 1,
          onRequest: (request) => step1Requests.push(request),
        }),
      }),
    );
    const step1Snapshot = structuredClone(step1);

    expect(step1Requests).toEqual([
      { binding, cursor: null },
      { binding, cursor: 'offset:1' },
    ]);
    expect(step1).toEqual({
      status: 'available',
      history: [
        { ...aSecurity, stale: false },
        { ...aQuality, stale: false },
      ],
      conclusion: 'blocking',
    });

    // Step 2: advance to headB missing required work (pageSize 2 -> 2 pages, rev-2).
    inventory.setHead(headB, 'rev-2');
    const bSecurity: HistoricalResult = {
      id: 'res-b-security',
      agentId: 'security',
      headSha: headB,
      outcome: 'non_blocking',
    };
    inventory.append(bSecurity);

    const step2Requests: ResultHistoryPageRequest[] = [];
    const step2 = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headB,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({
          pageSize: 2,
          onRequest: (request) => step2Requests.push(request),
        }),
      }),
    );
    const step2Snapshot = structuredClone(step2);

    expect(step2Requests).toEqual([
      { binding, cursor: null },
      { binding, cursor: 'offset:2' },
    ]);
    expect(step2).toEqual({
      status: 'available',
      history: [
        { ...aSecurity, stale: true },
        { ...aQuality, stale: true },
        { ...bSecurity, stale: false },
      ],
      conclusion: 'incomplete',
    });
    expect(step1).toEqual(step1Snapshot);

    // Step 3: append a late old-head result for the missing required agent (pageSize 1 -> 4 pages, rev-3).
    const lateOldQuality: HistoricalResult = {
      id: 'res-a-quality-late',
      agentId: 'quality',
      headSha: headA,
      outcome: 'non_blocking',
    };
    inventory.append(lateOldQuality, 'rev-3');

    const step3Requests: ResultHistoryPageRequest[] = [];
    const step3 = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headB,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({
          pageSize: 1,
          onRequest: (request) => step3Requests.push(request),
        }),
      }),
    );
    const step3Snapshot = structuredClone(step3);

    expect(step3Requests).toEqual([
      { binding, cursor: null },
      { binding, cursor: 'offset:1' },
      { binding, cursor: 'offset:2' },
      { binding, cursor: 'offset:3' },
    ]);
    expect(step3).toEqual({
      status: 'available',
      history: [
        { ...aSecurity, stale: true },
        { ...aQuality, stale: true },
        { ...bSecurity, stale: false },
        { ...lateOldQuality, stale: true },
      ],
      conclusion: 'incomplete',
    });
    expect(step1).toEqual(step1Snapshot);
    expect(step2).toEqual(step2Snapshot);

    // Step 4: complete headB (pageSize 3 -> 2 pages, rev-4).
    const bQuality: HistoricalResult = {
      id: 'res-b-quality',
      agentId: 'quality',
      headSha: headB,
      outcome: 'non_blocking',
    };
    inventory.append(bQuality, 'rev-4');

    const step4Requests: ResultHistoryPageRequest[] = [];
    const step4 = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headB,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({
          pageSize: 3,
          onRequest: (request) => step4Requests.push(request),
        }),
      }),
    );
    const step4Snapshot = structuredClone(step4);

    expect(step4Requests).toEqual([
      { binding, cursor: null },
      { binding, cursor: 'offset:3' },
    ]);
    expect(step4).toEqual({
      status: 'available',
      history: [
        { ...aSecurity, stale: true },
        { ...aQuality, stale: true },
        { ...bSecurity, stale: false },
        { ...lateOldQuality, stale: true },
        { ...bQuality, stale: false },
      ],
      conclusion: 'non_blocking',
    });
    expect(step1).toEqual(step1Snapshot);
    expect(step2).toEqual(step2Snapshot);
    expect(step3).toEqual(step3Snapshot);

    // Step 5: change revision within a single multi-page read; no mixed conclusion escapes.
    const lateOldDocs: HistoricalResult = {
      id: 'res-a-docs-late',
      agentId: 'docs',
      headSha: headA,
      outcome: 'blocking',
    };
    const midReadRequests: ResultHistoryPageRequest[] = [];
    const midRead = await readPaginatedResultHistory({
      binding,
      expectedHeadSha: headB,
      requiredAgents,
      getCurrentHead: inventory.getCurrentHead,
      maxPages: 10,
      readPage: inventory.makeReader({
        pageSize: 2,
        beforePage: (pageIndex) => {
          if (pageIndex === 1) {
            inventory.append(lateOldDocs, 'rev-5');
          }
        },
        onRequest: (request) => midReadRequests.push(request),
      }),
    });

    expect(midReadRequests).toHaveLength(2);
    expect(midRead).toEqual({ status: 'unavailable', reason: 'read_failed' });
    expect('history' in midRead).toBe(false);
    expect('conclusion' in midRead).toBe(false);
    expect(step1).toEqual(step1Snapshot);
    expect(step2).toEqual(step2Snapshot);
    expect(step3).toEqual(step3Snapshot);
    expect(step4).toEqual(step4Snapshot);
  });

  it('transitions from an old clean head to a current blocker without mutating the earlier projection', async () => {
    const inventory = createLocalInventory(headA, 'rev-1');

    const aSecurity: HistoricalResult = {
      id: 'res-a-security',
      agentId: 'security',
      headSha: headA,
      outcome: 'non_blocking',
    };
    const aQuality: HistoricalResult = {
      id: 'res-a-quality',
      agentId: 'quality',
      headSha: headA,
      outcome: 'non_blocking',
    };
    inventory.append(aSecurity);
    inventory.append(aQuality);

    const cleanRead = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headA,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({ pageSize: 1 }),
      }),
    );
    const cleanSnapshot = structuredClone(cleanRead);

    expect(cleanRead).toEqual({
      status: 'available',
      history: [
        { ...aSecurity, stale: false },
        { ...aQuality, stale: false },
      ],
      conclusion: 'non_blocking',
    });

    inventory.setHead(headB, 'rev-2');
    const bSecurity: HistoricalResult = {
      id: 'res-b-security',
      agentId: 'security',
      headSha: headB,
      outcome: 'blocking',
    };
    const bQuality: HistoricalResult = {
      id: 'res-b-quality',
      agentId: 'quality',
      headSha: headB,
      outcome: 'non_blocking',
    };
    inventory.append(bSecurity);
    inventory.append(bQuality);

    const blockingRead = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headB,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({ pageSize: 3 }),
      }),
    );

    expect(blockingRead).toEqual({
      status: 'available',
      history: [
        { ...aSecurity, stale: true },
        { ...aQuality, stale: true },
        { ...bSecurity, stale: false },
        { ...bQuality, stale: false },
      ],
      conclusion: 'blocking',
    });
    expect(cleanRead).toEqual(cleanSnapshot);
  });

  it('recovers cleanly after a failed refresh without exposing partial rows or mutating earlier projections', async () => {
    const inventory = createLocalInventory(headA, 'rev-1');

    const aSecurity: HistoricalResult = {
      id: 'res-a-security',
      agentId: 'security',
      headSha: headA,
      outcome: 'non_blocking',
    };
    const aQuality: HistoricalResult = {
      id: 'res-a-quality',
      agentId: 'quality',
      headSha: headA,
      outcome: 'non_blocking',
    };
    inventory.append(aSecurity);
    inventory.append(aQuality);

    const initialRead = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headA,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({ pageSize: 2 }),
      }),
    );
    const initialSnapshot = structuredClone(initialRead);

    inventory.setHead(headB, 'rev-2');
    const bSecurity: HistoricalResult = {
      id: 'res-b-security',
      agentId: 'security',
      headSha: headB,
      outcome: 'blocking',
    };
    const bQuality: HistoricalResult = {
      id: 'res-b-quality',
      agentId: 'quality',
      headSha: headB,
      outcome: 'non_blocking',
    };
    inventory.append(bSecurity);
    inventory.append(bQuality);

    const failedRefresh = await readPaginatedResultHistory({
      binding,
      expectedHeadSha: headB,
      requiredAgents,
      getCurrentHead: inventory.getCurrentHead,
      maxPages: 10,
      readPage: inventory.makeReader({
        pageSize: 2,
        beforePage: (pageIndex) => {
          if (pageIndex === 1) {
            throw new Error('transient offline page read failure');
          }
        },
      }),
    });

    expect(failedRefresh).toEqual({ status: 'unavailable', reason: 'read_failed' });
    expect('history' in failedRefresh).toBe(false);
    expect('conclusion' in failedRefresh).toBe(false);
    expect(initialRead).toEqual(initialSnapshot);

    const recoveredRead = expectAvailable(
      await readPaginatedResultHistory({
        binding,
        expectedHeadSha: headB,
        requiredAgents,
        getCurrentHead: inventory.getCurrentHead,
        maxPages: 10,
        readPage: inventory.makeReader({ pageSize: 1 }),
      }),
    );

    expect(recoveredRead).toEqual({
      status: 'available',
      history: [
        { ...aSecurity, stale: true },
        { ...aQuality, stale: true },
        { ...bSecurity, stale: false },
        { ...bQuality, stale: false },
      ],
      conclusion: 'blocking',
    });
    expect(initialRead).toEqual(initialSnapshot);
  });
});
