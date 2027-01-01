import { describe, expect, it } from 'vitest';
import {
  inspectAriaTreeActiveBranch,
  type AriaTreeActiveBranchNode,
  type AriaTreeActiveBranchSnapshot,
} from '../src/aria-tree-active-branch.js';

const mapping = { version: 'wcag-2026.1', criteria: ['2.4.3', '4.1.2'] };
const node = (
  id: string,
  parentId: string | null,
  expanded: AriaTreeActiveBranchNode['expanded'] = 'unknown',
  line = 1,
): AriaTreeActiveBranchNode => ({
  id,
  parentId,
  role: 'treeitem',
  expanded,
  location: { path: 'src/tree.tsx', line },
});
const snapshot = (
  nodes: readonly AriaTreeActiveBranchNode[],
  activeNodeId: string,
  extra: Partial<AriaTreeActiveBranchSnapshot> = {},
): AriaTreeActiveBranchSnapshot => ({
  treeId: 'tree',
  complete: true,
  ownershipComplete: true,
  activeNodeId,
  nodes,
  ...extra,
});
const inspect = (before: AriaTreeActiveBranchSnapshot, after: AriaTreeActiveBranchSnapshot) =>
  inspectAriaTreeActiveBranch({ mapping, before, after });

describe('ARIA tree active branch snapshots', () => {
  it('reports an active descendant moved beneath a newly collapsed ancestor with caller mappings', () => {
    const before = snapshot(
      [node('branch', null, 'true', 1), node('leaf', 'branch', 'true', 2)],
      'leaf',
    );
    const after = snapshot(
      [node('branch', null, 'false', 3), node('leaf', 'branch', 'true', 4)],
      'leaf',
    );
    const result = inspect(before, after);
    expect(result.results).toEqual([
      expect.objectContaining({ status: 'violation', cause: 'ancestor_collapsed' }),
    ]);
    expect(result.observations[0]).toMatchObject({
      code: 'active_treeitem_under_collapsed_branch',
      collapsedAncestor: 'branch',
      target: 'leaf',
      controlLocation: { line: 3 },
      targetLocation: { line: 4 },
      wcag: ['2.4.3', '4.1.2'],
      evidenceLevel: 'static_tool',
    });
  });

  it('distinguishes a target that itself becomes collapsed from a closed ancestor', () => {
    const before = snapshot([node('leaf', null, 'true')], 'leaf');
    const after = snapshot([node('leaf', null, 'false', 2)], 'leaf');
    expect(inspect(before, after).results).toMatchObject([
      { status: 'violation', cause: 'active_item_collapsed', collapsedAncestor: 'leaf' },
    ]);
  });

  it('finds the nearest of nested collapsed ancestors and ignores an expanded sibling', () => {
    const tree = [
      node('outer', null, 'false', 1),
      node('inner', 'outer', 'false', 2),
      node('leaf', 'inner', 'true', 3),
      node('sibling', null, 'true', 4),
      node('other', 'sibling', 'true', 5),
    ];
    const result = inspect(snapshot(tree, 'other'), snapshot(tree, 'other'));
    expect(result.results).toEqual([{ tree: 'tree', status: 'matching' }]);
    const nested = inspect(snapshot(tree, 'leaf'), snapshot(tree, 'leaf'));
    expect(nested.observations[0]).toMatchObject({ collapsedAncestor: 'inner' });
  });

  it('tracks reparenting and a moved active selection using resolved paths', () => {
    const before = snapshot(
      [node('open', null, 'true'), node('closed', null, 'true'), node('leaf', 'open', 'true')],
      'leaf',
    );
    const after = snapshot(
      [node('open', null, 'true'), node('closed', null, 'false'), node('leaf', 'closed', 'true')],
      'leaf',
    );
    expect(inspect(before, after).results).toMatchObject([{ status: 'violation' }]);
    const moved = inspect(
      before,
      snapshot([node('open', null, 'true'), node('leaf', 'open', 'true')], 'open'),
    );
    expect(moved.results).toEqual([
      { tree: 'tree', status: 'unknown', reason: 'active_node_changed' },
    ]);
  });

  it('does not infer ownership from incomplete paths and handles cycles as unknown', () => {
    const incomplete = inspect(
      snapshot([node('branch', null, 'true'), node('leaf', 'branch', 'true')], 'leaf'),
      snapshot([node('branch', null, 'false'), node('leaf', 'branch', 'true')], 'leaf', {
        ownershipComplete: false,
      }),
    );
    expect(incomplete.results).toEqual([
      { tree: 'tree', status: 'unknown', reason: 'incomplete_ownership' },
    ]);
    const cyclic = snapshot([node('a', 'b'), node('b', 'a', 'false')], 'a');
    expect(inspect(cyclic, cyclic).results).toEqual([
      { tree: 'tree', status: 'unknown', reason: 'cyclic_ownership' },
    ]);
  });

  it('validates document bounds and mapping values', () => {
    const before = snapshot([node('leaf', null)], 'leaf');
    expect(() =>
      inspectAriaTreeActiveBranch({
        mapping,
        before,
        after: { ...before, nodes: [node('leaf', null, 'true', 0)] },
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectAriaTreeActiveBranch({
        mapping: { version: 'v1', criteria: ['2.4.3', '2.4.3'] },
        before,
        after: before,
      }),
    ).toThrow('invalid normalized input');
  });
});
