import { describe, expect, it } from 'vitest';
import {
  ARIA_GRID_ROW_SPAN_OVERFLOW_VERSION,
  evaluateAriaGridRowSpanOverflow,
  type AriaGridSpanCellObservation,
  type AriaGridSpanSnapshot,
} from '../src/aria-grid-row-span-overflow.js';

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
const baseGrid = { id: 'results', rowCount: 4, columnCount: 3 };
const changed = [{ path: 'src/grid.tsx', lines: [{ start: 1, end: 50 }] }];

type CellOverrides = Omit<
  Partial<AriaGridSpanCellObservation>,
  'rowIndex' | 'columnIndex' | 'rowSpan' | 'columnSpan'
> & {
  readonly rowIndex?: number | undefined;
  readonly columnIndex?: number | undefined;
  readonly rowSpan?: number | undefined;
  readonly columnSpan?: number | undefined;
};

function cell(overrides: CellOverrides = {}): AriaGridSpanCellObservation {
  const rowIndex = 'rowIndex' in overrides ? overrides.rowIndex : 1;
  const columnIndex = 'columnIndex' in overrides ? overrides.columnIndex : 1;
  const rowSpan = 'rowSpan' in overrides ? overrides.rowSpan : 1;
  const columnSpan = 'columnSpan' in overrides ? overrides.columnSpan : 1;
  return {
    cellId: overrides.cellId ?? 'cell-1',
    gridId: overrides.gridId === undefined ? 'results' : overrides.gridId,
    rule: overrides.rule ?? 'grid-cell-range',
    location: overrides.location ?? { path: 'src/grid.tsx', line: 10 },
    ...(rowIndex === undefined ? {} : { rowIndex }),
    ...(columnIndex === undefined ? {} : { columnIndex }),
    ...(rowSpan === undefined ? {} : { rowSpan }),
    ...(columnSpan === undefined ? {} : { columnSpan }),
  };
}

function snapshot(
  grids: AriaGridSpanSnapshot['grids'],
  observations: AriaGridSpanSnapshot['observations'],
): AriaGridSpanSnapshot {
  return { grids, observations };
}

const run = (p: unknown, m: unknown, b: unknown, a: unknown, f: unknown) =>
  evaluateAriaGridRowSpanOverflow(p as never, m as never, b as never, a as never, f as never);

describe('ARIA grid row and column span overflow delta', () => {
  it('accepts exact fits on row and column boundaries without emitting findings', () => {
    const before = snapshot(
      [baseGrid],
      [
        cell({ cellId: 'r-fit', rowIndex: 2, columnIndex: 1, rowSpan: 2, columnSpan: 1 }),
        cell({ cellId: 'c-fit', rowIndex: 1, columnIndex: 2, rowSpan: 1, columnSpan: 1 }),
        cell({
          cellId: 'implicit-one',
          rowIndex: 4,
          columnIndex: 3,
          rowSpan: undefined,
          columnSpan: undefined,
        }),
      ],
    );
    const after = snapshot(
      [baseGrid],
      [
        cell({ cellId: 'r-fit', rowIndex: 2, columnIndex: 1, rowSpan: 3, columnSpan: 1 }),
        cell({ cellId: 'c-fit', rowIndex: 1, columnIndex: 2, rowSpan: 1, columnSpan: 2 }),
        cell({ cellId: 'implicit-one', rowIndex: 4, columnIndex: 3, rowSpan: 1, columnSpan: 1 }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.validatorVersion).toBe(ARIA_GRID_ROW_SPAN_OVERFLOW_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toEqual([]);
    expect(result.genericDiagnostics).toEqual([]);
    expect(result.suppressedGenericCount).toBe(0);
    expect(result.unchanged).toBe(0);
  });

  it('attributes overflow by one on row, column, implicit baseline span, and dual-axis edits', () => {
    const before = snapshot(
      [baseGrid],
      [
        cell({
          cellId: 'row-plus-one',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 2,
          columnSpan: 1,
          location: { path: './src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'col-plus-one',
          rowIndex: 1,
          columnIndex: 2,
          rowSpan: 1,
          columnSpan: 2,
          location: { path: 'src/grid.tsx', line: 12 },
        }),
        cell({
          cellId: 'implicit-baseline',
          rowIndex: 4,
          columnIndex: 1,
          rowSpan: undefined,
          columnSpan: 1,
          location: { path: 'src/grid.tsx', line: 14 },
        }),
        cell({
          cellId: 'both-axes',
          rowIndex: 4,
          columnIndex: 3,
          rowSpan: 1,
          columnSpan: 1,
          location: { path: 'src/grid.tsx', line: 16 },
        }),
      ],
    );
    const after = snapshot(
      [baseGrid],
      [
        cell({
          cellId: 'row-plus-one',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 3,
          columnSpan: 1,
          location: { path: './src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'col-plus-one',
          rowIndex: 1,
          columnIndex: 2,
          rowSpan: 1,
          columnSpan: 3,
          location: { path: 'src/grid.tsx', line: 12 },
        }),
        cell({
          cellId: 'implicit-baseline',
          rowIndex: 4,
          columnIndex: 1,
          rowSpan: 2,
          columnSpan: 1,
          location: { path: 'src/grid.tsx', line: 14 },
        }),
        cell({
          cellId: 'both-axes',
          rowIndex: 4,
          columnIndex: 3,
          rowSpan: 2,
          columnSpan: 2,
          location: { path: 'src/grid.tsx', line: 16 },
        }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.findings).toEqual([
      {
        kind: 'span_edit_overflow',
        gridId: 'results',
        cellId: 'row-plus-one',
        axis: 'row',
        originIndex: 3,
        previousSpan: 2,
        currentSpan: 3,
        declaredExtent: 4,
        lastOccupiedIndex: 5,
        rule: 'grid-cell-range',
        location: { path: 'src/grid.tsx', line: 10 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        kind: 'span_edit_overflow',
        gridId: 'results',
        cellId: 'col-plus-one',
        axis: 'column',
        originIndex: 2,
        previousSpan: 2,
        currentSpan: 3,
        declaredExtent: 3,
        lastOccupiedIndex: 4,
        rule: 'grid-cell-range',
        location: { path: 'src/grid.tsx', line: 12 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        kind: 'span_edit_overflow',
        gridId: 'results',
        cellId: 'implicit-baseline',
        axis: 'row',
        originIndex: 4,
        previousSpan: 1,
        currentSpan: 2,
        declaredExtent: 4,
        lastOccupiedIndex: 5,
        rule: 'grid-cell-range',
        location: { path: 'src/grid.tsx', line: 14 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        kind: 'span_edit_overflow',
        gridId: 'results',
        cellId: 'both-axes',
        axis: 'row',
        originIndex: 4,
        previousSpan: 1,
        currentSpan: 2,
        declaredExtent: 4,
        lastOccupiedIndex: 5,
        rule: 'grid-cell-range',
        location: { path: 'src/grid.tsx', line: 16 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        kind: 'span_edit_overflow',
        gridId: 'results',
        cellId: 'both-axes',
        axis: 'column',
        originIndex: 3,
        previousSpan: 1,
        currentSpan: 2,
        declaredExtent: 3,
        lastOccupiedIndex: 4,
        rule: 'grid-cell-range',
        location: { path: 'src/grid.tsx', line: 16 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.genericDiagnostics).toEqual([]);
    expect(result.suppressedGenericCount).toBe(4);
  });

  it('does not claim overflow on unknown totals, missing coordinates or unresolved ownership', () => {
    const unknownBoth = { id: 'unknown-both', rowCount: -1, columnCount: -1 };
    const unknownRowKnownCol = { id: 'unknown-row', rowCount: -1, columnCount: 3 };
    const before = snapshot(
      [unknownBoth, unknownRowKnownCol],
      [
        cell({
          cellId: 'c1',
          gridId: 'unknown-both',
          rowIndex: 20,
          columnIndex: 10,
          rowSpan: 1,
          columnSpan: 1,
        }),
        cell({
          cellId: 'c2',
          gridId: 'unknown-row',
          rowIndex: 15,
          columnIndex: 2,
          rowSpan: 1,
          columnSpan: 2,
        }),
        cell({
          cellId: 'c3',
          gridId: 'unknown-row',
          rowIndex: undefined,
          columnIndex: undefined,
          rowSpan: 1,
          columnSpan: 1,
        }),
        cell({
          cellId: 'c4',
          gridId: null,
          rowIndex: 2,
          columnIndex: 2,
          rowSpan: 1,
          columnSpan: 1,
        }),
      ],
    );
    const after = snapshot(
      [unknownBoth, unknownRowKnownCol],
      [
        cell({
          cellId: 'c1',
          gridId: 'unknown-both',
          rowIndex: 20,
          columnIndex: 10,
          rowSpan: 50,
          columnSpan: 50,
          location: { path: 'src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'c2',
          gridId: 'unknown-row',
          rowIndex: 15,
          columnIndex: 2,
          rowSpan: 50,
          columnSpan: 3,
          location: { path: 'src/grid.tsx', line: 11 },
        }),
        cell({
          cellId: 'c3',
          gridId: 'unknown-row',
          rowIndex: undefined,
          columnIndex: undefined,
          rowSpan: 5,
          columnSpan: 5,
          location: { path: 'src/grid.tsx', line: 12 },
        }),
        cell({
          cellId: 'c4',
          gridId: null,
          rowIndex: 2,
          columnIndex: 2,
          rowSpan: 9,
          columnSpan: 9,
          location: { path: 'src/grid.tsx', line: 13 },
        }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      gridId: 'unknown-row',
      cellId: 'c2',
      axis: 'column',
      declaredExtent: 3,
      lastOccupiedIndex: 4,
      previousSpan: 2,
      currentSpan: 3,
    });
    expect(result.genericDiagnostics).toEqual([]);
    expect(result.suppressedGenericCount).toBe(1);
    expect(result.inconclusive).toBe(4);
  });

  it('handles virtualized grids with sparse rendered rows against declared totals', () => {
    const virtualKnown = { id: 'virtual-known', rowCount: 100, columnCount: 5 };
    const virtualUnknown = { id: 'virtual-unknown', rowCount: -1, columnCount: 5 };
    const before = snapshot(
      [virtualKnown, virtualUnknown],
      [
        cell({ cellId: 'r10', gridId: 'virtual-known', rowIndex: 10, columnIndex: 1, rowSpan: 1 }),
        cell({ cellId: 'r50', gridId: 'virtual-known', rowIndex: 50, columnIndex: 1, rowSpan: 1 }),
        cell({ cellId: 'r99', gridId: 'virtual-known', rowIndex: 99, columnIndex: 2, rowSpan: 2 }),
        cell({
          cellId: 'v250',
          gridId: 'virtual-unknown',
          rowIndex: 250,
          columnIndex: 1,
          rowSpan: 1,
        }),
      ],
    );
    const after = snapshot(
      [virtualKnown, virtualUnknown],
      [
        // Row 10 scrolled out; row 100 scrolled in; only 3 rows rendered out of 100 declared.
        cell({
          cellId: 'r50',
          gridId: 'virtual-known',
          rowIndex: 50,
          columnIndex: 1,
          rowSpan: 10,
          location: { path: 'src/grid.tsx', line: 20 },
        }),
        cell({
          cellId: 'r99',
          gridId: 'virtual-known',
          rowIndex: 99,
          columnIndex: 2,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 21 },
        }),
        cell({
          cellId: 'r100',
          gridId: 'virtual-known',
          rowIndex: 100,
          columnIndex: 1,
          rowSpan: 1,
          location: { path: 'src/grid.tsx', line: 22 },
        }),
        cell({
          cellId: 'v250',
          gridId: 'virtual-unknown',
          rowIndex: 250,
          columnIndex: 1,
          rowSpan: 20,
          location: { path: 'src/grid.tsx', line: 23 },
        }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      gridId: 'virtual-known',
      cellId: 'r99',
      axis: 'row',
      originIndex: 99,
      previousSpan: 2,
      currentSpan: 3,
      declaredExtent: 100,
      lastOccupiedIndex: 101,
    });
    expect(result.genericDiagnostics).toEqual([]);
    expect(result.suppressedGenericCount).toBe(1);
    expect(result.inconclusive).toBe(1);
  });

  it('pairs reordered cells by identity across array and line shifts with deterministic output', () => {
    const before = snapshot(
      [baseGrid],
      [
        cell({
          cellId: 'alpha',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 1,
          location: { path: 'src/grid.tsx', line: 5 },
        }),
        cell({
          cellId: 'beta',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 6 },
        }),
        cell({
          cellId: 'gamma',
          rowIndex: 2,
          columnIndex: 2,
          columnSpan: 2,
          location: { path: 'src/grid.tsx', line: 7 },
        }),
      ],
    );
    const after = snapshot(
      [baseGrid],
      [
        // Array order reversed and source lines shifted; logical origins are unchanged.
        cell({
          cellId: 'gamma',
          rowIndex: 2,
          columnIndex: 2,
          columnSpan: 3,
          location: { path: 'src/grid.tsx', line: 20 },
        }),
        cell({
          cellId: 'beta',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 15 },
        }),
        cell({
          cellId: 'alpha',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 1,
          location: { path: 'src/grid.tsx', line: 25 },
        }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.findings.map((item) => [item.cellId, item.axis, item.location.line])).toEqual([
      ['beta', 'row', 15],
      ['gamma', 'column', 20],
    ]);
    expect(result.genericDiagnostics).toEqual([]);
    expect(result.suppressedGenericCount).toBe(2);
  });

  it('isolates nested grids with identical cell IDs and coordinates', () => {
    const outer = { id: 'outer-grid', rowCount: 6, columnCount: 4 };
    const inner = { id: 'inner-grid', rowCount: 2, columnCount: 2 };
    const before = snapshot(
      [outer, inner],
      [
        cell({
          cellId: 'shared-cell',
          gridId: 'outer-grid',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'shared-cell',
          gridId: 'inner-grid',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 18 },
        }),
        cell({
          cellId: 'moved-owner',
          gridId: 'outer-grid',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 1,
          location: { path: 'src/grid.tsx', line: 22 },
        }),
      ],
    );
    const after = snapshot(
      [outer, inner],
      [
        // Outer grid cell fits (1..3 <= 6); inner grid cell overflows (1..3 > 2).
        cell({
          cellId: 'shared-cell',
          gridId: 'outer-grid',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'shared-cell',
          gridId: 'inner-grid',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 18 },
        }),
        // Cell moved into inner-grid is not paired with outer-grid's cell.
        cell({
          cellId: 'moved-owner',
          gridId: 'inner-grid',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 22 },
        }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      gridId: 'inner-grid',
      cellId: 'shared-cell',
      axis: 'row',
      declaredExtent: 2,
      lastOccupiedIndex: 3,
    });
    // Moved-owner overflows inner-grid, reported once as a generic coordinate diagnostic.
    expect(result.genericDiagnostics).toHaveLength(1);
    expect(result.genericDiagnostics[0]?.location.line).toBe(22);
    expect(result.suppressedGenericCount).toBe(1);
  });

  it('requires unchanged origin, unchanged grid dimensions, retained entities, and avoids duplicate generic findings', () => {
    const shrunkBefore = { id: 'shrunk', rowCount: 6, columnCount: 3 };
    const shrunkAfter = { id: 'shrunk', rowCount: 4, columnCount: 3 };
    const addedGrid = { id: 'new-grid', rowCount: 2, columnCount: 2 };

    const before = snapshot(
      [baseGrid, shrunkBefore],
      [
        cell({
          cellId: 'span-edit',
          gridId: 'results',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'origin-moved',
          gridId: 'results',
          rowIndex: 1,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 11 },
        }),
        cell({
          cellId: 'pre-existing',
          gridId: 'results',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 12 },
        }),
        cell({
          cellId: 'grid-shrunk',
          gridId: 'shrunk',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 13 },
        }),
        cell({
          cellId: 'unchanged-line',
          gridId: 'results',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 99 },
        }),
      ],
    );
    const after = snapshot(
      [baseGrid, shrunkAfter, addedGrid],
      [
        // Attributed span edit overflow (suppressed from genericDiagnostics).
        cell({
          cellId: 'span-edit',
          gridId: 'results',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 10 },
        }),
        // Origin changed (rowIndex 1 -> 3) along with span change -> generic only.
        cell({
          cellId: 'origin-moved',
          gridId: 'results',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 11 },
        }),
        // Already overflowed in before (5 > 4), now 6 > 4 -> generic only.
        cell({
          cellId: 'pre-existing',
          gridId: 'results',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 4,
          location: { path: 'src/grid.tsx', line: 12 },
        }),
        // Grid rowCount changed (6 -> 4) -> generic only.
        cell({
          cellId: 'grid-shrunk',
          gridId: 'shrunk',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 13 },
        }),
        // Newly added grid -> generic only.
        cell({
          cellId: 'new-grid-cell',
          gridId: 'new-grid',
          rowIndex: 2,
          columnIndex: 1,
          rowSpan: 2,
          location: { path: 'src/grid.tsx', line: 14 },
        }),
        // Outside changed lines -> omitted and counted as unchanged.
        cell({
          cellId: 'unchanged-line',
          gridId: 'results',
          rowIndex: 3,
          columnIndex: 1,
          rowSpan: 3,
          location: { path: 'src/grid.tsx', line: 99 },
        }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.cellId).toBe('span-edit');
    expect(result.findings[0]?.location.line).toBe(10);

    // Non-attributed overflowing cells remain in genericDiagnostics, with no duplicate for line 10.
    expect(result.genericDiagnostics.map((item) => item.location.line)).toEqual([11, 12, 13, 14]);
    expect(result.suppressedGenericCount).toBe(1);
    expect(result.unchanged).toBe(1);
  });

  it('reuses rule mappings explicitly, leaves unmapped rules unmapped, and enforces provenance', () => {
    const before = snapshot(
      [baseGrid],
      [
        cell({
          cellId: 'mapped',
          rowIndex: 4,
          rowSpan: 1,
          rule: 'grid-cell-range',
          location: { path: 'src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'unmapped',
          rowIndex: 4,
          rowSpan: 1,
          rule: 'custom-span-rule',
          location: { path: 'src/grid.tsx', line: 11 },
        }),
      ],
    );
    const after = snapshot(
      [baseGrid],
      [
        cell({
          cellId: 'mapped',
          rowIndex: 4,
          rowSpan: 2,
          rule: 'grid-cell-range',
          location: { path: 'src/grid.tsx', line: 10 },
        }),
        cell({
          cellId: 'unmapped',
          rowIndex: 4,
          rowSpan: 2,
          rule: 'custom-span-rule',
          location: { path: 'src/grid.tsx', line: 11 },
        }),
      ],
    );

    const result = evaluateAriaGridRowSpanOverflow(provenance, mappings, before, after, changed);
    expect(result.findings).toMatchObject([
      {
        cellId: 'mapped',
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        cellId: 'unmapped',
        mapping: 'unmapped',
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect('findingType' in result.findings[1]!).toBe(false);

    expect(() =>
      run({ ...provenance, status: 'skipped' }, mappings, before, after, changed),
    ).toThrow('invalid normalized input');
  });

  it('rejects invalid span data, unsafe inclusive ends, bad identities, and handles safe extremes', () => {
    const validBefore = snapshot([baseGrid], [cell({ rowIndex: 1, rowSpan: 1 })]);

    // Safe extreme: 1 + MAX_SAFE_INTEGER - 1 === MAX_SAFE_INTEGER (exact safe integer).
    const maxSafeAfter = snapshot(
      [baseGrid],
      [cell({ rowIndex: 1, rowSpan: Number.MAX_SAFE_INTEGER })],
    );
    const safeExtreme = evaluateAriaGridRowSpanOverflow(
      provenance,
      mappings,
      validBefore,
      maxSafeAfter,
      changed,
    );
    expect(safeExtreme.findings).toHaveLength(1);
    expect(safeExtreme.findings[0]?.lastOccupiedIndex).toBe(Number.MAX_SAFE_INTEGER);

    // Unsafe inclusive end (2 + MAX_SAFE_INTEGER - 1 > MAX_SAFE_INTEGER) is rejected cleanly.
    const unsafeEndAfter = snapshot(
      [baseGrid],
      [cell({ rowIndex: 2, rowSpan: Number.MAX_SAFE_INTEGER })],
    );
    expect(() =>
      evaluateAriaGridRowSpanOverflow(
        provenance,
        mappings,
        snapshot([baseGrid], [cell({ rowIndex: 2, rowSpan: 1 })]),
        unsafeEndAfter,
        changed,
      ),
    ).toThrow('invalid normalized input');

    // Invalid span values.
    for (const badSpan of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '2',
      null,
    ]) {
      const badAfter = snapshot([baseGrid], [cell({ rowSpan: badSpan as never })]);
      expect(() => run(provenance, mappings, validBefore, badAfter, changed)).toThrow(
        'invalid normalized input',
      );
      const badColAfter = snapshot([baseGrid], [cell({ columnSpan: badSpan as never })]);
      expect(() => run(provenance, mappings, validBefore, badColAfter, changed)).toThrow(
        'invalid normalized input',
      );
    }

    // Invalid cellId, duplicate (gridId, cellId), unknown gridId, invalid grid dimensions, sparse arrays.
    expect(() =>
      run(provenance, mappings, validBefore, snapshot([baseGrid], [cell({ cellId: '' })]), changed),
    ).toThrow('invalid normalized input');

    expect(() =>
      run(
        provenance,
        mappings,
        validBefore,
        snapshot([baseGrid], [cell({ cellId: 'dup' }), cell({ cellId: 'dup' })]),
        changed,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      run(
        provenance,
        mappings,
        validBefore,
        snapshot([baseGrid], [cell({ gridId: 'missing-grid' })]),
        changed,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      run(
        provenance,
        mappings,
        snapshot([{ ...baseGrid, rowCount: 0 }], []),
        snapshot([{ ...baseGrid, rowCount: 0 }], []),
        changed,
      ),
    ).toThrow('invalid normalized input');

    const sparseObs: AriaGridSpanCellObservation[] = [];
    sparseObs.length = 1;
    expect(() =>
      run(provenance, mappings, validBefore, snapshot([baseGrid], sparseObs), changed),
    ).toThrow('invalid normalized input');
  });

  it('snapshots accessor-backed inputs once and supports 600 dual-axis overflows without hitting mapping limits', () => {
    let reads = 0;
    const getterCell = {
      cellId: 'g1',
      gridId: 'results',
      rule: 'grid-cell-range',
      location: { path: 'src/grid.tsx', line: 10 },
      rowIndex: 4,
      columnIndex: 1,
      get rowSpan() {
        reads++;
        return reads === 1 ? 2 : 1;
      },
      columnSpan: 1,
    };
    const getterResult = evaluateAriaGridRowSpanOverflow(
      provenance,
      mappings,
      snapshot([baseGrid], [cell({ cellId: 'g1', rowIndex: 4, rowSpan: 1 })]),
      snapshot([baseGrid], [getterCell]),
      changed,
    );
    expect(reads).toBe(1);
    expect(getterResult.findings).toHaveLength(1);
    expect(getterResult.genericDiagnostics).toEqual([]);
    expect(getterResult.suppressedGenericCount).toBe(1);

    // 600 cells overflowing on BOTH row and column produces 1200 axis findings while mapping 600 cells.
    const count = 600;
    const manyBefore = snapshot(
      [baseGrid],
      Array.from({ length: count }, (_, idx) =>
        cell({
          cellId: `c-${idx}`,
          rowIndex: 4,
          columnIndex: 3,
          rowSpan: 1,
          columnSpan: 1,
          location: { path: 'src/grid.tsx', line: 10 },
        }),
      ),
    );
    const manyAfter = snapshot(
      [baseGrid],
      Array.from({ length: count }, (_, idx) =>
        cell({
          cellId: `c-${idx}`,
          rowIndex: 4,
          columnIndex: 3,
          rowSpan: 2,
          columnSpan: 2,
          location: { path: 'src/grid.tsx', line: 10 },
        }),
      ),
    );
    const manyResult = evaluateAriaGridRowSpanOverflow(
      provenance,
      mappings,
      manyBefore,
      manyAfter,
      changed,
    );
    expect(manyResult.findings).toHaveLength(count * 2);
    expect(manyResult.genericDiagnostics).toEqual([]);
    expect(manyResult.suppressedGenericCount).toBe(count);
  });
});
