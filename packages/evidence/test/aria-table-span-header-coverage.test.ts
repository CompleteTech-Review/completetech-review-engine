import { describe, expect, it } from 'vitest';
import {
  compareAriaTableSpanHeaderCoverage,
  type AriaTableCell,
} from '../src/aria-table-span-header-coverage.js';

const cell = (
  cellId: string,
  kind: 'data' | 'column_header' | 'row_header',
  columnIndex: number,
  columnSpan = 1,
  headerIds: string[] = [],
) => ({
  cellId,
  kind,
  rowIndex: 1,
  columnIndex,
  columnSpan,
  rowSpan: 1,
  headerAssociations: { status: 'available' as const, headerIds },
});
const table = (cells: AriaTableCell[], columnCount = 6, tableId = 'main') => ({
  tableId,
  rowCount: 6,
  columnCount,
  cells,
});
const data = (headers: string[] = ['h']) => cell('d', 'data', 1, 4, headers);
const header = (id: string, columnIndex: number, columnSpan = 1) =>
  cell(id, 'column_header', columnIndex, columnSpan);
const run = (before: unknown[], after: unknown[]) =>
  compareAriaTableSpanHeaderCoverage(before as never, after as never);

describe('ARIA table span header coverage', () => {
  it('unions adjacent column headers covering one data cell and finds lost intervals', () => {
    const result = run(
      [table([data(['left', 'right']), header('left', 1, 2), header('right', 3, 2)])],
      [table([data(['left']), header('left', 1, 2), header('right', 3, 2)])],
    );
    expect(result.losses).toEqual([
      { tableId: 'main', cellId: 'd', intervals: [{ start: 3, end: 4 }] },
    ]);
  });

  it('detects a shortened span but preserves equivalent coverage from a replacement header', () => {
    const shortened = run(
      [table([data(), header('h', 1, 4)])],
      [table([data(), header('h', 1, 2)])],
    );
    expect(shortened.losses[0]?.intervals).toEqual([{ start: 3, end: 4 }]);
    const replaced = run(
      [table([data([]), header('old', 1, 4)])],
      [table([data(['new']), header('new', 1, 4)])],
    );
    expect(replaced.losses).toEqual([]);
  });

  it('unions overlapping headers, ignores row headers and scopes reused ids by table', () => {
    const result = run(
      [
        table(
          [
            data(['x', 'y', 'r']),
            header('x', 1, 4),
            header('y', 2, 3),
            cell('r', 'row_header', 1, 6),
          ],
          6,
          'a',
        ),
        table([data(['x']), header('x', 1, 4)], 6, 'b'),
      ],
      [
        table([data(['x', 'r']), header('x', 1, 4), cell('r', 'row_header', 1, 6)], 6, 'a'),
        table([data(['x']), header('x', 1, 2)], 6, 'b'),
      ],
    );
    expect(result.losses).toEqual([
      { tableId: 'b', cellId: 'd', intervals: [{ start: 3, end: 4 }] },
    ]);
  });

  it('marks unavailable associations and incomplete axes inconclusive', () => {
    const unavailable = table(
      [{ ...data(), headerAssociations: { status: 'unavailable' as const } }, header('h', 1, 4)],
      6,
      'unavailable',
    );
    const incomplete = table([data(), header('h', 1, 4)], -1, 'incomplete');
    const result = run([unavailable, incomplete], [unavailable, incomplete]);
    expect(result.losses).toEqual([]);
    expect(result.inconclusive).toBe(2);
  });

  it('rejects ambiguous identities, invalid references and spans outside a known grid', () => {
    const duplicate = table([data(), data(), header('h', 1, 4)]);
    expect(() => run([duplicate], [duplicate])).toThrow('invalid normalized input');
    expect(() => run([table([data(['missing'])])], [table([data(['missing'])])])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([table([data(), header('h', 4, 4)])], [])).toThrow('invalid normalized input');
  });

  it('sorts losses deterministically and enforces the input bound', () => {
    const before = table([data(), header('h', 1, 4)]);
    const after = table([data(), header('h', 1, 1)]);
    expect(run([before], [after]).losses[0]).toMatchObject({ tableId: 'main', cellId: 'd' });
    expect(() => run(Array(1001).fill(before), [])).toThrow('invalid normalized input');
  });
});
