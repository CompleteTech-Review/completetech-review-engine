import { describe, expect, it } from 'vitest';
import {
  evaluateAriaGridSelectionMode,
  type AriaGridSelectionModeGrid,
  type AriaGridSelectionModeItem,
} from '../src/aria-grid-selection-mode.js';

const provenance = { status: 'executed' as const, tool: 'aria-lint', toolVersion: '1.0.0' };
const mappings = {
  version: 'accessfirst-aria-1',
  rules: [
    {
      tool: 'aria-lint',
      toolVersion: '1.0.0',
      rule: 'aria/grid-selection-mode',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const changed = [{ path: 'src/grid.tsx', lines: [{ start: 1, end: 30 }] }];

const grid = (
  ariaMultiSelectable: AriaGridSelectionModeGrid['ariaMultiSelectable'],
  overrides: Partial<AriaGridSelectionModeGrid> = {},
): AriaGridSelectionModeGrid => ({
  documentId: 'doc',
  gridId: 'orders',
  role: 'grid',
  ariaMultiSelectable,
  ownershipComplete: true,
  location: { path: 'src/grid.tsx', line: 10 },
  ...overrides,
});
const item = (
  id: string,
  kind: AriaGridSelectionModeItem['kind'],
  selected: AriaGridSelectionModeItem['selected'],
  overrides: Partial<AriaGridSelectionModeItem> = {},
): AriaGridSelectionModeItem => ({
  documentId: 'doc',
  gridId: 'orders',
  id,
  kind,
  selected,
  location: { path: 'src/grid.tsx', line: 20 },
  ...overrides,
});

const evaluate = (
  baseItems: readonly AriaGridSelectionModeItem[],
  headItems: readonly AriaGridSelectionModeItem[],
  baseGrid = grid('true'),
  headGrid = grid('false'),
  changedFiles = changed,
) =>
  evaluateAriaGridSelectionMode(
    provenance,
    mappings,
    { grids: [baseGrid], items: baseItems },
    { grids: [headGrid], items: headItems },
    changedFiles,
  );

describe('ARIA grid selection mode', () => {
  it('flags two retained selected rows when multiple selection changes to single', () => {
    const result = evaluate(
      [item('r1', 'row', 'true'), item('r2', 'row', 'true')],
      [item('r1', 'row', 'true'), item('r2', 'row', 'true')],
    );
    expect(result.evaluations.find((entry) => entry.kind === 'row')).toMatchObject({
      gridId: 'orders',
      status: 'regression',
      selectedPeers: 2,
      changeMatch: 'changed_line',
    });
    expect(result.diagnostics).toMatchObject([
      { mapping: 'mapped', wcag: ['4.1.2'], evidenceLevel: 'static_tool' },
    ]);
  });

  it('evaluates selected cells separately from rows', () => {
    const result = evaluate(
      [item('r1', 'row', 'true'), item('c1', 'cell', 'true'), item('c2', 'cell', 'true')],
      [item('r1', 'row', 'true'), item('c1', 'cell', 'true'), item('c2', 'cell', 'true')],
    );
    expect(result.evaluations).toMatchObject([
      { kind: 'cell', status: 'regression', selectedPeers: 2 },
      { kind: 'row', status: 'consistent', selectedPeers: 1 },
    ]);
    expect(result.diagnostics).toHaveLength(1);
  });

  it('does not flag when one peer selection is cleared in the head snapshot', () => {
    const result = evaluate(
      [item('r1', 'row', 'true'), item('r2', 'row', 'true')],
      [item('r1', 'row', 'true'), item('r2', 'row', 'false')],
    );
    expect(result.evaluations.find((entry) => entry.kind === 'row')).toMatchObject({
      status: 'consistent',
      selectedPeers: 1,
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('requires complete ownership and excludes nested grid selections from their parent', () => {
    const outerBase = grid('true', { gridId: 'outer' });
    const outerHead = grid('false', { gridId: 'outer' });
    const innerBase = grid('true', { gridId: 'inner', parentGridId: 'outer' });
    const innerHead = grid('false', {
      gridId: 'inner',
      parentGridId: 'outer',
      ownershipComplete: false,
    });
    const result = evaluateAriaGridSelectionMode(
      provenance,
      mappings,
      {
        grids: [outerBase, innerBase],
        items: [
          item('a', 'row', 'true', { gridId: 'outer' }),
          item('b', 'row', 'true', { gridId: 'outer' }),
          item('nested-a', 'row', 'true', { gridId: 'inner' }),
          item('nested-b', 'row', 'true', { gridId: 'inner' }),
        ],
      },
      {
        grids: [outerHead, innerHead],
        items: [
          item('a', 'row', 'true', { gridId: 'outer' }),
          item('b', 'row', 'true', { gridId: 'outer' }),
          item('nested-a', 'row', 'true', { gridId: 'inner' }),
          item('nested-b', 'row', 'true', { gridId: 'inner' }),
        ],
      },
      changed,
    );
    expect(
      result.evaluations.find((entry) => entry.gridId === 'outer' && entry.kind === 'row'),
    ).toMatchObject({ status: 'regression', selectedPeers: 2 });
    expect(
      result.evaluations.find((entry) => entry.gridId === 'inner' && entry.kind === 'row'),
    ).toMatchObject({ status: 'inconclusive', reason: 'incomplete_ownership' });
    expect(result.diagnostics).toHaveLength(1);
  });

  it('marks duplicate stable grid identities incomplete without pairing them', () => {
    const result = evaluateAriaGridSelectionMode(
      provenance,
      mappings,
      { grids: [grid('true')], items: [item('r1', 'row', 'true'), item('r2', 'row', 'true')] },
      {
        grids: [grid('false'), grid('false', { location: { path: 'src/grid.tsx', line: 11 } })],
        items: [item('r1', 'row', 'true'), item('r2', 'row', 'true')],
      },
      changed,
    );
    expect(result.evaluations).toEqual([]);
    expect(result.incomplete).toContainEqual(
      expect.objectContaining({ reason: 'duplicate_grid_identity' }),
    );
  });

  it('treats unknown dynamic selection states as inconclusive', () => {
    const result = evaluate(
      [item('r1', 'row', 'true'), item('r2', 'row', 'true')],
      [item('r1', 'row', 'true'), item('r2', 'row', 'unknown')],
    );
    expect(result.evaluations.find((entry) => entry.kind === 'row')).toMatchObject({
      status: 'inconclusive',
      reason: 'unknown_selection_state',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report an unchanged preexisting conflict', () => {
    const result = evaluate(
      [item('r1', 'row', 'true'), item('r2', 'row', 'true')],
      [item('r1', 'row', 'true'), item('r2', 'row', 'true')],
      grid('false'),
      grid('false'),
    );
    expect(result.evaluations.find((entry) => entry.kind === 'row')).toMatchObject({
      status: 'preexisting',
      selectedPeers: 2,
    });
    expect(result.diagnostics).toEqual([]);
  });
});
