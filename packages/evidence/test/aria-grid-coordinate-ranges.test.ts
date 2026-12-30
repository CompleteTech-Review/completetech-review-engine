import { describe, expect, it } from 'vitest';
import { evaluateAriaGridCoordinateRanges } from '../src/aria-grid-coordinate-ranges.js';

const provenance = { status: 'executed' as const, tool: 'grid-lint', toolVersion: '1.0.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'grid-lint',
      toolVersion: '1.0.0',
      rule: 'grid-cell-range',
      findingType: 'aria' as const,
      wcag: ['1.3.1'],
    },
  ],
};
const grid = { id: 'results', rowCount: 4, columnCount: 3 };
const cell = {
  rule: 'grid-cell-range',
  location: { path: 'src/grid.tsx', line: 5 },
  gridId: 'results',
  rowIndex: 1,
  columnIndex: 1,
  rowSpan: 1,
  columnSpan: 1,
};
const changed = [{ path: 'src/grid.tsx', lines: [{ start: 1, end: 10 }] }];
const run = (p: unknown, m: unknown, g: unknown, c: unknown, f: unknown) =>
  evaluateAriaGridCoordinateRanges(p as never, m as never, g as never, c as never, f as never);

describe('ARIA grid coordinate ranges', () => {
  it('accepts exact dimension boundaries and inclusive multi-cell spans', () => {
    const result = run(
      provenance,
      mappings,
      [grid],
      [
        { ...cell, rowIndex: 4, columnIndex: 3 },
        { ...cell, rowIndex: 2, rowSpan: 3, columnIndex: 1, columnSpan: 3 },
      ],
      changed,
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.unchanged).toBe(0);
  });

  it('reports an index or inclusive span end beyond a known dimension through ARIA mapping', () => {
    const result = run(
      provenance,
      mappings,
      [grid],
      [
        { ...cell, rowIndex: 5 },
        { ...cell, rowIndex: 4, rowSpan: 2 },
        { ...cell, columnIndex: 3, columnSpan: 2 },
      ],
      changed,
    );
    expect(result.diagnostics).toHaveLength(3);
    expect(result.diagnostics[0]).toMatchObject({ mapping: 'mapped', wcag: ['1.3.1'] });
    expect(result.diagnostics.map((item) => item.rule)).toEqual(Array(3).fill('grid-cell-range'));
  });

  it('does not claim ranges for unknown totals, missing coordinates or unresolved ownership', () => {
    const result = run(
      provenance,
      mappings,
      [{ ...grid, rowCount: -1, columnCount: -1 }],
      [
        { ...cell, rowIndex: 999, columnIndex: 999 },
        { ...cell, rowIndex: undefined },
        { ...cell, gridId: null },
      ],
      changed,
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toBe(3);
  });

  it('scopes equal indices to their explicit grid and handles virtualized rows', () => {
    const grids = [
      grid,
      { id: 'sidebar', rowCount: 2, columnCount: 3 },
      { ...grid, id: 'virtual', rowCount: -1 },
    ];
    const result = run(
      provenance,
      mappings,
      grids,
      [
        { ...cell, rowIndex: 20 },
        { ...cell, gridId: 'sidebar', rowIndex: 2 },
        { ...cell, gridId: 'sidebar', rowIndex: 3 },
        { ...cell, gridId: 'virtual', rowIndex: 200 },
      ],
      changed,
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(result.inconclusive).toBe(1);
  });

  it('omits confirmed observations outside changed lines', () => {
    const result = run(
      provenance,
      mappings,
      [grid],
      [
        { ...cell, rowIndex: 5 },
        { ...cell, rowIndex: 5, location: { ...cell.location, line: 11 } },
      ],
      changed,
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.unchanged).toBe(1);
  });

  it('rejects unsafe arithmetic, invalid normalized inputs and ambiguous grids', () => {
    expect(() =>
      run(provenance, mappings, [grid], [{ ...cell, rowSpan: Number.MAX_SAFE_INTEGER }], changed),
    ).not.toThrow();
    expect(
      run(
        provenance,
        mappings,
        [grid],
        [{ ...cell, rowIndex: Number.MAX_SAFE_INTEGER, rowSpan: 2 }],
        changed,
      ).diagnostics,
    ).toHaveLength(1);
    expect(() => run(provenance, mappings, [{ ...grid, rowCount: 0 }], [], changed)).toThrow(
      'invalid normalized input',
    );
    expect(() => run(provenance, mappings, [grid, grid], [], changed)).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run(provenance, mappings, [grid], [{ ...cell, gridId: 'missing' }], changed),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(
        provenance,
        mappings,
        [grid],
        [{ ...cell, rowIndex: Number.MAX_SAFE_INTEGER + 1 }],
        changed,
      ),
    ).toThrow('invalid normalized input');
  });
});
