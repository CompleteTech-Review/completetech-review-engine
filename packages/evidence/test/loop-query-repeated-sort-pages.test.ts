import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_REPEATED_SORT_PAGES_VERSION,
  compareLoopQueryRepeatedSortPages,
  type LoopQueryRepeatedSortPageSite,
  type LoopQuerySortExecutionStrategy,
  type LoopQuerySortPageMultiplicity,
} from '../src/loop-query-repeated-sort-pages.js';

interface SiteOverrides {
  functionIdentity?: string;
  siteIdentity?: string;
  functionName?: string;
  file?: string;
  line?: number;
  multiplicity?: LoopQuerySortPageMultiplicity;
  orderingIdentity?: string;
  executionStrategy?: LoopQuerySortExecutionStrategy;
  candidateRows?: number | null;
  pageCount?: number | null;
  pageSize?: number | null;
  returnedRows?: number | null;
}

const site = (overrides: SiteOverrides = {}): LoopQueryRepeatedSortPageSite => ({
  functionIdentity: overrides.functionIdentity ?? 'fn-1',
  siteIdentity: overrides.siteIdentity ?? 'query-1',
  functionName: overrides.functionName ?? 'loadOrderedOrders',
  file: overrides.file ?? 'src/orders.ts',
  line: overrides.line ?? 24,
  multiplicity: overrides.multiplicity ?? 'repeated',
  orderingIdentity: overrides.orderingIdentity ?? 'orders-by-created-at',
  executionStrategy: overrides.executionStrategy ?? 'sort-full-candidate-set-per-page',
  candidateRows: overrides.candidateRows === undefined ? 10_000 : overrides.candidateRows,
  pageCount: overrides.pageCount === undefined ? 3 : overrides.pageCount,
  pageSize: overrides.pageSize === undefined ? 100 : overrides.pageSize,
  returnedRows: overrides.returnedRows === undefined ? 250 : overrides.returnedRows,
});

const snapshot = (...sites: LoopQueryRepeatedSortPageSite[]) => ({ complete: true, sites });

const compare = (before: unknown, after: unknown) =>
  compareLoopQueryRepeatedSortPages({ before: before as never, after: after as never });

describe('loop query repeated sort pages', () => {
  it('quantifies redundant sort rows relative to a reused single materialization including a partial final page', () => {
    const result = compare(
      snapshot(
        site({
          line: 18,
          executionStrategy: 'single-materialization-reused',
          candidateRows: 10_000,
          pageCount: 3,
          pageSize: 100,
          returnedRows: 250,
        }),
      ),
      snapshot(
        site({
          file: 'src/orders-page.ts',
          line: 42,
          executionStrategy: 'sort-full-candidate-set-per-page',
          candidateRows: 10_000,
          pageCount: 3,
          pageSize: 100,
          returnedRows: 250,
        }),
      ),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_REPEATED_SORT_PAGES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'repeated-sort-work-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadOrderedOrders',
          orderingIdentity: 'orders-by-created-at',
          returnedRows: 250,
          before: {
            file: 'src/orders.ts',
            line: 18,
            multiplicity: 'repeated',
            executionStrategy: 'single-materialization-reused',
            candidateRows: 10_000,
            pageCount: 3,
            pageSize: 100,
            returnedRows: 250,
            hasPartialFinalPage: true,
            candidateRowsSubmittedToSort: 10_000,
            singleMaterializationSortRows: 10_000,
            redundantSortRows: 0,
          },
          after: {
            file: 'src/orders-page.ts',
            line: 42,
            multiplicity: 'repeated',
            executionStrategy: 'sort-full-candidate-set-per-page',
            candidateRows: 10_000,
            pageCount: 3,
            pageSize: 100,
            returnedRows: 250,
            hasPartialFinalPage: true,
            candidateRowsSubmittedToSort: 30_000,
            singleMaterializationSortRows: 10_000,
            redundantSortRows: 20_000,
          },
          additionalSortRows: 20_000,
          additionalRedundantSortRows: 20_000,
          evidenceLevel: 'model_inferred',
          patternBasis: 'inferred_request_pattern',
        },
      ],
    });
  });

  it('reports increased repeated sorting when page count grows for unchanged returned row totals with partial final pages', () => {
    // 250 returned rows: before = 2 full pages of 100 + 50 (3 pages); after = 6 full pages of 40 + 10 (7 pages)
    const result = compare(
      snapshot(
        site({
          line: 12,
          candidateRows: 5_000,
          pageCount: 3,
          pageSize: 100,
          returnedRows: 250,
        }),
      ),
      snapshot(
        site({
          line: 24,
          candidateRows: 5_000,
          pageCount: 7,
          pageSize: 40,
          returnedRows: 250,
        }),
      ),
    );

    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'repeated-sort-work-increased',
          returnedRows: 250,
          before: {
            pageCount: 3,
            pageSize: 100,
            hasPartialFinalPage: true,
            candidateRowsSubmittedToSort: 15_000,
            singleMaterializationSortRows: 5_000,
            redundantSortRows: 10_000,
          },
          after: {
            pageCount: 7,
            pageSize: 40,
            hasPartialFinalPage: true,
            candidateRowsSubmittedToSort: 35_000,
            singleMaterializationSortRows: 5_000,
            redundantSortRows: 30_000,
          },
          additionalSortRows: 20_000,
          additionalRedundantSortRows: 20_000,
        },
      ],
    });
  });

  it('handles full pages, trailing empty EOF pages, and null pageSize accurately', () => {
    // Full pages (3 * 100 = 300) before vs trailing empty EOF probe page (4 pages for 300 rows) after
    const trailingEmpty = compare(
      snapshot(
        site({
          candidateRows: 1_000,
          pageCount: 3,
          pageSize: 100,
          returnedRows: 300,
        }),
      ),
      snapshot(
        site({
          candidateRows: 1_000,
          pageCount: 4,
          pageSize: 100,
          returnedRows: 300,
        }),
      ),
    );
    expect(trailingEmpty).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'repeated-sort-work-increased',
          before: {
            hasPartialFinalPage: false,
            candidateRowsSubmittedToSort: 3_000,
            redundantSortRows: 2_000,
          },
          after: {
            hasPartialFinalPage: true,
            candidateRowsSubmittedToSort: 4_000,
            redundantSortRows: 3_000,
          },
          additionalSortRows: 1_000,
          additionalRedundantSortRows: 1_000,
        },
      ],
    });

    // Omitted/null pageSize still compares declared page counts cleanly
    const unknownPageSize = compare(
      snapshot(
        site({
          candidateRows: 1_000,
          pageCount: 2,
          pageSize: null,
          returnedRows: 180,
        }),
      ),
      snapshot(
        site({
          candidateRows: 1_000,
          pageCount: 5,
          pageSize: null,
          returnedRows: 180,
        }),
      ),
    );
    expect(unknownPageSize).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'repeated-sort-work-increased',
          before: {
            pageSize: null,
            hasPartialFinalPage: null,
            candidateRowsSubmittedToSort: 2_000,
          },
          after: { pageSize: null, hasPartialFinalPage: null, candidateRowsSubmittedToSort: 5_000 },
          additionalSortRows: 3_000,
          additionalRedundantSortRows: 3_000,
        },
      ],
    });
  });

  it('attributes new repeated sort work when a retained single read becomes a repeated paged loop', () => {
    const result = compare(
      snapshot(
        site({
          multiplicity: 'single',
          executionStrategy: 'single-materialization-reused',
          candidateRows: 4_000,
          pageCount: 1,
          pageSize: 250,
          returnedRows: 250,
        }),
      ),
      snapshot(
        site({
          multiplicity: 'repeated',
          executionStrategy: 'sort-full-candidate-set-per-page',
          candidateRows: 4_000,
          pageCount: 5,
          pageSize: 50,
          returnedRows: 250,
        }),
      ),
    );

    expect(result).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'repeated-sort-work-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          before: {
            multiplicity: 'single',
            candidateRowsSubmittedToSort: 4_000,
            redundantSortRows: 0,
          },
          after: {
            multiplicity: 'repeated',
            candidateRowsSubmittedToSort: 20_000,
            redundantSortRows: 16_000,
          },
          additionalSortRows: 16_000,
          additionalRedundantSortRows: 16_000,
        },
      ],
    });
  });

  it('does not report growth when single materialization is reused across more pages or when per-page sort is replaced by single materialization', () => {
    const reusedMorePages = compare(
      snapshot(
        site({
          executionStrategy: 'single-materialization-reused',
          candidateRows: 10_000,
          pageCount: 2,
          pageSize: 150,
          returnedRows: 250,
        }),
      ),
      snapshot(
        site({
          executionStrategy: 'single-materialization-reused',
          candidateRows: 10_000,
          pageCount: 5,
          pageSize: 50,
          returnedRows: 250,
        }),
      ),
    );
    expect(reusedMorePages).toMatchObject({ status: 'complete', diagnostics: [] });

    const refactoredToSingleMaterialization = compare(
      snapshot(
        site({
          executionStrategy: 'sort-full-candidate-set-per-page',
          candidateRows: 10_000,
          pageCount: 5,
          pageSize: 50,
          returnedRows: 250,
        }),
      ),
      snapshot(
        site({
          executionStrategy: 'single-materialization-reused',
          candidateRows: 10_000,
          pageCount: 5,
          pageSize: 50,
          returnedRows: 250,
        }),
      ),
    );
    expect(refactoredToSingleMaterialization).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('marks changed returned row totals inconclusive instead of claiming redundant sorting', () => {
    const result = compare(
      snapshot(
        site({
          candidateRows: 10_000,
          pageCount: 2,
          pageSize: 100,
          returnedRows: 200,
        }),
      ),
      snapshot(
        site({
          candidateRows: 10_000,
          pageCount: 4,
          pageSize: 100,
          returnedRows: 400,
        }),
      ),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_REPEATED_SORT_PAGES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'returned-rows-changed',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadOrderedOrders',
          orderingIdentity: 'orders-by-created-at',
          beforeFile: 'src/orders.ts',
          beforeLine: 24,
          afterFile: 'src/orders.ts',
          afterLine: 24,
          evidenceLevel: 'model_inferred',
          patternBasis: 'inferred_request_pattern',
        },
      ],
    });
  });

  it('handles zero iterations and zero candidate rows cleanly without overflow or false positives', () => {
    // Zero iterations on both sides with MAX_SAFE_INTEGER candidate rows
    const bothZero = compare(
      snapshot(
        site({
          candidateRows: Number.MAX_SAFE_INTEGER,
          pageCount: 0,
          pageSize: 100,
          returnedRows: 0,
        }),
      ),
      snapshot(
        site({
          candidateRows: Number.MAX_SAFE_INTEGER,
          pageCount: 0,
          pageSize: 50,
          returnedRows: 0,
        }),
      ),
    );
    expect(bothZero).toMatchObject({ status: 'complete', diagnostics: [] });

    // Zero candidate rows across growing pages -> 0 sort rows
    const zeroCandidates = compare(
      snapshot(site({ candidateRows: 0, pageCount: 2, pageSize: 100, returnedRows: 0 })),
      snapshot(site({ candidateRows: 0, pageCount: 5, pageSize: 100, returnedRows: 0 })),
    );
    expect(zeroCandidates).toMatchObject({ status: 'complete', diagnostics: [] });

    // 0 iterations -> 1 page with 0 returned rows: not redundant multi-page sorting
    const zeroToOne = compare(
      snapshot(site({ candidateRows: 1_000, pageCount: 0, pageSize: 100, returnedRows: 0 })),
      snapshot(site({ candidateRows: 1_000, pageCount: 1, pageSize: 100, returnedRows: 0 })),
    );
    expect(zeroToOne).toMatchObject({ status: 'complete', diagnostics: [] });

    // 0 iterations -> 3 empty pages with unchanged 0 returned rows: redundant repeated sorting
    const zeroToThree = compare(
      snapshot(site({ candidateRows: 1_000, pageCount: 0, pageSize: 100, returnedRows: 0 })),
      snapshot(site({ candidateRows: 1_000, pageCount: 3, pageSize: 100, returnedRows: 0 })),
    );
    expect(zeroToThree).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'repeated-sort-work-increased',
          returnedRows: 0,
          before: {
            pageCount: 0,
            hasPartialFinalPage: false,
            candidateRowsSubmittedToSort: 0,
            singleMaterializationSortRows: 0,
            redundantSortRows: 0,
          },
          after: {
            pageCount: 3,
            hasPartialFinalPage: true,
            candidateRowsSubmittedToSort: 3_000,
            singleMaterializationSortRows: 1_000,
            redundantSortRows: 2_000,
          },
          additionalSortRows: 3_000,
          additionalRedundantSortRows: 2_000,
        },
      ],
    });
  });

  it('tracks multiple repeated sites independently in deterministic sorted order and ignores unmatched or non-repeated sites', () => {
    const beforeSiteB = site({
      functionIdentity: 'fn-b',
      siteIdentity: 'site-2',
      functionName: 'loadInvoices',
      orderingIdentity: 'invoices-by-due-date',
      candidateRows: 2_000,
      pageCount: 2,
      pageSize: 100,
      returnedRows: 150,
    });
    const beforeSiteA1 = site({
      functionIdentity: 'fn-a',
      siteIdentity: 'site-1',
      functionName: 'loadOrders',
      orderingIdentity: 'orders-by-id',
      executionStrategy: 'single-materialization-reused',
      candidateRows: 3_000,
      pageCount: 3,
      pageSize: 100,
      returnedRows: 250,
    });
    const beforeSiteA2 = site({
      functionIdentity: 'fn-a',
      siteIdentity: 'site-2',
      functionName: 'loadOrders',
      orderingIdentity: 'orders-by-total',
      candidateRows: 4_000,
      pageCount: 2,
      pageSize: 100,
      returnedRows: 180,
    });
    const removedSite = site({
      functionIdentity: 'fn-c',
      siteIdentity: 'removed',
      functionName: 'oldLoader',
    });

    const afterSiteB = site({
      functionIdentity: 'fn-b',
      siteIdentity: 'site-2',
      functionName: 'loadInvoices',
      orderingIdentity: 'invoices-by-due-date',
      candidateRows: 2_000,
      pageCount: 4,
      pageSize: 50,
      returnedRows: 150,
    });
    const afterSiteA1 = site({
      functionIdentity: 'fn-a',
      siteIdentity: 'site-1',
      functionName: 'loadOrders',
      orderingIdentity: 'orders-by-id',
      executionStrategy: 'sort-full-candidate-set-per-page',
      candidateRows: 3_000,
      pageCount: 3,
      pageSize: 100,
      returnedRows: 250,
    });
    const afterSiteA2 = site({
      functionIdentity: 'fn-a',
      siteIdentity: 'site-2',
      functionName: 'loadOrders',
      orderingIdentity: 'orders-by-total',
      multiplicity: 'single',
      pageCount: 1,
      pageSize: 200,
      returnedRows: 180,
    });
    const addedSite = site({
      functionIdentity: 'fn-d',
      siteIdentity: 'added',
      functionName: 'newLoader',
      pageCount: 10,
      returnedRows: 900,
    });

    const first = compare(
      snapshot(beforeSiteB, beforeSiteA2, beforeSiteA1, removedSite),
      snapshot(afterSiteB, addedSite, afterSiteA2, afterSiteA1),
    );
    const reversed = compare(
      snapshot(removedSite, beforeSiteA1, beforeSiteA2, beforeSiteB),
      snapshot(afterSiteA1, afterSiteA2, addedSite, afterSiteB),
    );

    expect(first).toEqual(reversed);
    expect(first.status).toBe('complete');
    expect(
      first.diagnostics.map((d) =>
        d.code === 'repeated-sort-work-increased'
          ? `${d.functionIdentity}:${d.siteIdentity}:${d.additionalSortRows}`
          : d.code,
      ),
    ).toEqual(['fn-a:site-1:6000', 'fn-b:site-2:4000']);
  });

  it('handles independent orderings per page and across revisions without false positives', () => {
    // Independent per-page orderings in both revisions: not redundant full-set sorting
    const independentBoth = compare(
      snapshot(
        site({ executionStrategy: 'independent-ordering', pageCount: 2, returnedRows: 180 }),
      ),
      snapshot(
        site({ executionStrategy: 'independent-ordering', pageCount: 6, returnedRows: 180 }),
      ),
    );
    expect(independentBoth).toMatchObject({ status: 'complete', diagnostics: [] });

    // Switching from full-set per-page sort to independent per-page orderings: no regression
    const toIndependent = compare(
      snapshot(
        site({
          executionStrategy: 'sort-full-candidate-set-per-page',
          pageCount: 3,
          returnedRows: 250,
        }),
      ),
      snapshot(
        site({ executionStrategy: 'independent-ordering', pageCount: 5, returnedRows: 250 }),
      ),
    );
    expect(toIndependent).toMatchObject({ status: 'complete', diagnostics: [] });

    // Different orderingIdentity across revisions: independent orderings are not paired
    const changedOrdering = compare(
      snapshot(site({ orderingIdentity: 'orders-by-created-at', pageCount: 2, returnedRows: 180 })),
      snapshot(
        site({ orderingIdentity: 'orders-by-customer-name', pageCount: 5, returnedRows: 180 }),
      ),
    );
    expect(changedOrdering).toMatchObject({ status: 'complete', diagnostics: [] });

    // Switching from independent-ordering to sort-full-candidate-set-per-page lacks a shared-set baseline
    const fromIndependentToFullSort = compare(
      snapshot(
        site({ executionStrategy: 'independent-ordering', pageCount: 2, returnedRows: 180 }),
      ),
      snapshot(
        site({
          executionStrategy: 'sort-full-candidate-set-per-page',
          pageCount: 5,
          returnedRows: 180,
        }),
      ),
    );
    expect(fromIndependentToFullSort).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomparable-independent-ordering',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
        },
      ],
    });
  });

  it('keeps unknown execution strategies, unknown multiplicity, missing counts, and incomplete snapshots inconclusive', () => {
    const unknownStrategyBefore = compare(
      snapshot(site({ executionStrategy: 'unknown' })),
      snapshot(site({ executionStrategy: 'sort-full-candidate-set-per-page', pageCount: 5 })),
    );
    expect(unknownStrategyBefore).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [{ code: 'inconclusive', reason: 'unknown-execution-strategy' }],
    });

    const unknownStrategyAfter = compare(
      snapshot(site({ executionStrategy: 'single-materialization-reused' })),
      snapshot(site({ executionStrategy: 'unknown', pageCount: 5 })),
    );
    expect(unknownStrategyAfter).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', reason: 'unknown-execution-strategy' }],
    });

    const unknownMultiplicity = compare(
      snapshot(site({ multiplicity: 'unknown' })),
      snapshot(site({ multiplicity: 'repeated', pageCount: 5 })),
    );
    expect(unknownMultiplicity).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', reason: 'unknown-multiplicity' }],
    });

    const missingCounts = compare(
      snapshot(site({ candidateRows: null })),
      snapshot(site({ pageCount: 5 })),
    );
    expect(missingCounts).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', reason: 'missing-count' }],
    });

    const incompleteSnapshot = compare(snapshot(site()), {
      complete: false,
      sites: [site({ pageCount: 6 })],
    });
    expect(incompleteSnapshot).toEqual({
      validatorVersion: LOOP_QUERY_REPEATED_SORT_PAGES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-snapshot',
          evidenceLevel: 'model_inferred',
          patternBasis: 'inferred_request_pattern',
        },
      ],
    });
  });

  it('uses checked arithmetic at the Number.MAX_SAFE_INTEGER boundary and reports overflow as inconclusive', () => {
    // Exact boundary: 6361 * 1_416_003_655_831 === 9_007_199_254_740_991 === Number.MAX_SAFE_INTEGER
    const exactBoundary = compare(
      snapshot(
        site({
          executionStrategy: 'single-materialization-reused',
          candidateRows: 1_416_003_655_831,
          pageCount: 6_361,
          pageSize: null,
          returnedRows: 100,
        }),
      ),
      snapshot(
        site({
          executionStrategy: 'sort-full-candidate-set-per-page',
          candidateRows: 1_416_003_655_831,
          pageCount: 6_361,
          pageSize: null,
          returnedRows: 100,
        }),
      ),
    );
    expect(exactBoundary).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'repeated-sort-work-increased',
          before: {
            candidateRowsSubmittedToSort: 1_416_003_655_831,
            redundantSortRows: 0,
          },
          after: {
            candidateRowsSubmittedToSort: Number.MAX_SAFE_INTEGER,
            singleMaterializationSortRows: 1_416_003_655_831,
            redundantSortRows: Number.MAX_SAFE_INTEGER - 1_416_003_655_831,
          },
          additionalSortRows: Number.MAX_SAFE_INTEGER - 1_416_003_655_831,
          additionalRedundantSortRows: Number.MAX_SAFE_INTEGER - 1_416_003_655_831,
        },
      ],
    });

    // Overflow by 1 candidate row: 6361 * 1_416_003_655_832 > Number.MAX_SAFE_INTEGER
    const overflowByOne = compare(
      snapshot(
        site({
          executionStrategy: 'single-materialization-reused',
          candidateRows: 1_416_003_655_832,
          pageCount: 6_361,
          pageSize: null,
          returnedRows: 100,
        }),
      ),
      snapshot(
        site({
          executionStrategy: 'sort-full-candidate-set-per-page',
          candidateRows: 1_416_003_655_832,
          pageCount: 6_361,
          pageSize: null,
          returnedRows: 100,
        }),
      ),
    );
    expect(overflowByOne).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'arithmetic-overflow',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
        },
      ],
    });

    // Reused single materialization with MAX_SAFE_INTEGER pages & candidates does not multiply and does not overflow
    const singleMaterializationNoOverflow = compare(
      snapshot(
        site({
          executionStrategy: 'single-materialization-reused',
          candidateRows: Number.MAX_SAFE_INTEGER,
          pageCount: Number.MAX_SAFE_INTEGER,
          pageSize: 100,
          returnedRows: 1_000,
        }),
      ),
      snapshot(
        site({
          executionStrategy: 'single-materialization-reused',
          candidateRows: Number.MAX_SAFE_INTEGER,
          pageCount: Number.MAX_SAFE_INTEGER,
          pageSize: 50,
          returnedRows: 1_000,
        }),
      ),
    );
    expect(singleMaterializationNoOverflow).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('preserves per-site diagnostics when mixing comparable and inconclusive sites', () => {
    const result = compare(
      snapshot(
        site({
          siteIdentity: 'a-growth',
          executionStrategy: 'single-materialization-reused',
          candidateRows: 1_000,
          pageCount: 3,
          pageSize: 100,
          returnedRows: 250,
        }),
        site({
          siteIdentity: 'b-unknown',
          executionStrategy: 'unknown',
        }),
        site({
          siteIdentity: 'c-overflow',
          executionStrategy: 'single-materialization-reused',
          candidateRows: Number.MAX_SAFE_INTEGER,
          pageCount: 2,
          pageSize: null,
          returnedRows: 10,
        }),
      ),
      snapshot(
        site({
          siteIdentity: 'a-growth',
          executionStrategy: 'sort-full-candidate-set-per-page',
          candidateRows: 1_000,
          pageCount: 3,
          pageSize: 100,
          returnedRows: 250,
        }),
        site({
          siteIdentity: 'b-unknown',
          executionStrategy: 'sort-full-candidate-set-per-page',
        }),
        site({
          siteIdentity: 'c-overflow',
          executionStrategy: 'sort-full-candidate-set-per-page',
          candidateRows: Number.MAX_SAFE_INTEGER,
          pageCount: 2,
          pageSize: null,
          returnedRows: 10,
        }),
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(
      result.diagnostics.map((d) =>
        d.code === 'repeated-sort-work-increased' ? d.code : `${d.code}:${d.reason}`,
      ),
    ).toEqual([
      'repeated-sort-work-increased',
      'inconclusive:unknown-execution-strategy',
      'inconclusive:arithmetic-overflow',
    ]);
  });

  it('avoids prefix-concatenation key collisions and rejects malformed or contradictory inputs', () => {
    // ('ab', 'c') and ('a', 'bc') must remain distinct
    const distinct = compare(
      snapshot(
        site({
          functionIdentity: 'ab',
          siteIdentity: 'c',
          functionName: 'fnAB',
          executionStrategy: 'single-materialization-reused',
        }),
        site({
          functionIdentity: 'a',
          siteIdentity: 'bc',
          functionName: 'fnA',
          executionStrategy: 'single-materialization-reused',
        }),
      ),
      snapshot(
        site({
          functionIdentity: 'ab',
          siteIdentity: 'c',
          functionName: 'fnAB',
          executionStrategy: 'sort-full-candidate-set-per-page',
        }),
        site({
          functionIdentity: 'a',
          siteIdentity: 'bc',
          functionName: 'fnA',
          executionStrategy: 'sort-full-candidate-set-per-page',
        }),
      ),
    );
    expect(distinct.status).toBe('complete');
    expect(distinct.diagnostics).toHaveLength(2);

    // Duplicate site
    expect(() => compare(snapshot(site(), site()), snapshot())).toThrow(/duplicate/);

    // Contradictory functionName for one functionIdentity
    expect(() =>
      compare(
        snapshot(
          site({ siteIdentity: 'q-1', functionName: 'loadOrders' }),
          site({ siteIdentity: 'q-2', functionName: 'otherOrders' }),
        ),
        snapshot(),
      ),
    ).toThrow(/contradictory/);

    // Oversized site list
    const oversized = Array.from({ length: 10_001 }, (_, index) =>
      site({ functionIdentity: `fn-${index}`, functionName: `fn${index}` }),
    );
    expect(() => compare({ complete: true, sites: oversized }, snapshot())).toThrow(/oversized/);

    // Invalid counts and cross-field contradictions
    expect(() =>
      compare(snapshot(site({ candidateRows: Number.MAX_SAFE_INTEGER + 1 })), snapshot()),
    ).toThrow(/invalid/);
    expect(() =>
      compare(snapshot(site({ pageCount: Number.MAX_SAFE_INTEGER + 1 })), snapshot()),
    ).toThrow(/invalid/);
    expect(() => compare(snapshot(site({ pageSize: 0 })), snapshot())).toThrow(/invalid/);
    expect(() => compare(snapshot(site({ candidateRows: -1 })), snapshot())).toThrow(/invalid/);
    expect(() =>
      compare(snapshot(site({ multiplicity: 'single', pageCount: 2 })), snapshot()),
    ).toThrow(/single/);
    expect(() => compare(snapshot(site({ pageCount: 0, returnedRows: 1 })), snapshot())).toThrow(
      /zero/,
    );
    expect(() =>
      compare(snapshot(site({ pageCount: 2, pageSize: 100, returnedRows: 201 })), snapshot()),
    ).toThrow(/capacity/);
    expect(() => compare(snapshot(site({ file: '../secrets.ts' })), snapshot())).toThrow(/invalid/);
    expect(() =>
      compare(snapshot(site({ executionStrategy: 'plan-hint' as never })), snapshot()),
    ).toThrow(/invalid/);
    expect(() => compare(snapshot(site({ orderingIdentity: ' bad\nkey' })), snapshot())).toThrow(
      /invalid/,
    );
    expect(() => compareLoopQueryRepeatedSortPages(null as never)).toThrow(/invalid/);

    // Extra untrusted fields such as raw SQL text are ignored and never echoed in diagnostics
    const withExtraFields = compare(
      snapshot({
        ...site({ executionStrategy: 'single-materialization-reused' }),
        sql: 'SELECT * FROM orders ORDER BY created_at',
      } as never),
      snapshot({
        ...site({ executionStrategy: 'sort-full-candidate-set-per-page' }),
        sql: 'SELECT * FROM orders ORDER BY created_at LIMIT 100 OFFSET $1',
      } as never),
    );
    expect(withExtraFields.status).toBe('complete');
    expect(JSON.stringify(withExtraFields)).not.toContain('SELECT');
  });
});
