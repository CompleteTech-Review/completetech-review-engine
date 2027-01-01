import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryUnusedFetches,
  type LoopQueryUnusedFetchesSite,
} from '../src/loop-query-unused-fetches.js';

const id = { columnIdentity: 'account.id', alias: 'key', widthBytes: 8 };
const name = { columnIdentity: 'account.name', alias: 'label', widthBytes: 20 };
const consumer = (consumerIdentity: string, ...reads: string[]) => ({
  consumerIdentity,
  complete: true,
  reads,
});
const render = consumer('render', id.columnIdentity);
const site = (changes: Partial<LoopQueryUnusedFetchesSite> = {}): LoopQueryUnusedFetchesSite => ({
  functionIdentity: 'load',
  siteIdentity: 'accounts',
  queryIdentity: 'byGroup',
  functionName: 'loadAccounts',
  file: 'src/accounts.ts',
  line: 10,
  projectedRows: 3,
  selectedColumns: [id, name],
  consumersComplete: true,
  consumers: [consumer('render', id.columnIdentity, name.columnIdentity)],
  ...changes,
});
const snapshot = (...sites: LoopQueryUnusedFetchesSite[]) => ({ complete: true, sites });
const compare = (after: LoopQueryUnusedFetchesSite, before = site()) =>
  compareLoopQueryUnusedFetches({ before: snapshot(before), after: snapshot(after) });

describe('loop query unused fetches', () => {
  it('finds lost reads without a projection change and uses current rows at a moved site', () => {
    const moved = {
      ...site({ file: 'src/moved.ts', line: 4, projectedRows: 5, consumers: [render] }),
      sql: 'unreported query text',
      evidenceLevel: 'runtime_verified',
    };
    expect(compare(moved)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-unused-columns',
          functionIdentity: 'load',
          siteIdentity: 'accounts',
          queryIdentity: 'byGroup',
          functionName: 'loadAccounts',
          before: { file: 'src/accounts.ts', line: 10, projectedRows: 3 },
          after: { file: 'src/moved.ts', line: 4, projectedRows: 5 },
          newlyUnusedColumns: [{ columnIdentity: 'account.name', estimatedBytes: 100 }],
          redundantCells: 5,
          estimatedBytes: 100,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('unions all consumer reads and tracks stable identities through alias changes', () => {
    const after = site({
      selectedColumns: [
        { ...name, alias: 'key' },
        { ...id, alias: 'label' },
      ],
      consumers: [render, consumer('log', name.columnIdentity, id.columnIdentity)],
    });
    expect(compare(after).diagnostics).toEqual([]);
    expect(compare({ ...after, consumers: [render] }).diagnostics).toMatchObject([
      { newlyUnusedColumns: [{ columnIdentity: name.columnIdentity }] },
    ]);
  });

  it('counts new unused selections and lost reads once, excluding prior waste', () => {
    const old = { columnIdentity: 'old' };
    const before = site({ selectedColumns: [old, id, name] });
    const after = site({
      selectedColumns: [old, name, { columnIdentity: 'extra', widthBytes: 12 }, id],
      consumers: [render, consumer('log')],
    });
    expect(compare(after, before).diagnostics).toMatchObject([
      {
        newlyUnusedColumns: [
          { columnIdentity: 'account.name', estimatedBytes: 60 },
          { columnIdentity: 'extra', estimatedBytes: 36 },
        ],
        redundantCells: 6,
        estimatedBytes: 96,
      },
    ]);
    expect(compare({ ...after, projectedRows: 12 }, after).diagnostics).toEqual([]);
  });

  it('keeps known estimates without claiming a total for partially known widths', () => {
    const after = site({
      selectedColumns: [
        { ...name, widthBytes: null },
        id,
        { columnIdentity: 'blob' },
        { columnIdentity: 'empty', widthBytes: 0 },
      ],
      consumers: [],
    });
    expect(compare(after).diagnostics).toMatchObject([
      {
        redundantCells: 12,
        estimatedBytes: null,
        newlyUnusedColumns: [
          { columnIdentity: 'account.id', estimatedBytes: 24 },
          { columnIdentity: 'account.name', estimatedBytes: null },
          { columnIdentity: 'blob', estimatedBytes: null },
          { columnIdentity: 'empty', estimatedBytes: 0 },
        ],
      },
    ]);
  });

  it('suppresses zero work, removed projections and changed identities', () => {
    const unused = site({ consumers: [render] });
    for (const changes of [
      { projectedRows: 0 },
      { selectedColumns: [id] },
      { functionIdentity: 'other' },
      { siteIdentity: 'other' },
      { queryIdentity: 'other' },
    ])
      expect(compare({ ...unused, ...changes }).diagnostics).toEqual([]);
  });

  it('does not compare partial snapshots', () => {
    const before = snapshot(site());
    const after = snapshot(site({ consumers: [] }));
    for (const input of [
      { before: { ...before, complete: false }, after },
      { before, after: { ...after, complete: false } },
    ]) {
      expect(compareLoopQueryUnusedFetches(input)).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', reason: 'incomplete-snapshot' }],
      });
    }
  });

  it('cannot establish absence from incomplete consumer inventories or dynamic reads on either side', () => {
    for (const partial of [
      site({ consumersComplete: false, consumers: [] }),
      site({ consumers: [render, { ...consumer('dynamic'), complete: false }] }),
    ]) {
      for (const result of [compare(partial), compare(site({ consumers: [] }), partial)]) {
        expect(result).toMatchObject({
          status: 'inconclusive',
          evidenceLevel: 'model_inferred',
          diagnostics: [
            { code: 'inconclusive', reason: 'incomplete-consumer-reads', siteIdentity: 'accounts' },
          ],
        });
      }
    }
  });

  it('orders sites and columns deterministically and isolates incomplete sites', () => {
    const before = snapshot(site({ siteIdentity: 'z' }), site({ siteIdentity: 'a' }));
    const a = site({ siteIdentity: 'a', consumersComplete: false });
    const z = site({ siteIdentity: 'z', consumers: [consumer('b'), consumer('a')] });
    const result = compareLoopQueryUnusedFetches({ before, after: snapshot(z, a) });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'inconclusive', siteIdentity: 'a' },
        { code: 'newly-unused-columns', siteIdentity: 'z', redundantCells: 6 },
      ],
    });
    expect(
      compareLoopQueryUnusedFetches({
        before: snapshot(...before.sites.toReversed()),
        after: snapshot(a, {
          ...z,
          selectedColumns: [name, id],
          consumers: z.consumers.toReversed(),
        }),
      }),
    ).toEqual(result);
  });

  it('rejects duplicate or contradictory sites, malformed inputs and oversized inventories', () => {
    const before = snapshot(site());
    for (const after of [
      snapshot(site(), site()),
      snapshot(site(), site({ siteIdentity: 'b', functionName: 'other' })),
      { complete: true, sites: Array(10_001).fill(site()) },
      { complete: 1, sites: [] },
      null,
    ])
      expect(() => compareLoopQueryUnusedFetches({ before, after: after as never })).toThrow();
  });

  it.each([
    { functionIdentity: ' ' },
    { queryIdentity: 'a\nb' },
    { siteIdentity: 'x'.repeat(513) },
    { file: '../src/file.ts' },
    { line: 0 },
    { projectedRows: -1 },
    { projectedRows: 1.2 },
    { projectedRows: Number.MAX_SAFE_INTEGER + 1 },
    { selectedColumns: [] },
    { selectedColumns: [id, { ...id, alias: 'other' }] },
    { selectedColumns: [{ columnIdentity: '' }] },
    { selectedColumns: [{ ...id, widthBytes: -1 }] },
    { selectedColumns: [{ ...id, widthBytes: Infinity }] },
    { selectedColumns: Array(1001).fill(id) },
    { consumers: Array(1001).fill(render) },
    { consumers: [render, render] },
    { consumers: [consumer('render', 'key')] },
    { consumers: [consumer('render', id.columnIdentity, id.columnIdentity)] },
    { consumers: [{ ...render, complete: undefined }] },
    { consumersComplete: undefined },
  ])('rejects invalid site data %#', (changes) => {
    expect(() => compare({ ...site(), ...changes } as LoopQueryUnusedFetchesSite)).toThrow();
  });

  it('bounds the combined inventory even when each consumer has a valid read set', () => {
    const selectedColumns = Array.from({ length: 1_000 }, (_, i) => ({
      columnIdentity: String(i),
    }));
    const reads = selectedColumns.map((column) => column.columnIdentity);
    const consumers = Array.from({ length: 99 }, (_, i) => consumer(String(i), ...reads));
    const withinLimit = site({ selectedColumns, consumers: consumers.slice(0, 98) });
    expect(compare(withinLimit).diagnostics).toEqual([]);
    expect(() => compare({ ...withinLimit, consumers })).toThrow(/oversized/);
  });

  it('checks cell products, byte products and byte sums against the safe integer limit', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const unused = site({ consumers: [], projectedRows: max });
    expect(() =>
      compare({ ...unused, selectedColumns: [{ columnIdentity: 'a' }, { columnIdentity: 'b' }] }),
    ).toThrow(/cell/);
    expect(() => compare({ ...unused, selectedColumns: [id] })).toThrow(/byte/);
    expect(() =>
      compare({ ...unused, projectedRows: 1, selectedColumns: [id, { ...name, widthBytes: max }] }),
    ).toThrow(/byte/);
    expect(
      compare({ ...unused, selectedColumns: [{ ...id, widthBytes: 1 }] }).diagnostics,
    ).toMatchObject([{ redundantCells: max, estimatedBytes: max }]);
  });
});
