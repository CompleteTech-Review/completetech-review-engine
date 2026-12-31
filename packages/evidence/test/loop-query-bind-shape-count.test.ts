import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryBindShapeCounts,
  LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
  type QueryBindShapeMode,
  type QueryBindShapeMultiplicity,
} from '../src/loop-query-bind-shape-count.js';

interface SiteOptions {
  functionIdentity?: string;
  siteIdentity?: string;
  functionName?: string;
  file?: string;
  line?: number;
  queryTemplateIdentity?: string;
  multiplicity?: QueryBindShapeMultiplicity;
  bindingMode?: QueryBindShapeMode;
  fixedBindCount?: number | null;
  perKeyBindWidth?: number | null;
  batchSizes?: readonly number[] | null;
}

const site = (options: SiteOptions = {}) => ({
  functionIdentity: options.functionIdentity ?? 'fn-1',
  siteIdentity: options.siteIdentity ?? 'query-1',
  functionName: options.functionName ?? 'loadItems',
  file: options.file ?? 'src/items.ts',
  line: options.line ?? 12,
  queryTemplateIdentity: options.queryTemplateIdentity ?? 'tpl-select-items',
  multiplicity: options.multiplicity ?? 'repeated',
  bindingMode: options.bindingMode ?? 'expanded-list',
  fixedBindCount: options.fixedBindCount === undefined ? 1 : options.fixedBindCount,
  perKeyBindWidth: options.perKeyBindWidth === undefined ? 1 : options.perKeyBindWidth,
  batchSizes: options.batchSizes === undefined ? [4, 4, 4] : options.batchSizes,
});

const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });

const compare = (before: unknown, after: unknown) =>
  compareLoopQueryBindShapeCounts({
    before: before as never,
    after: after as never,
  });

describe('loop query bind shape count', () => {
  it('flags increased distinct shapes for equal totals and equal call counts', () => {
    const result = compare(
      snapshot(
        site({
          line: 12,
          fixedBindCount: 2,
          perKeyBindWidth: 3,
          batchSizes: [4, 4, 4],
        }),
      ),
      snapshot(
        site({
          line: 24,
          fixedBindCount: 2,
          perKeyBindWidth: 3,
          batchSizes: [5, 5, 2],
        }),
      ),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'bind-shape-count-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          queryTemplateIdentity: 'tpl-select-items',
          bindingMode: 'expanded-list',
          before: {
            file: 'src/items.ts',
            line: 12,
            queryTemplateIdentity: 'tpl-select-items',
            bindingMode: 'expanded-list',
            fixedBindCount: 2,
            perKeyBindWidth: 3,
            totalKeys: 12,
            executedCalls: 3,
            skippedEmptyBatches: 0,
            distinctShapeCount: 1,
            shapes: [{ bindCount: 14, executions: 3 }],
          },
          after: {
            file: 'src/items.ts',
            line: 24,
            queryTemplateIdentity: 'tpl-select-items',
            bindingMode: 'expanded-list',
            fixedBindCount: 2,
            perKeyBindWidth: 3,
            totalKeys: 12,
            executedCalls: 3,
            skippedEmptyBatches: 0,
            distinctShapeCount: 2,
            shapes: [
              { bindCount: 8, executions: 1 },
              { bindCount: 17, executions: 2 },
            ],
          },
          additionalShapes: 1,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('tracks uneven tail sizes with sorted frequencies and excludes skipped empty batches', () => {
    const result = compare(
      snapshot(
        site({
          fixedBindCount: 1,
          perKeyBindWidth: 2,
          batchSizes: [0, 5, 0, 5, 0],
        }),
      ),
      snapshot(
        site({
          fixedBindCount: 1,
          perKeyBindWidth: 2,
          batchSizes: [3, 3, 3, 1, 0],
        }),
      ),
    );

    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'bind-shape-count-increased',
          before: {
            totalKeys: 10,
            executedCalls: 2,
            skippedEmptyBatches: 3,
            distinctShapeCount: 1,
            shapes: [{ bindCount: 11, executions: 2 }],
          },
          after: {
            totalKeys: 10,
            executedCalls: 4,
            skippedEmptyBatches: 1,
            distinctShapeCount: 2,
            shapes: [
              { bindCount: 3, executions: 1 },
              { bindCount: 7, executions: 3 },
            ],
          },
          additionalShapes: 1,
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const emptyWork = compare(
      snapshot(site({ batchSizes: [0, 0] })),
      snapshot(site({ batchSizes: [] })),
    );
    expect(emptyWork).toEqual({
      validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('treats reordered batches and equal-shape splits as unchanged', () => {
    const reordered = compare(
      snapshot(site({ batchSizes: [4, 2, 4] })),
      snapshot(site({ batchSizes: [2, 4, 4] })),
    );
    expect(reordered).toEqual({
      validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    const moreCallsSameShape = compare(
      snapshot(site({ batchSizes: [4, 4] })),
      snapshot(site({ batchSizes: [2, 2, 2, 2] })),
    );
    expect(moreCallsSameShape).toEqual({
      validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('keeps fixed-shape array bindings separate from expanded lists', () => {
    const fixedBoth = compare(
      snapshot(
        site({
          siteIdentity: 'fixed-q',
          bindingMode: 'fixed-array',
          fixedBindCount: 2,
          perKeyBindWidth: null,
          batchSizes: [5, 3, 1],
        }),
        site({
          siteIdentity: 'expanded-q',
          bindingMode: 'expanded-list',
          fixedBindCount: 1,
          perKeyBindWidth: 1,
          batchSizes: [4, 4],
        }),
      ),
      snapshot(
        site({
          siteIdentity: 'fixed-q',
          bindingMode: 'fixed-array',
          fixedBindCount: 2,
          perKeyBindWidth: 0,
          batchSizes: [7, 2, 0],
        }),
        site({
          siteIdentity: 'expanded-q',
          bindingMode: 'expanded-list',
          fixedBindCount: 1,
          perKeyBindWidth: 1,
          batchSizes: [5, 3],
        }),
      ),
    );

    expect(fixedBoth).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'bind-shape-count-increased',
          siteIdentity: 'expanded-q',
          bindingMode: 'expanded-list',
          before: { distinctShapeCount: 1 },
          after: { distinctShapeCount: 2 },
          additionalShapes: 1,
        },
      ],
    });

    const crossMode = compare(
      snapshot(
        site({
          bindingMode: 'fixed-array',
          fixedBindCount: 2,
          perKeyBindWidth: null,
          batchSizes: [4, 4],
        }),
      ),
      snapshot(
        site({
          bindingMode: 'expanded-list',
          fixedBindCount: 1,
          perKeyBindWidth: 1,
          batchSizes: [5, 3],
        }),
      ),
    );
    expect(crossMode).toEqual({
      validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('produces deterministic diagnostics sorted by identity and skips unmatched templates or sites', () => {
    const result = compare(
      snapshot(
        site({ functionIdentity: 'fn-b', siteIdentity: 'q-1', batchSizes: [4, 4] }),
        site({ functionIdentity: 'fn-a', siteIdentity: 'q-2', batchSizes: [4, 4] }),
        site({
          functionIdentity: 'fn-c',
          siteIdentity: 'q-tpl',
          queryTemplateIdentity: 'tpl-old',
          batchSizes: [4, 4],
        }),
        site({
          functionIdentity: 'fn-d',
          siteIdentity: 'q-single',
          multiplicity: 'single',
          batchSizes: [4, 4],
        }),
      ),
      snapshot(
        site({ functionIdentity: 'fn-b', siteIdentity: 'q-1', batchSizes: [5, 3] }),
        site({ functionIdentity: 'fn-a', siteIdentity: 'q-2', batchSizes: [6, 2] }),
        site({
          functionIdentity: 'fn-c',
          siteIdentity: 'q-tpl',
          queryTemplateIdentity: 'tpl-new',
          batchSizes: [5, 3],
        }),
        site({
          functionIdentity: 'fn-d',
          siteIdentity: 'q-single',
          multiplicity: 'repeated',
          batchSizes: [5, 3],
        }),
      ),
    );

    expect(result.status).toBe('complete');
    expect(
      result.diagnostics.map((d) =>
        d.code === 'bind-shape-count-increased'
          ? `${d.functionIdentity}:${d.siteIdentity}`
          : d.code,
      ),
    ).toEqual(['fn-a:q-2', 'fn-b:q-1']);
  });

  it('marks incomplete snapshots, unknown parameters, and mismatched workloads inconclusive', () => {
    const incomplete = compare({ complete: false, sites: [site()] }, snapshot(site()));
    expect(incomplete).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });

    for (const override of [
      { bindingMode: 'unknown' as const },
      { fixedBindCount: null },
      { perKeyBindWidth: null },
      { batchSizes: null },
    ]) {
      const result = compare(snapshot(site(override)), snapshot(site()));
      expect(result).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }

    const mismatchedTotal = compare(
      snapshot(site({ batchSizes: [4, 4] })),
      snapshot(site({ batchSizes: [5, 5] })),
    );
    expect(mismatchedTotal).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('checks safe arithmetic without overflowing near MAX_SAFE_INTEGER', () => {
    const halfMax = Math.floor(Number.MAX_SAFE_INTEGER / 2);
    const exactSafe = compare(
      snapshot(
        site({
          fixedBindCount: 1,
          perKeyBindWidth: 2,
          batchSizes: [halfMax],
        }),
      ),
      snapshot(
        site({
          fixedBindCount: 1,
          perKeyBindWidth: 2,
          batchSizes: [halfMax],
        }),
      ),
    );
    expect(exactSafe).toEqual({
      validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    // fixedBindCount + batchSize * perKeyBindWidth > MAX_SAFE_INTEGER
    expect(() =>
      compare(
        snapshot(site({ fixedBindCount: 2, perKeyBindWidth: 2, batchSizes: [halfMax] })),
        snapshot(site({ fixedBindCount: 2, perKeyBindWidth: 2, batchSizes: [halfMax] })),
      ),
    ).toThrow();

    // batchSize * perKeyBindWidth > MAX_SAFE_INTEGER
    expect(() =>
      compare(
        snapshot(site({ fixedBindCount: 0, perKeyBindWidth: 2, batchSizes: [halfMax + 1] })),
        snapshot(site({ fixedBindCount: 0, perKeyBindWidth: 2, batchSizes: [halfMax + 1] })),
      ),
    ).toThrow();

    // totalKeys sum > MAX_SAFE_INTEGER
    expect(() =>
      compare(
        snapshot(site({ batchSizes: [Number.MAX_SAFE_INTEGER, 1] })),
        snapshot(site({ batchSizes: [Number.MAX_SAFE_INTEGER, 1] })),
      ),
    ).toThrow();
  });

  it('rejects invalid counts, identities, paths, duplicates, and oversized batch lists', () => {
    const oversizedBatches = new Array<number>(100_001).fill(1);
    expect(() =>
      compare(snapshot(site({ batchSizes: oversizedBatches })), snapshot(site())),
    ).toThrow();

    expect(() => compare(snapshot(site({ fixedBindCount: -1 })), snapshot(site()))).toThrow();
    expect(() =>
      compare(snapshot(site({ fixedBindCount: Number.MAX_SAFE_INTEGER + 1 })), snapshot(site())),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site({ bindingMode: 'expanded-list', perKeyBindWidth: 0 })),
        snapshot(site()),
      ),
    ).toThrow();
    expect(() => compare(snapshot(site({ perKeyBindWidth: -1 })), snapshot(site()))).toThrow();
    expect(() => compare(snapshot(site({ batchSizes: [-1] })), snapshot(site()))).toThrow();
    expect(() => compare(snapshot(site({ batchSizes: [1.5] })), snapshot(site()))).toThrow();
    expect(() =>
      compare(snapshot(site({ queryTemplateIdentity: '  tpl ' })), snapshot(site())),
    ).toThrow();
    expect(() => compare(snapshot(site({ file: '../escape.ts' })), snapshot(site()))).toThrow();
    expect(() => compare(snapshot(site(), site()), snapshot(site()))).toThrow();
    expect(() =>
      compare(
        snapshot(
          site({ siteIdentity: 'q-1', functionName: 'loadA' }),
          site({ siteIdentity: 'q-2', functionName: 'loadB' }),
        ),
        snapshot(site()),
      ),
    ).toThrow();
  });
});
