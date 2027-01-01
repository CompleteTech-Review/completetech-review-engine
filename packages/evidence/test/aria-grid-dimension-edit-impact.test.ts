import { describe, expect, it } from 'vitest';
import { evaluateAriaGridCoordinateRanges } from '../src/aria-grid-coordinate-ranges.js';
import {
  evaluateAriaGridDimensionEditImpact,
  type AriaGridSnapshot,
} from '../src/aria-grid-dimension-edit-impact.js';

const provenance = { status: 'executed', tool: 'grid-lint', toolVersion: '1.0.0+build.1' } as const;
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: 'grid-cell-range',
      findingType: 'aria',
      wcag: ['1.3.1'],
    },
  ],
} as const;
const owner = {
  id: 'results',
  rule: 'grid-cell-range',
  location: { path: 'src/Header.tsx', line: 7, column: 8 },
  rowCount: 1000,
  columnCount: 10,
};
const cell = {
  gridId: owner.id,
  cellId: 'price',
  rule: owner.rule,
  location: { path: 'src/Rows.tsx', line: 12, column: 3, endLine: 12, endColumn: 15 },
  rowIndex: 999,
  rowSpan: 2,
  columnIndex: 9,
  columnSpan: 2,
};
const base = { complete: true, grids: [owner], cells: [cell] };
const smaller = { ...owner, rowCount: 999 };
const head = { ...base, grids: [smaller] };
const changed = [{ path: owner.location.path, lines: [{ start: 7, end: 7 }] }];
const run = (before: AriaGridSnapshot = base, after: AriaGridSnapshot = head, files = changed) =>
  evaluateAriaGridDimensionEditImpact(provenance, mappings, before, after, files);

describe('ARIA grid dimension edit impact', () => {
  it('attributes the newly overflowing virtualized span to the header in another file', () => {
    expect(
      evaluateAriaGridCoordinateRanges(provenance, mappings, head.grids, head.cells, changed),
    ).toMatchObject({ diagnostics: [], unchanged: 1 });

    const first = { ...cell, cellId: 'first', rowIndex: 1 };
    const boundary = { ...cell, cellId: 'boundary', rowIndex: 998 };
    const cells = [first, cell, boundary];
    expect(run({ ...base, cells }, { ...head, cells })).toMatchObject({
      mappingVersion: mappings.version,
      diagnostics: [
        {
          gridId: owner.id,
          cellId: cell.cellId,
          location: owner.location,
          cellLocation: cell.location,
          axes: [{ axis: 'row', previousCount: 1000, count: 999, index: 999, span: 2 }],
          rule: owner.rule,
          mapping: 'mapped',
          findingType: 'aria',
          wcag: ['1.3.1'],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('collects both newly broken axes once and excludes pre-existing failures per axis', () => {
    const cells = [
      cell,
      { ...cell, cellId: 'old-row', rowIndex: 1000 },
      { ...cell, cellId: 'old-both', rowIndex: 1000, columnIndex: 10 },
    ];
    const after = { ...head, grids: [{ ...smaller, columnCount: 9 }], cells };
    expect(run({ ...base, cells }, after).diagnostics).toMatchObject([
      { cellId: 'old-row', axes: [{ axis: 'column' }] },
      {
        cellId: cell.cellId,
        axes: [{ axis: 'row' }, { axis: 'column', previousCount: 10, count: 9, index: 9, span: 2 }],
      },
    ]);
  });

  it('requires a changed head declaration and leaves changed cells to the cell checker', () => {
    expect(run(base, head, []).diagnostics).toEqual([]);
    expect(
      run(base, head, [{ ...changed[0]!, lines: [{ start: 8, end: 9 }] }]).diagnostics,
    ).toEqual([]);
    const rowEdit = { path: cell.location.path, lines: [{ start: 12, end: 12 }] };
    expect(run(base, head, [rowEdit]).diagnostics).toEqual([]);
    expect(run(base, head, [...changed, rowEdit]).diagnostics).toEqual([]);
    expect(run(head, base).diagnostics).toEqual([]);
    expect(run(head, head).diagnostics).toEqual([]);
  });

  it('requires complete snapshots, known totals and a resolved index on the affected axis', () => {
    expect(run({ ...base, complete: false })).toMatchObject({ complete: false, diagnostics: [] });
    expect(run(base, { ...head, complete: false }).diagnostics).toEqual([]);
    const unknown = { ...base, grids: [{ ...owner, rowCount: -1 }] };
    expect(run(unknown, head).diagnostics).toEqual([]);
    expect(run(base, unknown).diagnostics).toEqual([]);
    const { rowIndex: _row, ...partial } = cell;
    expect(run({ ...base, cells: [partial] }, { ...head, cells: [partial] }).diagnostics).toEqual(
      [],
    );
    const otherUnknown = (grid: typeof owner) => ({
      ...base,
      grids: [{ ...grid, columnCount: -1 }],
    });
    expect(run(otherUnknown(owner), otherUnknown(smaller)).diagnostics).toHaveLength(1);
  });

  it('pairs by stable grid and cell IDs across line shifts, never by position or coordinates', () => {
    const shifted = { ...cell, location: { ...cell.location, line: 11 } };
    expect(run({ ...base, cells: [shifted] }).diagnostics).toMatchObject([
      { cellLocation: cell.location },
    ]);
    for (const moved of [
      { ...cell, cellId: 'new-cell' },
      { ...cell, rowIndex: 998 },
      { ...cell, columnIndex: 8 },
      { ...cell, rowSpan: 1 },
      { ...cell, columnSpan: 1 },
      { ...cell, gridId: null },
    ]) {
      expect(run({ ...base, cells: [moved] }).diagnostics).toEqual([]);
    }
    const other = { ...owner, id: 'other' };
    expect(
      run({ ...base, grids: [other, owner], cells: [{ ...cell, gridId: other.id }] }).diagnostics,
    ).toEqual([]);
    expect(run({ ...base, grids: [], cells: [] }).diagnostics).toEqual([]);
    expect(run(base, { ...head, cells: [] }).diagnostics).toEqual([]);
  });

  it('treats an omitted span as one and compares safe integer boundaries without rounding', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const { rowSpan: _span, ...single } = { ...cell, rowIndex: max };
    const overflow = { ...single, cellId: 'already-out', rowSpan: 2 };
    const before = { ...base, grids: [{ ...owner, rowCount: max }], cells: [single, overflow] };
    const after = {
      ...head,
      grids: [{ ...owner, rowCount: max - 1 }],
      cells: [overflow, { ...single, rowSpan: 1 }],
    };
    expect(run(before, after).diagnostics).toMatchObject([
      { cellId: cell.cellId, axes: [{ span: 1 }] },
    ]);
  });

  it('keeps same-named cells in separate grids distinct and output independent of input order', () => {
    const other = { ...owner, id: 'alerts' };
    const cells = [cell, { ...cell, gridId: other.id }];
    const before = { ...base, grids: [owner, other], cells };
    const after = { ...head, grids: [smaller, { ...other, rowCount: 1 }], cells };
    const copy = structuredClone({ before, after });
    const result = run(before, after);
    expect(result.diagnostics.map((d) => d.gridId)).toEqual(['alerts', 'results']);
    expect(
      run(
        { ...before, cells: cells.toReversed() },
        { ...after, grids: after.grids.toReversed(), cells: cells.toReversed() },
      ),
    ).toEqual(result);
    expect({ before, after }).toEqual(copy);
  });

  it('maps the declaration rule independently of the affected cell rule', () => {
    const grids = [{ ...smaller, rule: 'unknown-declaration' }];
    expect(run(base, { ...head, grids }).diagnostics).toMatchObject([
      { rule: 'unknown-declaration', mapping: 'unmapped', wcag: [] },
    ]);
  });

  it('matches the cell checker on either side of a column count edit with unknown rows', () => {
    const grids = [{ ...owner, rowCount: -1 }];
    const reduced = [{ ...owner, rowCount: -1, columnCount: 5 }];
    const cells = Array.from({ length: 12 }, (_, i) => ({
      ...cell,
      cellId: String(i + 1),
      columnIndex: i + 1,
      location: { ...cell.location, line: i + 1 },
    }));
    const cellEdits = [{ path: cell.location.path, lines: [{ start: 1, end: 12 }] }];
    const failures = (dimensions: typeof grids) =>
      evaluateAriaGridCoordinateRanges(
        provenance,
        mappings,
        dimensions,
        cells,
        cellEdits,
      ).diagnostics.map((d) => d.location.line);
    const existing = new Set(failures(grids));
    const newlyOut = failures(reduced).filter((line) => !existing.has(line));
    const result = run({ ...base, grids, cells }, { ...head, grids: reduced, cells });
    expect(result.diagnostics.map((d) => d.cellLocation.line)).toEqual(newlyOut);
    expect(newlyOut).toEqual([5, 6, 7, 8, 9]);
  });

  it('normalizes locations and ignores embedded evidence and WCAG claims on an exact version miss', () => {
    const location = { ...owner.location, path: './src/Header.tsx', message: 'raw' };
    const untrusted = { ...smaller, location, evidenceLevel: 'test_reproduced', wcag: ['4.1.2'] };
    const cells = [
      { ...cell, location: { ...cell.location, path: './src/Rows.tsx', message: 'raw' } },
    ];
    const result = evaluateAriaGridDimensionEditImpact(
      { ...provenance, toolVersion: '1.0.0+build.2' },
      mappings,
      base,
      { ...head, grids: [untrusted], cells },
      changed,
    );
    expect(result.diagnostics).toMatchObject([
      {
        location: owner.location,
        cellLocation: cell.location,
        mapping: 'unmapped',
        wcag: [],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('raw');
    expect(result.diagnostics[0]).not.toHaveProperty('findingType');
  });

  it('rejects ambiguous, unsafe or oversized snapshots even outside the diff', () => {
    for (const invalid of [
      { ...base, grids: [owner, owner] },
      { ...base, grids: [{ ...owner, rowCount: 0 }] },
      { ...base, grids: [{ ...owner, location: { ...owner.location, path: '../Header.tsx' } }] },
      { ...base, cells: [cell, cell] },
      { ...base, cells: [{ ...cell, cellId: 'x'.repeat(129) }] },
      { ...base, cells: [{ ...cell, gridId: 'absent' }] },
      { ...base, cells: [{ ...cell, rowSpan: 0 }] },
      { ...base, cells: [{ ...cell, location: { ...cell.location, line: -1 } }] },
      { ...base, cells: Array.from({ length: 1001 }, (_, i) => ({ ...cell, cellId: String(i) })) },
      {
        ...base,
        grids: Array.from({ length: 1001 }, (_, i) => ({ ...owner, id: String(i) })),
        cells: [],
      },
      { ...base, cells: new Array<typeof cell>(1) },
    ]) {
      expect(() => run(invalid, head, [])).toThrow('invalid normalized input');
      expect(() => run(base, invalid, [])).toThrow('invalid normalized input');
    }
  });

  it('validates execution, mappings and changed lines before returning any results', () => {
    expect(() =>
      evaluateAriaGridDimensionEditImpact(
        { ...provenance, status: 'skipped' } as never,
        mappings,
        base,
        head,
        changed,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaGridDimensionEditImpact(
        provenance,
        { ...mappings, rules: [...mappings.rules, ...mappings.rules] },
        base,
        head,
        changed,
      ),
    ).toThrow('invalid normalized input');
    expect(() => run(base, head, [...changed, ...changed])).toThrow();
  });
});
