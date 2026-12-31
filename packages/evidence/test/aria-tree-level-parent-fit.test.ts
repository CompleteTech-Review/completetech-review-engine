import { describe, expect, it } from 'vitest';
import {
  ARIA_TREE_LEVEL_PARENT_FIT_VERSION,
  evaluateAriaTreeLevelParentFit,
  type AriaTreeItemObservation,
} from '../src/aria-tree-level-parent-fit.js';

const provenance = { status: 'executed' as const, tool: 'tree-lint', toolVersion: '1.0.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'tree-lint',
      toolVersion: '1.0.0',
      rule: 'tree-level-parent-fit',
      findingType: 'aria' as const,
      wcag: ['1.3.1'],
    },
  ],
};

const item = (
  treeId: string,
  id: string,
  parentId: string | null,
  level: number | undefined,
  line: number,
  extra: Partial<AriaTreeItemObservation> = {},
): AriaTreeItemObservation => ({
  treeId,
  id,
  parentId,
  ...(level === undefined ? {} : { level }),
  complete: true,
  virtualized: false,
  rule: 'tree-level-parent-fit',
  location: { path: 'src/tree.tsx', line },
  ...extra,
});

const run = (
  before: readonly AriaTreeItemObservation[],
  after: readonly AriaTreeItemObservation[],
  customProvenance = provenance,
  customMappings = mappings,
) => evaluateAriaTreeLevelParentFit(customProvenance, customMappings, before, after);

describe('ARIA tree explicit level and parent fit', () => {
  it('accepts reordered siblings without reporting mismatches', () => {
    const before = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'a', 'root', 2, 2),
      item('nav', 'b', 'root', 2, 3),
    ];
    const after = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'b', 'root', 2, 2),
      item('nav', 'a', 'root', 2, 3),
    ];
    const result = run(before, after);
    expect(result.validatorVersion).toBe(ARIA_TREE_LEVEL_PARENT_FIT_VERSION);
    expect(result.mappingVersion).toBe('2026.1');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.mismatches).toEqual([]);
    expect(result.rootFindings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('accepts a valid subtree move with updated explicit levels', () => {
    const before = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'branch-a', 'root', 2, 2),
      item('nav', 'branch-b', 'root', 2, 3),
      item('nav', 'leaf', 'branch-a', 3, 4),
    ];
    const after = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'branch-b', 'root', 2, 2),
      item('nav', 'branch-a', 'branch-b', 3, 3),
      item('nav', 'leaf', 'branch-a', 4, 4),
    ];
    const result = run(before, after);
    expect(result.mismatches).toEqual([]);
    expect(result.rootFindings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('reports stale levels after reparenting with locations for both child and parent', () => {
    const before = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'group', 'root', 2, 2),
      item('nav', 'child', 'root', 2, 3),
    ];
    const after = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'group', 'root', 2, 20),
      item('nav', 'child', 'group', 2, 35, {
        location: { path: 'src/child.tsx', line: 35, column: 4 },
      }),
    ];
    const result = run(before, after);
    expect(result.mismatches).toEqual([
      {
        treeId: 'nav',
        childId: 'child',
        parentId: 'group',
        childLevel: 2,
        parentLevel: 2,
        expectedChildLevel: 3,
        childLocation: { path: 'src/child.tsx', line: 35, column: 4 },
        parentLocation: { path: 'src/tree.tsx', line: 20 },
        beforeParentId: 'root',
        beforeChildLevel: 2,
        beforeParentLevel: 1,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        rule: 'tree-level-parent-fit',
        location: { path: 'src/child.tsx', line: 35, column: 4 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('counts pre-existing mismatches as unchanged instead of reporting them as new', () => {
    const before = [item('nav', 'root', null, 1, 1), item('nav', 'child', 'root', 4, 2)];
    const after = [item('nav', 'root', null, 1, 1), item('nav', 'child', 'root', 5, 2)];
    const result = run(before, after);
    expect(result.mismatches).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unchangedMismatches).toBe(1);
  });

  it('handles explicit root levels separately from parent-child mismatches', () => {
    const before = [
      item('nav', 'root-a', null, 1, 1),
      item('nav', 'root-b', null, 2, 2),
      item('nav', 'child', 'root-a', 2, 3),
    ];
    const after = [
      item('nav', 'root-a', null, 2, 10),
      item('nav', 'root-b', null, 3, 20),
      item('nav', 'child', 'root-a', 3, 30),
    ];
    const result = run(before, after);
    expect(result.mismatches).toEqual([]);
    expect(result.rootFindings).toEqual([
      {
        treeId: 'nav',
        id: 'root-a',
        level: 2,
        expectedLevel: 1,
        location: { path: 'src/tree.tsx', line: 10 },
        beforeLevel: 1,
        beforeParentId: null,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.unchangedRootIssues).toBe(1);
  });

  it('keeps cycles unassessed without looping or reporting false mismatches', () => {
    const before = [
      item('nav', 'a', 'b', 2, 1),
      item('nav', 'b', 'a', 2, 2),
      item('nav', 'c', 'a', 3, 3),
      item('nav', 'self', 'self', 1, 4),
    ];
    const after = [
      item('nav', 'a', 'b', 5, 1),
      item('nav', 'b', 'a', 2, 2),
      item('nav', 'c', 'a', 9, 3),
      item('nav', 'self', 'self', 4, 4),
    ];
    const result = run(before, after);
    expect(result.mismatches).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unassessed).toEqual([
      { treeId: 'nav', id: 'a', side: 'after', reason: 'cycle' },
      { treeId: 'nav', id: 'b', side: 'after', reason: 'cycle' },
      { treeId: 'nav', id: 'c', side: 'after', reason: 'cycle' },
      { treeId: 'nav', id: 'self', side: 'after', reason: 'cycle' },
    ]);
  });

  it('marks duplicate IDs within one tree unassessed and isolates separate tree scopes', () => {
    const before = [
      item('tree-a', 'root', null, 1, 1),
      item('tree-a', 'dup', 'root', 2, 2),
      item('tree-a', 'child', 'dup', 3, 3),
      item('tree-b', 'root', null, 1, 10),
      item('tree-b', 'dup', 'root', 2, 11),
      item('tree-b', 'child', 'dup', 3, 12),
    ];
    const after = [
      item('tree-a', 'root', null, 1, 1),
      item('tree-a', 'dup', 'root', 2, 2),
      item('tree-a', 'dup', 'root', 4, 4),
      item('tree-a', 'child', 'dup', 3, 3),
      item('tree-b', 'root', null, 1, 10),
      item('tree-b', 'dup', 'root', 2, 11),
      item('tree-b', 'child', 'root', 3, 12),
    ];
    const result = run(before, after);
    expect(result.mismatches).toEqual([
      {
        treeId: 'tree-b',
        childId: 'child',
        parentId: 'root',
        childLevel: 3,
        parentLevel: 1,
        expectedChildLevel: 2,
        childLocation: { path: 'src/tree.tsx', line: 12 },
        parentLocation: { path: 'src/tree.tsx', line: 10 },
        beforeParentId: 'dup',
        beforeChildLevel: 3,
        beforeParentLevel: 2,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.unassessed).toEqual([
      { treeId: 'tree-a', id: 'child', side: 'after', reason: 'ambiguous_parent' },
      { treeId: 'tree-a', id: 'dup', side: 'after', reason: 'duplicate_id' },
    ]);
  });

  it('keeps separate tree scopes isolated when parent ID exists only in another tree', () => {
    const before = [
      item('tree-a', 'root', null, 1, 1),
      item('tree-a', 'leaf', 'root', 2, 2),
      item('tree-b', 'other', null, 1, 3),
    ];
    const after = [
      item('tree-a', 'root', null, 1, 1),
      item('tree-a', 'leaf', 'other', 5, 2),
      item('tree-b', 'other', null, 1, 3),
    ];
    const result = run(before, after);
    expect(result.mismatches).toEqual([]);
    expect(result.unassessed).toEqual([
      { treeId: 'tree-a', id: 'leaf', side: 'after', reason: 'missing_parent' },
    ]);
  });

  it('keeps implicit, virtualized, incomplete, and uncertain parentage unassessed', () => {
    const before = [
      item('t', 'root', null, 1, 1),
      item('t', 'implicit', 'root', 2, 2),
      item('t', 'virt', 'root', 2, 3),
      item('t', 'uncertain', 'root', 2, 4),
      item('t-inc', 'r', null, 1, 10, { complete: false }),
      item('t-inc', 'c', 'r', 2, 11, { complete: false }),
    ];
    const after = [
      item('t', 'root', null, 1, 1),
      item('t', 'implicit', 'root', undefined, 2),
      item('t', 'virt', 'root', 5, 3, { virtualized: true }),
      item('t', 'uncertain', 'root', 5, 4, { parentUncertain: true }),
      item('t-inc', 'r', null, 1, 10, { complete: false }),
      item('t-inc', 'c', 'r', 9, 11, { complete: false }),
    ];
    const result = run(before, after);
    expect(result.mismatches).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unassessed).toEqual([
      { treeId: 't', id: 'implicit', side: 'after', reason: 'implicit_level' },
      { treeId: 't', id: 'uncertain', side: 'after', reason: 'uncertain_parent' },
      { treeId: 't', id: 'virt', side: 'after', reason: 'virtualized' },
      { treeId: 't-inc', id: 'c', side: 'after', reason: 'incomplete_tree' },
      { treeId: 't-inc', id: 'r', side: 'after', reason: 'incomplete_tree' },
    ]);
  });

  it('does not claim a new mismatch when prior snapshot was unassessed', () => {
    const before = [
      item('t', 'root', null, 1, 1, { complete: false }),
      item('t', 'child', 'root', 2, 2, { complete: false }),
    ];
    const after = [item('t', 'root', null, 1, 1), item('t', 'child', 'root', 5, 2)];
    const result = run(before, after);
    expect(result.mismatches).toEqual([]);
    expect(result.unassessed).toEqual([
      { treeId: 't', id: 'child', side: 'before', reason: 'prior_unassessed' },
    ]);
  });

  it('keeps unmapped rules explicitly unmapped using caller metadata only', () => {
    const before = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'group', 'root', 2, 2),
      item('nav', 'child', 'root', 2, 3, { rule: 'custom-unmapped' }),
    ];
    const after = [
      item('nav', 'root', null, 1, 1),
      item('nav', 'group', 'root', 2, 2),
      item('nav', 'child', 'group', 2, 3, { rule: 'custom-unmapped' }),
    ];
    const result = run(before, after);
    expect(result.diagnostics).toEqual([
      {
        rule: 'custom-unmapped',
        location: { path: 'src/tree.tsx', line: 3 },
        mapping: 'unmapped',
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('produces deterministic output regardless of observation order', () => {
    const before = [
      item('z', 'root', null, 1, 1),
      item('z', 'group', 'root', 2, 2),
      item('z', 'child', 'root', 2, 3),
      item('a', 'root', null, 1, 10),
      item('a', 'group', 'root', 2, 11),
      item('a', 'child', 'root', 2, 12),
    ];
    const after = [
      item('z', 'root', null, 1, 1),
      item('z', 'group', 'root', 2, 2),
      item('z', 'child', 'group', 2, 3),
      item('a', 'root', null, 1, 10),
      item('a', 'group', 'root', 2, 11),
      item('a', 'child', 'group', 2, 12),
    ];
    const first = run(before, after);
    const second = run([...before].reverse(), [...after].reverse());
    expect(second).toEqual(first);
    expect(first.mismatches.map((entry) => entry.treeId)).toEqual(['a', 'z']);
  });

  it('rejects invalid inputs, sparse arrays, and snapshots above the observation limit', () => {
    const valid = [item('nav', 'root', null, 1, 1)];
    expect(() =>
      run(valid, valid, {
        status: 'unexecuted' as 'executed',
        tool: 'tree-lint',
        toolVersion: '1.0.0',
      }),
    ).toThrow('invalid normalized input');
    expect(() => run([item('bad id', 'root', null, 1, 1)], [])).toThrow('invalid normalized input');
    expect(() => run([item('nav', 'root', null, 0, 1)], [])).toThrow('invalid normalized input');
    expect(() => run([item('nav', 'root', null, 1.5, 1)], [])).toThrow('invalid normalized input');
    expect(() =>
      run([item('nav', 'root', null, 1, 1, { location: { path: '../escape.tsx', line: 1 } })], []),
    ).toThrow('invalid normalized input');

    const sparse = new Array<AriaTreeItemObservation>(1);
    expect(() => run(sparse, [])).toThrow('invalid normalized input');

    const oversized = Array.from({ length: 1001 }, (_, index) =>
      item('nav', `node-${index}`, null, 1, index + 1),
    );
    expect(() => run(oversized, [])).toThrow('invalid normalized input');
  });
});
