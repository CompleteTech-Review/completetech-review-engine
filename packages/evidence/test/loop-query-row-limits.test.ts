import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_ROW_LIMITS_VERSION,
  compareLoopQueryRowLimits,
  type NormalizedRowLimit,
} from '../src/loop-query-row-limits.js';

type Multiplicity = 'unknown' | 'single' | 'repeated';

const finite = (maxRows: number): NormalizedRowLimit => ({ kind: 'finite', maxRows });
const unbounded: NormalizedRowLimit = { kind: 'unbounded' };
const unknown: NormalizedRowLimit = { kind: 'unknown' };

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  file: string,
  line: number,
  multiplicity: Multiplicity,
  effectiveLimit: NormalizedRowLimit,
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  effectiveLimit,
});

const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryRowLimits({ before: before as never, after: after as never });

describe('loop query row limits', () => {
  it('flags a finite repeated read becoming explicitly unbounded', () => {
    const result = compare(
      snapshot(site('fn-1', 'read-1', 'loadItems', 'src/items.ts', 12, 'repeated', finite(50))),
      snapshot(site('fn-1', 'read-1', 'loadItems', 'src/items.ts', 18, 'repeated', unbounded)),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_ROW_LIMITS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'row-limit-removed',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
          functionName: 'loadItems',
          before: {
            file: 'src/items.ts',
            line: 12,
            multiplicity: 'repeated',
            effectiveLimit: { kind: 'finite', maxRows: 50 },
          },
          after: {
            file: 'src/items.ts',
            line: 18,
            multiplicity: 'repeated',
            effectiveLimit: { kind: 'unbounded' },
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports increased finite caps separately from removed limits', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'removed', 'loadOrders', 'src/orders.ts', 10, 'repeated', finite(25)),
        site('fn-2', 'raised', 'loadUsers', 'src/users.ts', 30, 'repeated', finite(100)),
      ),
      snapshot(
        site('fn-1', 'removed', 'loadOrders', 'src/orders.ts', 10, 'repeated', unbounded),
        site('fn-2', 'raised', 'loadUsers', 'src/users.ts', 32, 'repeated', finite(500)),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'row-limit-removed',
        functionIdentity: 'fn-1',
        siteIdentity: 'removed',
        functionName: 'loadOrders',
        before: {
          file: 'src/orders.ts',
          line: 10,
          multiplicity: 'repeated',
          effectiveLimit: { kind: 'finite', maxRows: 25 },
        },
        after: {
          file: 'src/orders.ts',
          line: 10,
          multiplicity: 'repeated',
          effectiveLimit: { kind: 'unbounded' },
        },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'row-limit-increased',
        functionIdentity: 'fn-2',
        siteIdentity: 'raised',
        functionName: 'loadUsers',
        before: {
          file: 'src/users.ts',
          line: 30,
          multiplicity: 'repeated',
          effectiveLimit: { kind: 'finite', maxRows: 100 },
        },
        after: {
          file: 'src/users.ts',
          line: 32,
          multiplicity: 'repeated',
          effectiveLimit: { kind: 'finite', maxRows: 500 },
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('tracks stable identities across moved files and lines', () => {
    const result = compare(
      snapshot(
        site(
          'fn-load',
          'list-query',
          'loadBatch',
          'src/legacy/batch.ts',
          9,
          'repeated',
          finite(20),
        ),
      ),
      snapshot(
        site('fn-load', 'list-query', 'loadBatch', 'src/perf/batch.ts', 44, 'repeated', unbounded),
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'row-limit-removed',
        functionIdentity: 'fn-load',
        siteIdentity: 'list-query',
        functionName: 'loadBatch',
        before: {
          file: 'src/legacy/batch.ts',
          line: 9,
          multiplicity: 'repeated',
          effectiveLimit: { kind: 'finite', maxRows: 20 },
        },
        after: {
          file: 'src/perf/batch.ts',
          line: 44,
          multiplicity: 'repeated',
          effectiveLimit: { kind: 'unbounded' },
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps identical site names distinct across different functions', () => {
    const result = compare(
      snapshot(
        site('fn-a', 'fetch-all', 'load', 'src/a.ts', 5, 'repeated', finite(10)),
        site('fn-b', 'fetch-all', 'load', 'src/b.ts', 8, 'repeated', finite(10)),
      ),
      snapshot(
        site('fn-a', 'fetch-all', 'load', 'src/a.ts', 5, 'repeated', finite(10)),
        site('fn-b', 'fetch-all', 'load', 'src/b.ts', 8, 'repeated', unbounded),
      ),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'row-limit-removed',
      functionIdentity: 'fn-b',
      siteIdentity: 'fetch-all',
    });
  });

  it('does not collide function and site identity boundaries', () => {
    const result = compare(
      snapshot(
        site('a', 'bc', 'fnA', 'src/a.ts', 1, 'repeated', finite(10)),
        site('ab', 'c', 'fnAB', 'src/ab.ts', 1, 'repeated', finite(10)),
      ),
      snapshot(
        site('a', 'bc', 'fnA', 'src/a.ts', 1, 'repeated', finite(10)),
        site('ab', 'c', 'fnAB', 'src/ab.ts', 1, 'repeated', finite(20)),
      ),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'row-limit-increased',
      functionIdentity: 'ab',
      siteIdentity: 'c',
    });
  });

  it('ignores single reads and reads that are no longer repeated', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'single-read', 'loadOne', 'src/one.ts', 4, 'single', finite(1)),
        site('fn-2', 'de-looped', 'loadTwo', 'src/two.ts', 12, 'repeated', finite(10)),
      ),
      snapshot(
        site('fn-1', 'single-read', 'loadOne', 'src/one.ts', 4, 'single', unbounded),
        site('fn-2', 'de-looped', 'loadTwo', 'src/two.ts', 12, 'single', unbounded),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores unchanged and decreased finite caps', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'same', 'loadA', 'src/a.ts', 10, 'repeated', finite(50)),
        site('fn-2', 'smaller', 'loadB', 'src/b.ts', 10, 'repeated', finite(50)),
      ),
      snapshot(
        site('fn-1', 'same', 'loadA', 'src/a.ts', 10, 'repeated', finite(50)),
        site('fn-2', 'smaller', 'loadB', 'src/b.ts', 10, 'repeated', finite(25)),
      ),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('keeps dynamic, unresolved, or unknown multiplicity values inconclusive-free', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'dyn-after', 'loadA', 'src/a.ts', 10, 'repeated', finite(50)),
        site('fn-2', 'dyn-before', 'loadB', 'src/b.ts', 10, 'repeated', unknown),
        site('fn-3', 'unk-mult', 'loadC', 'src/c.ts', 10, 'repeated', finite(50)),
      ),
      snapshot(
        site('fn-1', 'dyn-after', 'loadA', 'src/a.ts', 10, 'repeated', unknown),
        site('fn-2', 'dyn-before', 'loadB', 'src/b.ts', 10, 'repeated', unbounded),
        site('fn-3', 'unk-mult', 'loadC', 'src/c.ts', 10, 'unknown', unbounded),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('flags a site that became repeated and lost its finite limit', () => {
    const result = compare(
      snapshot(site('fn-1', 'q', 'load', 'src/a.ts', 3, 'single', finite(10))),
      snapshot(site('fn-1', 'q', 'load', 'src/a.ts', 7, 'repeated', unbounded)),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'row-limit-removed',
        functionIdentity: 'fn-1',
        siteIdentity: 'q',
        functionName: 'load',
        before: {
          file: 'src/a.ts',
          line: 3,
          multiplicity: 'single',
          effectiveLimit: { kind: 'finite', maxRows: 10 },
        },
        after: {
          file: 'src/a.ts',
          line: 7,
          multiplicity: 'repeated',
          effectiveLimit: { kind: 'unbounded' },
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for incomplete before or after inventories', () => {
    const s = site('fn-1', 'q', 'load', 'src/a.ts', 1, 'repeated', finite(10));
    expect(
      compare({ complete: false, sites: [s] }, snapshot({ ...s, effectiveLimit: unbounded })),
    ).toEqual({
      validatorVersion: LOOP_QUERY_ROW_LIMITS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(
      compare(snapshot(s), {
        complete: false,
        sites: [{ ...s, effectiveLimit: unbounded }],
      }),
    ).toEqual({
      validatorVersion: LOOP_QUERY_ROW_LIMITS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('rejects unsafe integers, non-positive limits, and malformed limit records', () => {
    const base = (effectiveLimit: unknown) =>
      snapshot(site('fn-1', 'q', 'load', 'src/a.ts', 1, 'repeated', effectiveLimit as never));

    expect(() => compare(base(finite(Number.MAX_SAFE_INTEGER + 1)), base(unbounded))).toThrow();
    expect(() => compare(base(finite(0)), base(unbounded))).toThrow();
    expect(() => compare(base(finite(-5)), base(unbounded))).toThrow();
    expect(() => compare(base(finite(1.5)), base(unbounded))).toThrow();
    expect(() => compare(base(finite(Number.NaN)), base(unbounded))).toThrow();
    expect(() => compare(base(finite(Number.POSITIVE_INFINITY)), base(unbounded))).toThrow();
    expect(() => compare(base({ kind: 'unbounded', maxRows: 10 }), base(unbounded))).toThrow();
    expect(() => compare(base({ kind: 'unknown', maxRows: 10 }), base(unbounded))).toThrow();
    expect(() => compare(base({ kind: 'dynamic' }), base(unbounded))).toThrow();
    expect(() => compare(base(null), base(unbounded))).toThrow();
  });

  it('rejects duplicate sites, contradictory function names, unsafe paths, and oversized inventories', () => {
    const duplicate = site('fn-1', 'q', 'load', 'src/a.ts', 1, 'repeated', finite(10));
    expect(() =>
      compare(
        snapshot(duplicate),
        snapshot(duplicate, { ...duplicate, effectiveLimit: unbounded }),
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'q1', 'loadA', 'src/a.ts', 1, 'repeated', finite(10)),
          site('fn-1', 'q2', 'loadB', 'src/a.ts', 2, 'repeated', finite(10)),
        ),
        snapshot(),
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(),
        snapshot(site('fn-1', 'q', 'load', '../secret.ts', 1, 'repeated', finite(10))),
      ),
    ).toThrow();
    expect(() =>
      compare(snapshot(), {
        complete: true,
        sites: Array.from({ length: 10_001 }, (_, i) =>
          site(`fn-${i}`, 'q', 'load', 'src/a.ts', 1, 'repeated', finite(10)),
        ),
      }),
    ).toThrow();
  });

  it('keeps outputs free of SQL or runtime estimates and stays model_inferred', () => {
    const beforeSite = {
      ...site('fn-1', 'q', 'load', 'src/a.ts', 1, 'repeated', finite(10)),
      sql: 'SELECT * FROM items LIMIT 10',
    };
    const afterSite = {
      ...site('fn-1', 'q', 'load', 'src/a.ts', 2, 'repeated', unbounded),
      sql: 'SELECT * FROM items',
    };

    const result = compare(snapshot(beforeSite), snapshot(afterSite));
    expect(result.evidenceLevel).toBe('model_inferred');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SELECT');
    expect(serialized).not.toContain('duration');
    expect(serialized).not.toContain('latency');
  });
});
