import { describe, expect, it } from 'vitest';
import {
  evaluateAriaTreeSelection,
  type AriaTreeSelectionNode,
} from '../src/aria-tree-selection.js';

const node = (
  id: string,
  role: AriaTreeSelectionNode['role'],
  owns: string[] = [],
  selected: boolean | undefined = undefined,
  path = `${id}.tsx`,
  extra: Partial<AriaTreeSelectionNode> = {},
): AriaTreeSelectionNode => ({
  id,
  role,
  owns,
  ...(role === 'tree' ? { selectionMode: 'single' as const } : {}),
  location: { path, line: 1 },
  ownershipComplete: true,
  ...(role === 'treeitem'
    ? { ...(selected !== undefined ? { selected } : {}), selectedObserved: selected !== undefined }
    : {}),
  ...extra,
});

const run = (nodes: AriaTreeSelectionNode[]) =>
  evaluateAriaTreeSelection({
    ruleVersion: 'tree-rule-3',
    wcagMappingVersion: 'wcag-map-2',
    nodes,
  });

describe('ARIA tree selection', () => {
  it('reports distinct selected treeitems across multiple groups with sorted locations', () => {
    const result = run([
      node('tree', 'tree', ['group-a', 'group-b']),
      node('group-a', 'group', ['item-z']),
      node('group-b', 'group', ['item-a']),
      node('item-z', 'treeitem', [], true, 'z.tsx'),
      node('item-a', 'treeitem', [], true, 'a.tsx'),
    ]);
    expect(result).toMatchObject({
      status: 'complete',
      ruleVersion: 'tree-rule-3',
      wcagMappingVersion: 'wcag-map-2',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        { code: 'multiple-selected', locations: [{ path: 'a.tsx' }, { path: 'z.tsx' }] },
      ],
    });
  });

  it('isolates nested independent trees and permits declared multiselect trees', () => {
    const nodes = [
      node('outer', 'tree', ['outer-item']),
      node('outer-item', 'treeitem', ['nested-tree'], true),
      node('nested-tree', 'tree', ['nested-item']),
      node('nested-item', 'treeitem', [], true),
      node('multi', 'tree', ['multi-a', 'multi-b'], undefined, 'multi.tsx', {
        selectionMode: 'multiple',
      }),
      node('multi-a', 'treeitem', [], true),
      node('multi-b', 'treeitem', [], true),
    ];
    expect(run(nodes).diagnostics).toEqual([]);
  });

  it('is deterministic when node order changes', () => {
    const nodes = [
      node('tree', 'tree', ['a', 'b']),
      node('a', 'treeitem', [], true),
      node('b', 'treeitem', [], true),
    ];
    expect(run(nodes)).toEqual(run([...nodes].reverse()));
  });

  it('marks duplicate ownership, cycles, missing states and dynamic subtrees incomplete', () => {
    const result = run([
      node('tree', 'tree', ['a', 'b']),
      node('a', 'group', ['item']),
      node('b', 'group', ['item']),
      node('item', 'treeitem', ['tree'], undefined),
      node('dynamic', 'tree', [], undefined, 'dynamic.tsx', { dynamic: true }),
    ]);
    expect(result.status).toBe('incomplete');
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        'ambiguous-ownership',
        'ownership-cycle',
        'missing-selected-state',
        'dynamic-subtree',
      ]),
    );
  });

  it('does not confuse selected state with keyboard focus', () => {
    const result = run([
      node('tree', 'tree', ['focused', 'selected']),
      node('focused', 'treeitem', [], false, 'focused.tsx', { focused: true }),
      node('selected', 'treeitem', [], true, 'selected.tsx', { focused: false }),
    ]);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });
});
