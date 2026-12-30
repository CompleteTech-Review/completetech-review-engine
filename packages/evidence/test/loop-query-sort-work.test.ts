import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_SORT_WORK_VERSION,
  compareLoopQuerySortWork,
  type OrderedAccessPathSupport,
  type ReadSiteMultiplicity,
  type RequestedOrdering,
  type SortKey,
} from '../src/loop-query-sort-work.js';

const unordered: RequestedOrdering = { kind: 'none' };
const unknownOrdering: RequestedOrdering = { kind: 'unknown' };
const ordered = (...keys: SortKey[]): RequestedOrdering => ({ kind: 'ordered', keys });

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  file: string,
  line: number,
  multiplicity: ReadSiteMultiplicity,
  ordering: RequestedOrdering,
  orderedAccessPath: OrderedAccessPathSupport,
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  ordering,
  orderedAccessPath,
});

const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQuerySortWork({ before: before as never, after: after as never });

describe('loop query sort work', () => {
  it('flags a repeated read that acquires an unsupported sort', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'read-1', 'loadItems', 'src/items.ts', 12, 'repeated', unordered, 'supported'),
      ),
      snapshot(
        site(
          'fn-1',
          'read-1',
          'loadItems',
          'src/items.ts',
          19,
          'repeated',
          ordered({ field: 'created_at', direction: 'desc' }),
          'unsupported',
        ),
      ),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_SORT_WORK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      truncated: false,
      diagnostics: [
        {
          code: 'unsupported-sort-introduced',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
          functionName: 'loadItems',
          before: {
            file: 'src/items.ts',
            line: 12,
            multiplicity: 'repeated',
            ordering: { kind: 'none' },
            orderedAccessPath: 'supported',
          },
          after: {
            file: 'src/items.ts',
            line: 19,
            multiplicity: 'repeated',
            ordering: {
              kind: 'ordered',
              keys: [{ field: 'created_at', direction: 'desc' }],
            },
            orderedAccessPath: 'unsupported',
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('flags reversed sort direction when caller marks the new path unsupported', () => {
    const result = compare(
      snapshot(
        site(
          'fn-orders',
          'recent-orders',
          'loadOrders',
          'src/orders.ts',
          14,
          'repeated',
          ordered({ field: 'created_at', direction: 'asc' }),
          'supported',
        ),
      ),
      snapshot(
        site(
          'fn-orders',
          'recent-orders',
          'loadOrders',
          'src/orders.ts',
          16,
          'repeated',
          ordered({ field: 'created_at', direction: 'desc' }),
          'unsupported',
        ),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-sort-introduced',
        functionIdentity: 'fn-orders',
        siteIdentity: 'recent-orders',
        functionName: 'loadOrders',
        before: {
          file: 'src/orders.ts',
          line: 14,
          multiplicity: 'repeated',
          ordering: { kind: 'ordered', keys: [{ field: 'created_at', direction: 'asc' }] },
          orderedAccessPath: 'supported',
        },
        after: {
          file: 'src/orders.ts',
          line: 16,
          multiplicity: 'repeated',
          ordering: { kind: 'ordered', keys: [{ field: 'created_at', direction: 'desc' }] },
          orderedAccessPath: 'unsupported',
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('flags changed compound key order when caller marks the new path unsupported', () => {
    const result = compare(
      snapshot(
        site(
          'fn-events',
          'tenant-feed',
          'loadEvents',
          'src/events.ts',
          22,
          'repeated',
          ordered(
            { field: 'tenant_id', direction: 'asc' },
            { field: 'created_at', direction: 'desc' },
          ),
          'supported',
        ),
      ),
      snapshot(
        site(
          'fn-events',
          'tenant-feed',
          'loadEvents',
          'src/events.ts',
          25,
          'repeated',
          ordered(
            { field: 'created_at', direction: 'desc' },
            { field: 'tenant_id', direction: 'asc' },
          ),
          'unsupported',
        ),
      ),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toEqual({
      code: 'unsupported-sort-introduced',
      functionIdentity: 'fn-events',
      siteIdentity: 'tenant-feed',
      functionName: 'loadEvents',
      before: {
        file: 'src/events.ts',
        line: 22,
        multiplicity: 'repeated',
        ordering: {
          kind: 'ordered',
          keys: [
            { field: 'tenant_id', direction: 'asc' },
            { field: 'created_at', direction: 'desc' },
          ],
        },
        orderedAccessPath: 'supported',
      },
      after: {
        file: 'src/events.ts',
        line: 25,
        multiplicity: 'repeated',
        ordering: {
          kind: 'ordered',
          keys: [
            { field: 'created_at', direction: 'desc' },
            { field: 'tenant_id', direction: 'asc' },
          ],
        },
        orderedAccessPath: 'unsupported',
      },
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes existing unsupported sorts, single reads, and supported ordering', () => {
    const sort = ordered({ field: 'created_at', direction: 'desc' });
    const result = compare(
      snapshot(
        site('fn-1', 'existing', 'loadA', 'src/a.ts', 10, 'repeated', sort, 'unsupported'),
        site('fn-2', 'single', 'loadB', 'src/b.ts', 10, 'single', unordered, 'supported'),
        site('fn-3', 'de-looped', 'loadC', 'src/c.ts', 10, 'repeated', unordered, 'supported'),
        site('fn-4', 'supported', 'loadD', 'src/d.ts', 10, 'repeated', unordered, 'supported'),
        site('fn-5', 'still-none', 'loadE', 'src/e.ts', 10, 'repeated', unordered, 'unsupported'),
      ),
      snapshot(
        site('fn-1', 'existing', 'loadA', 'src/a.ts', 12, 'repeated', sort, 'unsupported'),
        site('fn-2', 'single', 'loadB', 'src/b.ts', 12, 'single', sort, 'unsupported'),
        site('fn-3', 'de-looped', 'loadC', 'src/c.ts', 12, 'single', sort, 'unsupported'),
        site('fn-4', 'supported', 'loadD', 'src/d.ts', 12, 'repeated', sort, 'supported'),
        site('fn-5', 'still-none', 'loadE', 'src/e.ts', 12, 'repeated', unordered, 'unsupported'),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports unavailable planner evidence separately from unsupported sorts', () => {
    const sort = ordered({ field: 'updated_at', direction: 'desc' });
    const result = compare(
      snapshot(
        site('fn-1', 'after-unavail', 'loadA', 'src/a.ts', 5, 'repeated', sort, 'supported'),
        site('fn-2', 'before-unavail', 'loadB', 'src/b.ts', 8, 'repeated', sort, 'unavailable'),
        site(
          'fn-3',
          'before-unk-ord',
          'loadC',
          'src/c.ts',
          9,
          'repeated',
          unknownOrdering,
          'supported',
        ),
        site('fn-4', 'before-unk-mult', 'loadD', 'src/d.ts', 11, 'unknown', sort, 'unsupported'),
      ),
      snapshot(
        site('fn-1', 'after-unavail', 'loadA', 'src/a.ts', 6, 'repeated', sort, 'unavailable'),
        site('fn-2', 'before-unavail', 'loadB', 'src/b.ts', 10, 'repeated', sort, 'unsupported'),
        site('fn-3', 'before-unk-ord', 'loadC', 'src/c.ts', 12, 'repeated', sort, 'unsupported'),
        site('fn-4', 'before-unk-mult', 'loadD', 'src/d.ts', 15, 'repeated', sort, 'unsupported'),
      ),
    );

    expect(result.status).toBe('complete');
    expect(
      result.diagnostics.map((d) => (d.code === 'inconclusive' ? d.code : d.functionIdentity)),
    ).toEqual(['fn-1', 'fn-2', 'fn-3', 'fn-4']);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.code).toBe('ordering-evidence-unavailable');
    }
  });

  it('flags a site that became repeated with an unsupported sort', () => {
    const sort = ordered({ field: 'id', direction: 'asc' });
    const result = compare(
      snapshot(site('fn-1', 'q', 'load', 'src/a.ts', 4, 'single', sort, 'unsupported')),
      snapshot(site('fn-1', 'q', 'load', 'src/a.ts', 9, 'repeated', sort, 'unsupported')),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'unsupported-sort-introduced',
      functionIdentity: 'fn-1',
      siteIdentity: 'q',
      before: { line: 4, multiplicity: 'single' },
      after: { line: 9, multiplicity: 'repeated' },
    });
  });

  it('tracks stable identities across moved files and prevents boundary collisions', () => {
    const sort = ordered({ field: 'created_at', direction: 'asc' });
    const result = compare(
      snapshot(
        site('a', 'bc', 'fnA', 'src/legacy/a.ts', 1, 'repeated', sort, 'supported'),
        site('ab', 'c', 'fnAB', 'src/legacy/ab.ts', 2, 'repeated', sort, 'supported'),
      ),
      snapshot(
        site('a', 'bc', 'fnA', 'src/perf/a.ts', 20, 'repeated', sort, 'supported'),
        site('ab', 'c', 'fnAB', 'src/perf/ab.ts', 30, 'repeated', sort, 'unsupported'),
      ),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'unsupported-sort-introduced',
      functionIdentity: 'ab',
      siteIdentity: 'c',
      before: { file: 'src/legacy/ab.ts', line: 2 },
      after: { file: 'src/perf/ab.ts', line: 30 },
    });
  });

  it('returns deterministic results regardless of input order', () => {
    const sort = ordered({ field: 'created_at', direction: 'desc' });
    const s1Before = site('fn-1', 'q-1', 'loadA', 'src/a.ts', 1, 'repeated', sort, 'supported');
    const s2Before = site('fn-2', 'q-2', 'loadB', 'src/b.ts', 2, 'repeated', sort, 'supported');
    const s3Before = site('fn-3', 'q-3', 'loadC', 'src/c.ts', 3, 'repeated', sort, 'supported');

    const s1After = site('fn-1', 'q-1', 'loadA', 'src/a.ts', 10, 'repeated', sort, 'unsupported');
    const s2After = site('fn-2', 'q-2', 'loadB', 'src/b.ts', 20, 'repeated', sort, 'unavailable');
    const s3After = site('fn-3', 'q-3', 'loadC', 'src/c.ts', 30, 'repeated', sort, 'unsupported');

    const first = compare(
      snapshot(s1Before, s2Before, s3Before),
      snapshot(s1After, s2After, s3After),
    );
    const second = compare(
      snapshot(s3Before, s1Before, s2Before),
      snapshot(s2After, s3After, s1After),
    );

    expect(second).toEqual(first);
    expect(
      first.diagnostics.map((d) => (d.code === 'inconclusive' ? d.code : d.functionIdentity)),
    ).toEqual(['fn-1', 'fn-2', 'fn-3']);
  });

  it('returns inconclusive for incomplete before or after inventories', () => {
    const s = site(
      'fn-1',
      'q',
      'load',
      'src/a.ts',
      1,
      'repeated',
      ordered({ field: 'id', direction: 'asc' }),
      'supported',
    );
    const expected = {
      validatorVersion: LOOP_QUERY_SORT_WORK_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      truncated: false,
      diagnostics: [{ code: 'inconclusive' }],
    };

    expect(
      compare(
        { complete: false, sites: [s] },
        snapshot({ ...s, orderedAccessPath: 'unsupported' }),
      ),
    ).toEqual(expected);
    expect(
      compare(snapshot(s), {
        complete: false,
        sites: [{ ...s, orderedAccessPath: 'unsupported' }],
      }),
    ).toEqual(expected);
  });

  it('rejects duplicate sites, contradictory function names, unsafe paths, and invalid orderings', () => {
    const sort = ordered({ field: 'id', direction: 'asc' });
    const duplicate = site('fn-1', 'q', 'load', 'src/a.ts', 1, 'repeated', sort, 'supported');

    expect(() =>
      compare(
        snapshot(duplicate),
        snapshot(duplicate, { ...duplicate, orderedAccessPath: 'unsupported' }),
      ),
    ).toThrow(/duplicate/);

    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'q1', 'loadA', 'src/a.ts', 1, 'repeated', sort, 'supported'),
          site('fn-1', 'q2', 'loadB', 'src/a.ts', 2, 'repeated', sort, 'supported'),
        ),
        snapshot(),
      ),
    ).toThrow(/contradictory/);

    expect(() =>
      compare(
        snapshot(),
        snapshot(site('fn-1', 'q', 'load', '../secret.ts', 1, 'repeated', sort, 'supported')),
      ),
    ).toThrow();

    expect(() =>
      compare(
        snapshot(
          site(
            'fn-1',
            'q',
            'load',
            'src/a.ts',
            1,
            'repeated',
            { kind: 'ordered', keys: [] },
            'supported',
          ),
        ),
        snapshot(),
      ),
    ).toThrow();

    expect(() =>
      compare(
        snapshot(
          site(
            'fn-1',
            'q',
            'load',
            'src/a.ts',
            1,
            'repeated',
            ordered({ field: 'id', direction: 'asc' }, { field: 'id', direction: 'desc' }),
            'supported',
          ),
        ),
        snapshot(),
      ),
    ).toThrow(/duplicate field/);

    expect(() =>
      compare(
        snapshot(
          site(
            'fn-1',
            'q',
            'load',
            'src/a.ts',
            1,
            'repeated',
            ordered(
              ...Array.from({ length: 17 }, (_, i) => ({
                field: `col_${i}`,
                direction: 'asc' as const,
              })),
            ),
            'supported',
          ),
        ),
        snapshot(),
      ),
    ).toThrow();

    expect(() =>
      compare(
        snapshot(
          site(
            'fn-1',
            'q',
            'load',
            'src/a.ts',
            1,
            'repeated',
            { kind: 'none', keys: [] } as never,
            'supported',
          ),
        ),
        snapshot(),
      ),
    ).toThrow();
  });

  it('rejects oversized input inventories above 10,000 sites', () => {
    const sort = ordered({ field: 'id', direction: 'asc' });
    expect(() =>
      compare(snapshot(), {
        complete: true,
        sites: Array.from({ length: 10_001 }, (_, i) =>
          site(`fn-${i}`, 'q', 'load', 'src/a.ts', 1, 'repeated', sort, 'supported'),
        ),
      }),
    ).toThrow(/oversized/);
  });

  it('bounds output diagnostics deterministically when many sites regress', () => {
    const sort = ordered({ field: 'id', direction: 'asc' });
    const count = 1_050;
    const beforeSites = Array.from({ length: count }, (_, i) =>
      site(
        `fn-${String(i).padStart(4, '0')}`,
        'q',
        'load',
        'src/a.ts',
        i + 1,
        'repeated',
        sort,
        'supported',
      ),
    );
    const afterSites = beforeSites.map((entry) => ({
      ...entry,
      orderedAccessPath: 'unsupported' as const,
    }));

    const result = compare(snapshot(...beforeSites), snapshot(...afterSites));
    expect(result.status).toBe('complete');
    expect(result.truncated).toBe(true);
    expect(result.diagnostics).toHaveLength(1_000);
    expect(result.diagnostics[0]).toMatchObject({ functionIdentity: 'fn-0000' });
    expect(result.diagnostics[999]).toMatchObject({ functionIdentity: 'fn-0999' });
  });

  it('keeps outputs free of SQL or elapsed time estimates and stays model_inferred', () => {
    const sort = ordered({ field: 'created_at', direction: 'desc' });
    const beforeSite = {
      ...site('fn-1', 'q', 'load', 'src/a.ts', 1, 'repeated', unordered, 'supported'),
      sql: 'SELECT * FROM events',
    };
    const afterSite = {
      ...site('fn-1', 'q', 'load', 'src/a.ts', 2, 'repeated', sort, 'unsupported'),
      sql: 'SELECT * FROM events ORDER BY created_at DESC',
    };

    const result = compare(snapshot(beforeSite), snapshot(afterSite));
    expect(result.evidenceLevel).toBe('model_inferred');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SELECT');
    expect(serialized).not.toContain('ORDER BY');
    expect(serialized).not.toContain('elapsed');
    expect(serialized).not.toContain('duration');
    expect(serialized).not.toContain('latency');
  });
});
