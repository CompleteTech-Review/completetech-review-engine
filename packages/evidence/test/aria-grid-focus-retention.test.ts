import { describe, expect, it } from 'vitest';
import {
  evaluateAriaGridFocusRetention,
  type AriaGridFocusRetentionObservation,
} from '../src/aria-grid-focus-retention.js';

const provenance = { status: 'executed' as const, tool: 'grid-lint', toolVersion: '1.0.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'grid-lint',
      toolVersion: '1.0.0',
      rule: 'active-cell-retained',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const observation = (
  overrides: Partial<AriaGridFocusRetentionObservation> = {},
): AriaGridFocusRetentionObservation => ({
  before: { gridId: 'grid-a', cellId: 'cell-1' },
  after: { gridId: 'grid-a', cellId: 'cell-1' },
  cells: [{ ownerId: 'grid-a', cellId: 'cell-1', exposed: true }],
  rowsComplete: true,
  rule: 'active-cell-retained',
  location: { path: 'src/grid.tsx', line: 4 },
  ...overrides,
});
const changed = [{ path: 'src/grid.tsx', lines: [{ start: 1, end: 20 }] }];
const run = (items: readonly AriaGridFocusRetentionObservation[], files = changed) =>
  evaluateAriaGridFocusRetention(provenance, mappings, items, files);

describe('ARIA grid focus retention', () => {
  it('reports a removed active cell only when the row inventory is complete', () => {
    const removed = observation({ cells: [] });
    expect(run([removed]).diagnostics).toMatchObject([{ mapping: 'mapped', wcag: ['4.1.2'] }]);
    expect(run([{ ...removed, rowsComplete: false }])).toMatchObject({
      diagnostics: [],
      uncertain: 1,
    });
  });

  it('reports movement of the referenced cell to another grid', () => {
    const moved = observation({ cells: [{ ownerId: 'grid-b', cellId: 'cell-1', exposed: true }] });
    expect(run([moved]).diagnostics).toHaveLength(1);
  });

  it('checks normalized ancestor visibility and accepts exposed relocation within the grid', () => {
    expect(
      run([observation({ cells: [{ ownerId: 'grid-a', cellId: 'cell-1', exposed: false }] })])
        .diagnostics,
    ).toHaveLength(1);
    const relocated = observation({
      after: { gridId: 'grid-a', cellId: 'cell-2' },
      cells: [{ ownerId: 'grid-a', cellId: 'cell-2', exposed: true }],
    });
    expect(run([relocated]).diagnostics).toEqual([]);
  });

  it('does not confuse a same-named cell in another grid with the active grid cell', () => {
    const item = observation({
      cells: [
        { ownerId: 'grid-a', cellId: 'cell-1', exposed: true },
        { ownerId: 'grid-b', cellId: 'cell-1', exposed: true },
      ],
    });
    expect(run([item]).diagnostics).toEqual([]);
    expect(
      run([observation({ cells: [{ ownerId: null, cellId: 'cell-1', exposed: true }] })]),
    ).toMatchObject({ diagnostics: [], uncertain: 1 });
  });

  it('honors changed lines, caller rule mappings, and validates normalized input', () => {
    expect(
      run(
        [observation({ cells: [{ ownerId: 'grid-a', cellId: 'cell-1', exposed: false }] })],
        [{ path: 'src/grid.tsx', lines: [{ start: 10, end: 20 }] }],
      ),
    ).toMatchObject({ diagnostics: [], unchanged: 1 });
    const unmapped = observation({
      rule: 'caller-rule',
      cells: [{ ownerId: 'grid-a', cellId: 'cell-1', exposed: false }],
    });
    expect(run([unmapped]).diagnostics).toMatchObject([{ mapping: 'unmapped', wcag: [] }]);
    expect(() => run([observation({ rowsComplete: 'yes' as never })])).toThrow(
      'invalid normalized input',
    );
  });
});
