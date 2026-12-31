import { describe, expect, it } from 'vitest';
import {
  evaluateAriaGridIndexOrder,
  type AriaGridIndexObservation,
} from '../src/aria-grid-index-order.js';

const provenance = { status: 'executed' as const, tool: 'grid-lint', toolVersion: '1.0.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'grid-lint',
      toolVersion: '1.0.0',
      rule: 'grid-index-order',
      findingType: 'aria' as const,
      wcag: ['1.3.1'],
    },
  ],
};
const changed = [{ path: 'src/grid.tsx', lines: [{ start: 1, end: 30 }] }];
const cell = (
  gridId: string | null,
  rowId: string | null,
  sourceOrder: number,
  rowIndex: number | undefined,
  columnIndex: number | undefined,
  extra: Partial<AriaGridIndexObservation> = {},
): AriaGridIndexObservation => ({
  gridId,
  rowId,
  sourceOrder,
  ...(rowIndex === undefined ? {} : { rowIndex }),
  ...(columnIndex === undefined ? {} : { columnIndex }),
  rowSpan: 1,
  columnSpan: 1,
  dynamic: false,
  rule: 'grid-index-order',
  location: { path: 'src/grid.tsx', line: sourceOrder },
  ...extra,
});
const run = (observations: readonly AriaGridIndexObservation[], files = changed) =>
  evaluateAriaGridIndexOrder(provenance, mappings, observations, files);

describe('ARIA grid explicit index order', () => {
  it('reports disjoint row ranges that move backwards in source order', () => {
    const result = run([cell('outer', 'row-a', 1, 5, 1), cell('outer', 'row-b', 2, 2, 1)]);
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([1, 2]);
    expect(result.diagnostics.every((item) => item.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('reports disjoint column ranges backwards within one row', () => {
    const result = run([cell('g', 'r', 1, 1, 6), cell('g', 'r', 2, 1, 2)]);
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([1, 2]);
  });

  it('checks column order when row indices are missing', () => {
    const result = run([cell('g', 'r', 1, undefined, 6), cell('g', 'r', 2, undefined, 2)]);
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([1, 2]);
    expect(result.uncertain).toBe(2);
  });

  it('accepts increasing gaps and does not report overlapping spans', () => {
    const result = run([
      cell('g', 'r1', 1, 1, 1, { rowSpan: 2, columnSpan: 2 }),
      cell('g', 'r2', 2, 4, 4),
      cell('g', 'r2', 3, 4, 5),
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report overlapping row or column ranges', () => {
    const result = run([
      cell('g', 'r1', 1, 1, 1, { rowSpan: 3, columnSpan: 3 }),
      cell('g', 'r2', 2, 2, 2),
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not mix nested grids or columns in different rows', () => {
    const result = run([
      cell('outer', 'a', 1, 8, 1),
      cell('inner', 'ia', 2, 1, 1),
      cell('outer', 'b', 3, 3, 1),
      cell('outer', 'b', 4, 3, 9),
      cell('outer', 'b', 5, 3, 2),
    ]);
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([1, 3, 4, 5]);
  });

  it('marks dynamic indices and ambiguous ownership uncertain', () => {
    const result = run([
      cell(null, 'x', 1, 4, 1),
      cell('g', null, 2, 4, 1),
      cell('g', 'r', 3, undefined, 1),
      cell('g', 'r', 4, 1, 2, { dynamic: true }),
    ]);
    expect(result.uncertain).toBe(4);
    expect(result.diagnostics).toEqual([]);
  });

  it('maps only supplied rule identities and honors changed lines', () => {
    const result = run(
      [
        cell('g', 'r1', 1, 5, 1, { rule: 'missing-rule' }),
        cell('g', 'r2', 2, 2, 1),
        cell('g', 'r3', 40, 1, 1),
      ],
      [{ path: 'src/grid.tsx', lines: [{ start: 1, end: 5 }] }],
    );
    expect(result.diagnostics).toMatchObject([
      { rule: 'missing-rule', mapping: 'unmapped', wcag: [] },
      { rule: 'grid-index-order', mapping: 'mapped', wcag: ['1.3.1'] },
    ]);
    expect(result.unchanged).toBe(1);
  });
});
