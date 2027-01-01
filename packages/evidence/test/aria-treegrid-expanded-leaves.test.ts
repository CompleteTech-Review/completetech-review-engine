import { describe, expect, it } from 'vitest';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  ARIA_TREEGRID_EXPANDED_LEAVES_VERSION,
  evaluateAriaTreegridExpandedLeaves,
  type AriaTreegridInventory,
  type AriaTreegridRow,
  type AriaTreegridSnapshot,
} from '../src/aria-treegrid-expanded-leaves.js';

const provenance: AriaExecutionProvenance = {
  status: 'executed',
  tool: 'aria-static-lint',
  toolVersion: '1.4.0+build.2',
};

const mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] } = {
  version: '2026.2',
  rules: [
    {
      tool: 'aria-static-lint',
      toolVersion: '1.4.0+build.2',
      rule: 'aria/treegrid-expanded-leaf',
      findingType: 'aria',
      wcag: ['4.1.2'],
    },
  ],
};

function grid(overrides: Partial<AriaTreegridInventory> = {}): AriaTreegridInventory {
  return {
    treegridId: 'grid-main',
    parentTreegridId: null,
    virtualized: false,
    inventoryComplete: true,
    ...overrides,
  };
}

function row(overrides: Partial<AriaTreegridRow> = {}): AriaTreegridRow {
  return {
    treegridId: 'grid-main',
    rowId: 'row-1',
    parentRowId: null,
    ariaExpanded: 'absent',
    descendantsKnown: true,
    hasDeferredChildren: false,
    rule: 'aria/treegrid-expanded-leaf',
    location: { path: 'src/TreeGrid.tsx', line: 10, column: 3 },
    ...overrides,
  };
}

function snapshot(
  rows: readonly AriaTreegridRow[],
  treegrids: readonly AriaTreegridInventory[] = [grid()],
): AriaTreegridSnapshot {
  return { treegrids, rows };
}

const changedAll: readonly ChangedFile[] = [
  { path: 'src/TreeGrid.tsx', lines: [{ start: 1, end: 100 }] },
];

describe('evaluateAriaTreegridExpandedLeaves', () => {
  it('flags newly declared aria-expanded true or false on a confirmed leaf row', () => {
    const base = snapshot([
      row({
        rowId: 'r1',
        ariaExpanded: 'absent',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'r2',
        ariaExpanded: 'absent',
        location: { path: 'src/TreeGrid.tsx', line: 12 },
      }),
    ]);
    const head = snapshot([
      row({ rowId: 'r1', ariaExpanded: 'true', location: { path: 'src/TreeGrid.tsx', line: 10 } }),
      row({ rowId: 'r2', ariaExpanded: 'false', location: { path: 'src/TreeGrid.tsx', line: 12 } }),
      row({ rowId: 'r3', ariaExpanded: 'true', location: { path: 'src/TreeGrid.tsx', line: 14 } }),
    ]);

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.validatorVersion).toBe(ARIA_TREEGRID_EXPANDED_LEAVES_VERSION);
    expect(result.mappingVersion).toBe('2026.2');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toHaveLength(3);
    expect(result.diagnostics[0]).toEqual({
      rule: 'aria/treegrid-expanded-leaf',
      location: { path: 'src/TreeGrid.tsx', line: 10 },
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.evaluations.filter((e) => e.status === 'violation')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rowId: 'r1', reason: 'newly_declared_on_leaf' }),
        expect.objectContaining({ rowId: 'r2', reason: 'newly_declared_on_leaf' }),
        expect.objectContaining({ rowId: 'r3', reason: 'newly_declared_on_leaf' }),
      ]),
    );
    expect(result.inconclusive).toBe(0);
    expect(result.unchanged).toBe(0);
  });

  it('flags a row retaining true or false aria-expanded after losing its last child', () => {
    const base = snapshot([
      row({
        rowId: 'parent-a',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'child-a',
        parentRowId: 'parent-a',
        location: { path: 'src/TreeGrid.tsx', line: 11 },
      }),
      row({
        rowId: 'parent-b',
        ariaExpanded: 'false',
        location: { path: 'src/TreeGrid.tsx', line: 20 },
      }),
      row({
        rowId: 'child-b',
        parentRowId: 'parent-b',
        location: { path: 'src/TreeGrid.tsx', line: 21 },
      }),
    ]);
    const head = snapshot([
      row({
        rowId: 'parent-a',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'parent-b',
        ariaExpanded: 'false',
        location: { path: 'src/TreeGrid.tsx', line: 20 },
      }),
    ]);

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(2);
    expect(
      result.evaluations.map((e) => ({ rowId: e.rowId, status: e.status, reason: e.reason })),
    ).toEqual([
      { rowId: 'parent-a', status: 'violation', reason: 'retained_after_last_child_removed' },
      { rowId: 'parent-b', status: 'violation', reason: 'retained_after_last_child_removed' },
    ]);
  });

  it('allows a legitimate collapsed parent and a parent with confirmed deferred children', () => {
    const base = snapshot([
      row({
        rowId: 'collapsed-parent',
        ariaExpanded: 'false',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'child',
        parentRowId: 'collapsed-parent',
        location: { path: 'src/TreeGrid.tsx', line: 11 },
      }),
      row({
        rowId: 'deferred-parent',
        ariaExpanded: 'false',
        hasDeferredChildren: true,
        location: { path: 'src/TreeGrid.tsx', line: 20 },
      }),
    ]);
    const head = snapshot([
      row({
        rowId: 'collapsed-parent',
        ariaExpanded: 'false',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'child',
        parentRowId: 'collapsed-parent',
        location: { path: 'src/TreeGrid.tsx', line: 11 },
      }),
      row({
        rowId: 'deferred-parent',
        ariaExpanded: 'false',
        hasDeferredChildren: true,
        location: { path: 'src/TreeGrid.tsx', line: 20 },
      }),
    ]);

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(0);
    expect(result.inconclusive).toBe(0);
    expect(result.evaluations.every((e) => e.status === 'ok')).toBe(true);
  });

  it('does not flag pre-existing leaf violations or removed aria-expanded attributes', () => {
    const base = snapshot([
      row({
        rowId: 'preexisting',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'cleaned-up',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 12 },
      }),
      row({
        rowId: 'lost-child-cleaned',
        ariaExpanded: 'false',
        location: { path: 'src/TreeGrid.tsx', line: 14 },
      }),
      row({
        rowId: 'old-child',
        parentRowId: 'lost-child-cleaned',
        location: { path: 'src/TreeGrid.tsx', line: 15 },
      }),
    ]);
    const head = snapshot([
      row({
        rowId: 'preexisting',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'cleaned-up',
        ariaExpanded: 'absent',
        location: { path: 'src/TreeGrid.tsx', line: 12 },
      }),
      row({
        rowId: 'lost-child-cleaned',
        ariaExpanded: 'absent',
        location: { path: 'src/TreeGrid.tsx', line: 14 },
      }),
    ]);

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(0);
    expect(result.inconclusive).toBe(0);
    expect(result.evaluations.every((e) => e.status === 'ok')).toBe(true);
  });

  it('keeps virtualized, collapsed with unknown descendants, incomplete, and ambiguous structures inconclusive', () => {
    const base = snapshot(
      [
        row({ treegridId: 'virt', rowId: 'v1', ariaExpanded: 'absent' }),
        row({ treegridId: 'inc', rowId: 'i1', ariaExpanded: 'absent' }),
        row({
          treegridId: 'main',
          rowId: 'unknown-desc',
          ariaExpanded: 'false',
          descendantsKnown: true,
        }),
        row({
          treegridId: 'main',
          rowId: 'unknown-def',
          ariaExpanded: 'false',
          hasDeferredChildren: false,
        }),
        row({ treegridId: 'main', rowId: 'dup', ariaExpanded: 'absent' }),
        row({ treegridId: 'main', rowId: 'orphan', ariaExpanded: 'absent' }),
      ],
      [
        grid({ treegridId: 'virt', virtualized: true }),
        grid({ treegridId: 'inc', inventoryComplete: false }),
        grid({ treegridId: 'main' }),
      ],
    );
    const head = snapshot(
      [
        row({ treegridId: 'virt', rowId: 'v1', ariaExpanded: 'true' }),
        row({ treegridId: 'inc', rowId: 'i1', ariaExpanded: 'true' }),
        row({
          treegridId: 'main',
          rowId: 'unknown-desc',
          ariaExpanded: 'false',
          descendantsKnown: false,
          location: { path: 'src/TreeGrid.tsx', line: 10 },
        }),
        row({
          treegridId: 'main',
          rowId: 'unknown-def',
          ariaExpanded: 'false',
          hasDeferredChildren: 'unknown',
          location: { path: 'src/TreeGrid.tsx', line: 11 },
        }),
        row({
          treegridId: 'main',
          rowId: 'unknown-attr',
          ariaExpanded: 'unknown',
          location: { path: 'src/TreeGrid.tsx', line: 12 },
        }),
        row({
          treegridId: 'main',
          rowId: null,
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 13 },
        }),
        row({
          treegridId: null,
          rowId: 'no-owner',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 14 },
        }),
        row({
          treegridId: 'main',
          rowId: 'dup',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 15 },
        }),
        row({
          treegridId: 'main',
          rowId: 'dup',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 16 },
        }),
        row({
          treegridId: 'main',
          rowId: 'orphan',
          parentRowId: 'missing-parent',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 17 },
        }),
        row({
          treegridId: 'main',
          rowId: 'cyc-a',
          parentRowId: 'cyc-b',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 18 },
        }),
        row({
          treegridId: 'main',
          rowId: 'cyc-b',
          parentRowId: 'cyc-a',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 19 },
        }),
      ],
      [
        grid({ treegridId: 'virt', virtualized: true }),
        grid({ treegridId: 'inc', inventoryComplete: false }),
        grid({ treegridId: 'main' }),
      ],
    );

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(0);
    expect(result.inconclusive).toBe(head.rows.length);
    expect(result.evaluations.every((e) => e.status === 'inconclusive')).toBe(true);
  });

  it('distinguishes siblings with identical row labels by stable rowId', () => {
    const base = snapshot([
      row({
        rowId: 'sib-1',
        label: 'Documents',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'sib-1-child',
        parentRowId: 'sib-1',
        label: 'Spec',
        location: { path: 'src/TreeGrid.tsx', line: 11 },
      }),
      row({
        rowId: 'sib-2',
        label: 'Documents',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 12 },
      }),
      row({
        rowId: 'sib-2-child',
        parentRowId: 'sib-2',
        label: 'Plan',
        location: { path: 'src/TreeGrid.tsx', line: 13 },
      }),
    ]);
    const head = snapshot([
      row({
        rowId: 'sib-1',
        label: 'Documents',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'sib-2',
        label: 'Documents',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 12 },
      }),
      row({
        rowId: 'sib-2-child',
        parentRowId: 'sib-2',
        label: 'Plan',
        location: { path: 'src/TreeGrid.tsx', line: 13 },
      }),
    ]);

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.location.line).toBe(10);
    expect(result.evaluations.find((e) => e.rowId === 'sib-1')).toMatchObject({
      status: 'violation',
      reason: 'retained_after_last_child_removed',
    });
    expect(result.evaluations.find((e) => e.rowId === 'sib-2')).toMatchObject({ status: 'ok' });
  });

  it('handles moving a child between parents', () => {
    const base = snapshot([
      row({ rowId: 'p1', ariaExpanded: 'true', location: { path: 'src/TreeGrid.tsx', line: 10 } }),
      row({ rowId: 'moved', parentRowId: 'p1', location: { path: 'src/TreeGrid.tsx', line: 11 } }),
      row({
        rowId: 'p2',
        ariaExpanded: 'absent',
        location: { path: 'src/TreeGrid.tsx', line: 20 },
      }),
    ]);
    const head = snapshot([
      row({ rowId: 'p1', ariaExpanded: 'true', location: { path: 'src/TreeGrid.tsx', line: 10 } }),
      row({ rowId: 'p2', ariaExpanded: 'true', location: { path: 'src/TreeGrid.tsx', line: 20 } }),
      row({ rowId: 'moved', parentRowId: 'p2', location: { path: 'src/TreeGrid.tsx', line: 21 } }),
    ]);

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.location.line).toBe(10);
    expect(result.evaluations.find((e) => e.rowId === 'p1')).toMatchObject({
      status: 'violation',
      reason: 'retained_after_last_child_removed',
    });
    expect(result.evaluations.find((e) => e.rowId === 'p2')).toMatchObject({ status: 'ok' });
    expect(result.evaluations.find((e) => e.rowId === 'moved')).toMatchObject({ status: 'ok' });
  });

  it('isolates nested treegrids even when rowIds match and inner grid is virtualized', () => {
    const treegrids = [
      grid({ treegridId: 'outer', parentTreegridId: null, virtualized: false }),
      grid({ treegridId: 'inner', parentTreegridId: 'outer', virtualized: true }),
    ];
    const base = snapshot(
      [
        row({
          treegridId: 'outer',
          rowId: 'shared',
          ariaExpanded: 'absent',
          location: { path: 'src/TreeGrid.tsx', line: 10 },
        }),
        row({
          treegridId: 'inner',
          rowId: 'shared',
          ariaExpanded: 'absent',
          location: { path: 'src/TreeGrid.tsx', line: 30 },
        }),
      ],
      treegrids,
    );
    const head = snapshot(
      [
        row({
          treegridId: 'outer',
          rowId: 'shared',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 10 },
        }),
        row({
          treegridId: 'inner',
          rowId: 'shared',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 30 },
        }),
      ],
      treegrids,
    );

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.location.line).toBe(10);
    expect(result.inconclusive).toBe(1);
    expect(result.evaluations.find((e) => e.treegridId === 'outer')).toMatchObject({
      status: 'violation',
      reason: 'newly_declared_on_leaf',
    });
    expect(result.evaluations.find((e) => e.treegridId === 'inner')).toMatchObject({
      status: 'inconclusive',
      reason: 'virtualized_treegrid',
    });
  });

  it('attributes findings to changed lines and preserves unmapped rules explicitly', () => {
    const base = snapshot([
      row({
        rowId: 'changed-row',
        ariaExpanded: 'absent',
        rule: 'custom/unmapped',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'unchanged-row',
        ariaExpanded: 'absent',
        location: { path: 'src/TreeGrid.tsx', line: 50 },
      }),
    ]);
    const head = snapshot([
      row({
        rowId: 'changed-row',
        ariaExpanded: 'true',
        rule: 'custom/unmapped',
        location: { path: 'src/TreeGrid.tsx', line: 10 },
      }),
      row({
        rowId: 'unchanged-row',
        ariaExpanded: 'true',
        location: { path: 'src/TreeGrid.tsx', line: 50 },
      }),
    ]);
    const changed: readonly ChangedFile[] = [
      { path: 'src/TreeGrid.tsx', lines: [{ start: 10, end: 12 }] },
    ];

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changed);

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toEqual({
      rule: 'custom/unmapped',
      location: { path: 'src/TreeGrid.tsx', line: 10 },
      mapping: 'unmapped',
      wcag: [],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.unchanged).toBe(1);
  });

  it('keeps rows inconclusive when base state is virtualized or incomplete and base had expanded state', () => {
    const base = snapshot(
      [
        row({
          rowId: 'r1',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 10 },
        }),
      ],
      [grid({ inventoryComplete: false })],
    );
    const head = snapshot(
      [
        row({
          rowId: 'r1',
          ariaExpanded: 'true',
          location: { path: 'src/TreeGrid.tsx', line: 10 },
        }),
      ],
      [grid({ inventoryComplete: true })],
    );

    const result = evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(result.diagnostics).toHaveLength(0);
    expect(result.inconclusive).toBe(1);
    expect(result.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'base_inventory_incomplete',
    });
  });

  it('rejects invalid inputs, sparse arrays, cycles in nested treegrids, and unknown treegrid IDs without echoing values', () => {
    const bad = (fn: () => unknown) => {
      expect(fn).toThrowError('invalid normalized input');
    };

    bad(() =>
      evaluateAriaTreegridExpandedLeaves(
        { ...provenance, status: 'pending' as 'executed' },
        mappings,
        snapshot([]),
        snapshot([]),
        [],
      ),
    );
    bad(() =>
      evaluateAriaTreegridExpandedLeaves(
        provenance,
        mappings,
        snapshot(
          [],
          [
            grid({ treegridId: 'a', parentTreegridId: 'b' }),
            grid({ treegridId: 'b', parentTreegridId: 'a' }),
          ],
        ),
        snapshot([]),
        [],
      ),
    );
    bad(() =>
      evaluateAriaTreegridExpandedLeaves(
        provenance,
        mappings,
        snapshot([row({ treegridId: 'secret-unknown-grid' })]),
        snapshot([]),
        [],
      ),
    );
    const sparse = new Array<AriaTreegridRow>(1);
    bad(() =>
      evaluateAriaTreegridExpandedLeaves(provenance, mappings, snapshot(sparse), snapshot([]), []),
    );
    const tooMany = Array.from({ length: 1001 }, (_, i) => row({ rowId: `r-${i}` }));
    bad(() =>
      evaluateAriaTreegridExpandedLeaves(provenance, mappings, snapshot(tooMany), snapshot([]), []),
    );
  });

  it('does not mutate caller inputs', () => {
    const base = snapshot([row({ rowId: 'r1', ariaExpanded: 'absent' })]);
    const head = snapshot([row({ rowId: 'r1', ariaExpanded: 'true' })]);
    const baseCopy = structuredClone(base);
    const headCopy = structuredClone(head);

    evaluateAriaTreegridExpandedLeaves(provenance, mappings, base, head, changedAll);

    expect(base).toEqual(baseCopy);
    expect(head).toEqual(headCopy);
  });
});
