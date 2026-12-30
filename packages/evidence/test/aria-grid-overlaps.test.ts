import { describe, expect, it } from 'vitest';
import { evaluateAriaGridOverlaps } from '../src/aria-grid-overlaps.js';

const grid = { id: 'results', rowCount: 20, columnCount: 20 };
const cell = (id: string, rowIndex: number, columnIndex: number, rowSpan = 1, columnSpan = 1) => ({
  rule: 'grid-cell-overlap',
  location: { path: `src/${id}.tsx`, line: 1 },
  gridId: 'results',
  rowIndex,
  columnIndex,
  rowSpan,
  columnSpan,
});
const run = (grids: unknown, observations: unknown, maxDiagnostics?: number) =>
  evaluateAriaGridOverlaps(grids as never, observations as never, maxDiagnostics);

describe('ARIA grid overlaps', () => {
  it('finds the first shared coordinate when a row span crosses another cell', () => {
    const result = run([grid], [cell('a', 2, 3, 3), cell('b', 4, 3, 2)]);
    expect(result.diagnostics).toEqual([
      {
        gridId: 'results',
        first: { rule: 'grid-cell-overlap', location: { path: 'src/a.tsx', line: 1 } },
        second: { rule: 'grid-cell-overlap', location: { path: 'src/b.tsx', line: 1 } },
        coordinate: { rowIndex: 4, columnIndex: 3 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result).toMatchObject({ incomplete: false, unresolvedPlacement: 0 });
  });

  it('treats edge adjacency and same coordinates in different grids as non-overlap', () => {
    const result = run(
      [grid, { ...grid, id: 'other' }],
      [cell('a', 1, 1, 2, 2), cell('b', 1, 3), { ...cell('c', 1, 1), gridId: 'other' }],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps missing grid identity, coordinates, and unknown dimensions unresolved', () => {
    const result = run(
      [{ ...grid, rowCount: -1 }],
      [
        cell('a', 2, 2),
        { ...cell('b', 2, 2), rowIndex: undefined },
        { ...cell('c', 2, 2), gridId: null },
      ],
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.unresolvedPlacement).toBe(2);
  });

  it('supports omitted spans as one, large safe coordinates, and deterministic shuffled input', () => {
    const largeGrid = { id: 'large', rowCount: -1, columnCount: -1 };
    const a = {
      ...cell('a', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
      gridId: 'large',
      rowSpan: undefined,
      columnSpan: undefined,
    };
    const b = {
      ...cell('b', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
      gridId: 'large',
      rowSpan: undefined,
      columnSpan: undefined,
    };
    expect(run([largeGrid], [a, b]).diagnostics).toEqual(run([largeGrid], [b, a]).diagnostics);
    expect(run([largeGrid], [a, b]).diagnostics[0]?.coordinate).toEqual({
      rowIndex: Number.MAX_SAFE_INTEGER,
      columnIndex: Number.MAX_SAFE_INTEGER,
    });
  });

  it('bounds witnesses and marks truncated output incomplete', () => {
    const result = run([grid], [cell('a', 1, 1, 5, 5), cell('b', 1, 1), cell('c', 2, 2)], 1);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.incomplete).toBe(true);
  });

  it('rejects invalid ranges and malformed normalized input', () => {
    expect(() => run([grid], [cell('a', 0, 1)])).toThrow('invalid normalized input');
    expect(() => run([grid], [cell('a', 1, 1, 0)])).toThrow('invalid normalized input');
    expect(() => run([grid], [{ ...cell('a', 1, 1), gridId: 'missing' }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([{ ...grid, rowCount: 0 }], [])).toThrow('invalid normalized input');
  });
});
