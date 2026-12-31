import { describe, expect, it } from 'vitest';
import {
  ARIA_TABLE_HEADER_AXIS_MAX_CELLS,
  ARIA_TABLE_HEADER_AXIS_MAX_LINKS,
  ARIA_TABLE_HEADER_AXIS_MAX_TABLES,
  ARIA_TABLE_HEADER_AXIS_VERSION,
  compareAriaTableHeaderAxis,
  type AriaTable,
  type AriaTableCell,
  type AriaTableHeaderAxisInput,
} from '../src/aria-table-header-axis.js';

const loc = (line: number, column?: number, path = 'src/table.tsx') => ({
  path,
  line,
  ...(column === undefined ? {} : { column }),
});

const cell = (overrides: Partial<AriaTableCell> & Pick<AriaTableCell, 'id'>): AriaTableCell => ({
  kind: 'data',
  location: loc(10),
  row: 2,
  column: 1,
  rowSpan: 1,
  columnSpan: 1,
  headers: [],
  ...overrides,
});

const table = (overrides: Partial<AriaTable> & Pick<AriaTable, 'id' | 'cells'>): AriaTable => ({
  location: loc(1),
  complete: true,
  ...overrides,
});

const snapshot = (...tables: AriaTable[]): AriaTableHeaderAxisInput => ({ tables });

const run = (before: unknown, after: unknown) =>
  compareAriaTableHeaderAxis(before as never, after as never);

describe('compareAriaTableHeaderAxis', () => {
  it('accepts spanning column and row headers at inclusive edges', () => {
    const before = snapshot(
      table({
        id: 'pricing',
        cells: [
          cell({
            id: 'h-tier',
            kind: 'header',
            scope: 'col',
            row: 1,
            column: 2,
            columnSpan: 2,
            location: loc(2, 5),
          }),
          cell({
            id: 'h-row',
            kind: 'header',
            scope: 'row',
            row: 2,
            rowSpan: 2,
            column: 1,
            location: loc(5, 5),
          }),
          cell({
            id: 'c-edge',
            row: 3,
            column: 3,
            headers: ['h-tier', 'h-row'],
            location: loc(8, 7),
          }),
        ],
      }),
    );

    const result = run(before, before);
    expect(result.validatorVersion).toBe(ARIA_TABLE_HEADER_AXIS_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidence).toEqual({ source: 'static_tool', tier: 0 });
    expect(result.diagnostics).toEqual([]);
    expect(result.unchangedInconsistent).toBe(0);
    expect(result.unresolvedLinks).toBe(0);
    expect(result.unsupportedScopes).toBe(0);
    expect(result.unknownScopes).toBe(0);
    expect(result.incompleteTables).toBe(0);
  });

  it('reports a cell moved to another column while its header target still resolves', () => {
    const header = cell({
      id: 'h-price',
      kind: 'header',
      scope: 'col',
      row: 1,
      column: 2,
      columnSpan: 2,
      location: loc(3, 4),
    });
    const before = snapshot(
      table({
        id: 'billing',
        cells: [
          header,
          cell({ id: 'c-amount', row: 2, column: 3, headers: ['h-price'], location: loc(9, 6) }),
        ],
      }),
    );
    const after = snapshot(
      table({
        id: 'billing',
        cells: [
          header,
          cell({ id: 'c-amount', row: 2, column: 4, headers: ['h-price'], location: loc(9, 6) }),
        ],
      }),
    );

    const result = run(before, after);
    expect(result.diagnostics).toEqual([
      {
        rule: 'aria/table-header-axis',
        tableId: 'billing',
        cellId: 'c-amount',
        headerId: 'h-price',
        scope: 'col',
        axis: 'column',
        cellLocation: loc(9, 6),
        headerLocation: loc(3, 4),
        cellRange: { start: 4, span: 1 },
        headerRange: { start: 2, span: 2 },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.unchangedInconsistent).toBe(0);
  });

  it('reports row-header axis drift and ignores pre-existing inconsistencies', () => {
    const rowHeader = cell({
      id: 'h-row',
      kind: 'header',
      scope: 'row',
      row: 2,
      rowSpan: 2,
      column: 1,
      location: loc(4),
    });
    const colHeader = cell({
      id: 'h-col',
      kind: 'header',
      scope: 'col',
      row: 1,
      column: 2,
      location: loc(2),
    });
    const before = snapshot(
      table({
        id: 'ledger',
        cells: [
          rowHeader,
          colHeader,
          cell({ id: 'c-old', row: 4, column: 2, headers: ['h-row'], location: loc(10) }),
          cell({ id: 'c-new', row: 2, column: 2, headers: ['h-col'], location: loc(11) }),
        ],
      }),
    );
    const after = snapshot(
      table({
        id: 'ledger',
        cells: [
          rowHeader,
          colHeader,
          cell({ id: 'c-old', row: 4, column: 2, headers: ['h-row'], location: loc(10) }),
          cell({ id: 'c-new', row: 2, column: 4, headers: ['h-col'], location: loc(11) }),
        ],
      }),
    );

    const result = run(before, after);
    expect(result.diagnostics.map((d) => [d.cellId, d.headerId, d.axis])).toEqual([
      ['c-new', 'h-col', 'column'],
    ]);
    expect(result.unchangedInconsistent).toBe(1);
  });

  it('isolates repeated local cell IDs across separate tables', () => {
    const before = snapshot(
      table({
        id: 'table-a',
        cells: [
          cell({ id: 'h1', kind: 'header', scope: 'col', row: 1, column: 1 }),
          cell({ id: 'c1', row: 2, column: 1, headers: ['h1'] }),
        ],
      }),
      table({
        id: 'table-b',
        cells: [
          cell({ id: 'h1', kind: 'header', scope: 'col', row: 1, column: 3 }),
          cell({ id: 'c1', row: 2, column: 3, headers: ['h1'] }),
        ],
      }),
    );
    const after = snapshot(
      table({
        id: 'table-a',
        cells: [
          cell({ id: 'h1', kind: 'header', scope: 'col', row: 1, column: 1, location: loc(2) }),
          cell({ id: 'c1', row: 2, column: 2, headers: ['h1'], location: loc(3) }),
        ],
      }),
      table({
        id: 'table-b',
        cells: [
          cell({ id: 'h1', kind: 'header', scope: 'col', row: 1, column: 3, location: loc(20) }),
          cell({ id: 'c1', row: 2, column: 3, headers: ['h1'], location: loc(21) }),
        ],
      }),
    );

    const result = run(before, after);
    expect(result.diagnostics.map((d) => [d.tableId, d.cellId, d.headerId])).toEqual([
      ['table-a', 'c1', 'h1'],
    ]);
  });

  it('leaves complex group scopes and omitted header scopes outside this subset', () => {
    const snap = snapshot(
      table({
        id: 'grouped',
        cells: [
          cell({ id: 'cg', kind: 'header', scope: 'colgroup', row: 1, column: 1, columnSpan: 2 }),
          cell({ id: 'rg', kind: 'header', scope: 'rowgroup', row: 2, rowSpan: 2, column: 1 }),
          cell({ id: 'none', kind: 'header', row: 1, column: 1 }),
          cell({ id: 'c1', row: 5, column: 5, headers: ['cg', 'rg', 'none'] }),
        ],
      }),
    );

    const result = run(snapshot(), snap);
    expect(result.diagnostics).toEqual([]);
    expect(result.unsupportedScopes).toBe(2);
    expect(result.unknownScopes).toBe(1);
  });

  it('keeps missing targets and non-header targets separate from axis mismatches', () => {
    const snap = snapshot(
      table({
        id: 'refs',
        cells: [
          cell({ id: 'd1', kind: 'data', row: 1, column: 1 }),
          cell({ id: 'c1', row: 2, column: 5, headers: ['missing-id', 'd1'] }),
        ],
      }),
    );

    const result = run(snapshot(), snap);
    expect(result.diagnostics).toEqual([]);
    expect(result.unresolvedLinks).toBe(2);
  });

  it('skips confirmed diagnostics for incomplete tables', () => {
    const incomplete = snapshot(
      table({
        id: 'partial',
        complete: false,
        cells: [
          cell({ id: 'h1', kind: 'header', scope: 'col', row: 1, column: 1 }),
          cell({ id: 'c1', row: 2, column: 4, headers: ['h1'] }),
        ],
      }),
    );

    const result = run(snapshot(), incomplete);
    expect(result.diagnostics).toEqual([]);
    expect(result.incompleteTables).toBe(1);
  });

  it('produces identical deterministic diagnostics for reordered inputs and deduplicates links', () => {
    const hA = cell({
      id: 'h-a',
      kind: 'header',
      scope: 'col',
      row: 1,
      column: 1,
      location: loc(2),
    });
    const hB = cell({
      id: 'h-b',
      kind: 'header',
      scope: 'row',
      row: 1,
      column: 1,
      location: loc(3),
    });
    const c1 = cell({
      id: 'c-1',
      row: 4,
      column: 4,
      headers: ['h-b', 'h-a', 'h-a'],
      location: loc(10),
    });
    const c2 = cell({ id: 'c-2', row: 5, column: 5, headers: ['h-a'], location: loc(11) });

    const first = snapshot(
      table({ id: 't-b', cells: [c2, hA] }),
      table({ id: 't-a', cells: [c1, hB, hA] }),
    );
    const second = snapshot(
      table({ id: 't-a', cells: [hA, hB, { ...c1, headers: ['h-a', 'h-b'] }] }),
      table({ id: 't-b', cells: [hA, c2] }),
    );

    const r1 = run(snapshot(), first);
    const r2 = run(snapshot(), second);
    expect(r1).toEqual(r2);
    expect(r1.diagnostics.map((d) => [d.tableId, d.cellId, d.headerId])).toEqual([
      ['t-a', 'c-1', 'h-a'],
      ['t-a', 'c-1', 'h-b'],
      ['t-b', 'c-2', 'h-a'],
    ]);
  });

  it('handles span arithmetic safely near Number.MAX_SAFE_INTEGER', () => {
    const snap = snapshot(
      table({
        id: 'wide',
        cells: [
          cell({
            id: 'h-edge',
            kind: 'header',
            scope: 'col',
            row: 1,
            column: Number.MAX_SAFE_INTEGER - 1,
            columnSpan: 2,
          }),
          cell({
            id: 'c-inside',
            row: 2,
            column: Number.MAX_SAFE_INTEGER,
            headers: ['h-edge'],
          }),
          cell({
            id: 'c-outside',
            row: 2,
            column: Number.MAX_SAFE_INTEGER - 2,
            headers: ['h-edge'],
          }),
        ],
      }),
    );

    const result = run(snapshot(), snap);
    expect(result.diagnostics.map((d) => d.cellId)).toEqual(['c-outside']);
    expect(result.diagnostics[0]?.headerRange).toEqual({
      start: Number.MAX_SAFE_INTEGER - 1,
      span: 2,
    });
  });

  it('rejects malformed inputs and enforces bounds', () => {
    const valid = snapshot();
    expect(() => run(null, valid)).toThrow('invalid normalized input');
    expect(() => run(valid, [])).toThrow('invalid normalized input');
    expect(() => run(valid, { tables: 'nope' })).toThrow('invalid normalized input');

    // Duplicate table ID
    expect(() =>
      run(valid, snapshot(table({ id: 'dup', cells: [] }), table({ id: 'dup', cells: [] }))),
    ).toThrow('invalid normalized input');

    // Duplicate cell ID inside one table
    expect(() =>
      run(valid, snapshot(table({ id: 't1', cells: [cell({ id: 'c1' }), cell({ id: 'c1' })] }))),
    ).toThrow('invalid normalized input');

    // Invalid scope, kind, span, coordinate, path
    expect(() =>
      run(
        valid,
        snapshot(table({ id: 't1', cells: [cell({ id: 'c1', scope: 'diagonal' as never })] })),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(
        valid,
        snapshot(table({ id: 't1', cells: [cell({ id: 'c1', kind: 'caption' as never })] })),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(valid, snapshot(table({ id: 't1', cells: [cell({ id: 'c1', rowSpan: 0 })] }))),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(valid, snapshot(table({ id: 't1', cells: [cell({ id: 'c1', column: 0 })] }))),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(
        valid,
        snapshot(table({ id: 't1', cells: [cell({ id: 'c1', location: loc(1, 1, '../x') })] })),
      ),
    ).toThrow('invalid normalized input');

    // Sparse array
    const sparse = new Array<AriaTable>(1);
    expect(() => run(valid, { tables: sparse })).toThrow('invalid normalized input');

    // Table limit
    const tooManyTables = Array.from({ length: ARIA_TABLE_HEADER_AXIS_MAX_TABLES + 1 }, (_, i) =>
      table({ id: `t-${i}`, cells: [] }),
    );
    expect(() => run(valid, { tables: tooManyTables })).toThrow('invalid normalized input');

    // Cell limit
    const tooManyCells = Array.from({ length: ARIA_TABLE_HEADER_AXIS_MAX_CELLS + 1 }, (_, i) =>
      cell({ id: `c-${i}` }),
    );
    expect(() => run(valid, snapshot(table({ id: 'big', cells: tooManyCells })))).toThrow(
      'invalid normalized input',
    );

    // Link limit
    const tooManyLinks = Array.from(
      { length: ARIA_TABLE_HEADER_AXIS_MAX_LINKS + 1 },
      (_, i) => `h-${i}`,
    );
    expect(() =>
      run(
        valid,
        snapshot(table({ id: 'links', cells: [cell({ id: 'c1', headers: tooManyLinks })] })),
      ),
    ).toThrow('invalid normalized input');
  });
});
