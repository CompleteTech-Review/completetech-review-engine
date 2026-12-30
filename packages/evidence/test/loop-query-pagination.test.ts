import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_PAGINATION_VERSION,
  compareLoopQueryPagination,
  type LoopQueryPaginationSite,
} from '../src/loop-query-pagination.js';

const site = (
  overrides: Partial<LoopQueryPaginationSite> &
    Pick<LoopQueryPaginationSite, 'functionIdentity' | 'loopIdentity' | 'siteIdentity'>,
): LoopQueryPaginationSite => ({
  functionName: 'fetchAllPages',
  file: 'src/orders.ts',
  line: 18,
  multiplicity: 'repeated',
  continuation: 'produced',
  progression: 'cursor-forwarded',
  bindingName: 'cursor',
  ...overrides,
});

const snapshot = (sites: readonly LoopQueryPaginationSite[], complete = true) => ({
  complete,
  sites,
});

describe('loop query pagination', () => {
  it('reports a newly dropped cursor as a model_inferred repeated-page-request concern', () => {
    const result = compareLoopQueryPagination({
      before: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          line: 18,
          continuation: 'produced',
          progression: 'cursor-forwarded',
          bindingName: 'cursor',
        }),
      ]),
      after: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          line: 24,
          continuation: 'produced',
          progression: 'invariant',
          bindingName: null,
        }),
      ]),
    });

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PAGINATION_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'repeated-page-request',
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          functionName: 'fetchAllPages',
          before: {
            file: 'src/orders.ts',
            line: 18,
            multiplicity: 'repeated',
            continuation: 'produced',
            progression: 'cursor-forwarded',
            bindingName: 'cursor',
          },
          after: {
            file: 'src/orders.ts',
            line: 24,
            multiplicity: 'repeated',
            continuation: 'produced',
            progression: 'invariant',
            bindingName: null,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report a renamed but equivalent cursor-forwarding binding', () => {
    const result = compareLoopQueryPagination({
      before: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          line: 18,
          progression: 'cursor-forwarded',
          bindingName: 'cursor',
        }),
      ]),
      after: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          line: 20,
          progression: 'cursor-forwarded',
          bindingName: 'nextPageToken',
        }),
      ]),
    });

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PAGINATION_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('does not report a concern that was already invariant before the revision', () => {
    const result = compareLoopQueryPagination({
      before: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          progression: 'invariant',
          bindingName: 'page',
        }),
      ]),
      after: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          line: 30,
          progression: 'invariant',
          bindingName: 'currentPage',
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes advancing offsets, single bounded requests, and unrelated nested loops', () => {
    const result = compareLoopQueryPagination({
      before: snapshot([
        site({
          functionIdentity: 'fn-a',
          loopIdentity: 'loop-offset',
          siteIdentity: 'read-1',
          progression: 'offset-advanced',
        }),
        site({
          functionIdentity: 'fn-b',
          loopIdentity: 'loop-single',
          siteIdentity: 'read-2',
          multiplicity: 'single',
          continuation: 'produced',
          progression: 'invariant',
        }),
        site({
          functionIdentity: 'fn-c',
          loopIdentity: 'loop-nested',
          siteIdentity: 'read-3',
          progression: 'cursor-forwarded',
        }),
      ]),
      after: snapshot([
        site({
          functionIdentity: 'fn-a',
          loopIdentity: 'loop-offset',
          siteIdentity: 'read-1',
          progression: 'offset-advanced',
        }),
        site({
          functionIdentity: 'fn-b',
          loopIdentity: 'loop-single',
          siteIdentity: 'read-2',
          multiplicity: 'single',
          continuation: 'produced',
          progression: 'invariant',
        }),
        site({
          functionIdentity: 'fn-c',
          loopIdentity: 'loop-nested',
          siteIdentity: 'read-3',
          progression: 'unrelated-nested-loop',
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a transition from a single bounded request to a repeated invariant read', () => {
    const result = compareLoopQueryPagination({
      before: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          multiplicity: 'single',
          continuation: 'none',
          progression: 'invariant',
        }),
      ]),
      after: snapshot([
        site({
          functionIdentity: 'fn-orders',
          loopIdentity: 'loop-pages',
          siteIdentity: 'read-orders',
          multiplicity: 'repeated',
          continuation: 'produced',
          progression: 'invariant',
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'repeated-page-request',
      evidenceLevel: 'model_inferred',
    });
  });

  it('returns inconclusive for incomplete snapshots or unknown flow observations', () => {
    const base = site({
      functionIdentity: 'fn-orders',
      loopIdentity: 'loop-pages',
      siteIdentity: 'read-orders',
    });

    expect(
      compareLoopQueryPagination({
        before: snapshot([base], false),
        after: snapshot([{ ...base, progression: 'invariant' }]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryPagination({
        before: snapshot([base]),
        after: snapshot([{ ...base, progression: 'unknown' }]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryPagination({
        before: snapshot([{ ...base, continuation: 'unknown' }]),
        after: snapshot([{ ...base, progression: 'invariant' }]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryPagination({
        before: snapshot([base]),
        after: snapshot([{ ...base, multiplicity: 'unknown' }]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('does not match sites across different loops or functions and emits deterministic order', () => {
    const result = compareLoopQueryPagination({
      before: snapshot([
        site({
          functionIdentity: 'fn-b',
          loopIdentity: 'loop-1',
          siteIdentity: 'read',
          progression: 'cursor-forwarded',
        }),
        site({
          functionIdentity: 'fn-a',
          loopIdentity: 'loop-1',
          siteIdentity: 'read',
          progression: 'cursor-forwarded',
        }),
        site({
          functionIdentity: 'fn-c',
          loopIdentity: 'loop-before',
          siteIdentity: 'read',
          progression: 'cursor-forwarded',
        }),
      ]),
      after: snapshot([
        site({
          functionIdentity: 'fn-a',
          loopIdentity: 'loop-1',
          siteIdentity: 'read',
          progression: 'invariant',
        }),
        site({
          functionIdentity: 'fn-b',
          loopIdentity: 'loop-1',
          siteIdentity: 'read',
          progression: 'invariant',
        }),
        site({
          functionIdentity: 'fn-c',
          loopIdentity: 'loop-after',
          siteIdentity: 'read',
          progression: 'invariant',
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(
      result.diagnostics.map((d) =>
        d.code === 'repeated-page-request' ? d.functionIdentity : d.code,
      ),
    ).toEqual(['fn-a', 'fn-b']);
  });

  it('rejects duplicate sites, invalid paths, contradictory function names, and oversized inventories', () => {
    const duplicate = site({
      functionIdentity: 'fn-1',
      loopIdentity: 'loop-1',
      siteIdentity: 'read-1',
    });
    expect(() =>
      compareLoopQueryPagination({
        before: snapshot([duplicate, duplicate]),
        after: snapshot([]),
      }),
    ).toThrow(/duplicate/);

    expect(() =>
      compareLoopQueryPagination({
        before: snapshot([
          site({
            functionIdentity: 'fn-1',
            loopIdentity: 'loop-1',
            siteIdentity: 'read-1',
            file: '../escape.ts',
          }),
        ]),
        after: snapshot([]),
      }),
    ).toThrow();

    expect(() =>
      compareLoopQueryPagination({
        before: snapshot([
          site({
            functionIdentity: 'fn-1',
            loopIdentity: 'loop-1',
            siteIdentity: 'read-1',
            functionName: 'alpha',
          }),
          site({
            functionIdentity: 'fn-1',
            loopIdentity: 'loop-2',
            siteIdentity: 'read-2',
            functionName: 'beta',
          }),
        ]),
        after: snapshot([]),
      }),
    ).toThrow(/contradictory/);

    const oversized = Array.from({ length: 10_001 }, (_, index) =>
      site({
        functionIdentity: `fn-${index}`,
        loopIdentity: 'loop-1',
        siteIdentity: 'read-1',
      }),
    );
    expect(() =>
      compareLoopQueryPagination({
        before: snapshot(oversized),
        after: snapshot([]),
      }),
    ).toThrow(/oversized/);
  });
});
