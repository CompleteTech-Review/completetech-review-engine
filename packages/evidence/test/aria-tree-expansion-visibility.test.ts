import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ARIA_TREE_EXPANSION_VISIBILITY_MAX_CHARACTERS,
  ARIA_TREE_EXPANSION_VISIBILITY_MAX_NODES_PER_TREE,
  ARIA_TREE_EXPANSION_VISIBILITY_MAX_OWNERS_PER_NODE,
  ARIA_TREE_EXPANSION_VISIBILITY_MAX_PATH_DEPTH,
  ARIA_TREE_EXPANSION_VISIBILITY_MAX_TOTAL_NODES,
  ARIA_TREE_EXPANSION_VISIBILITY_MAX_TREES,
  ARIA_TREE_EXPANSION_VISIBILITY_RULE,
  ARIA_TREE_EXPANSION_VISIBILITY_VERSION,
  compareAriaTreeExpansionVisibility,
  type AriaTreeExpansionVisibilityDiagnostic,
  type AriaTreeExpansionVisibilityInconclusive,
  type AriaTreeNodeObservation,
  type AriaTreeObservation,
  type AriaTreeSnapshot,
} from '../src/aria-tree-expansion-visibility.js';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';

const PROVENANCE: AriaExecutionProvenance = {
  status: 'executed',
  tool: 'accessfirst-tree-static',
  toolVersion: '1.0.0',
};

const MAPPINGS: { readonly version: string; readonly rules: readonly AriaRuleMapping[] } = {
  version: 'wcag-2.2-aria-tree-v1',
  rules: [
    {
      tool: 'accessfirst-tree-static',
      toolVersion: '1.0.0',
      rule: ARIA_TREE_EXPANSION_VISIBILITY_RULE,
      findingType: 'aria',
      wcag: ['1.3.1', '4.1.2'],
    },
  ],
};

function makeNode(
  overrides: Partial<AriaTreeNodeObservation> &
    Pick<AriaTreeNodeObservation, 'id' | 'role' | 'ownerIds'>,
): AriaTreeNodeObservation {
  return {
    ownership: 'explicit',
    visibility: 'visible',
    location: { path: 'src/Tree.tsx', line: 10, column: 3 },
    ...(overrides.role === 'treeitem' && overrides.expanded === undefined
      ? { expanded: 'unset' as const }
      : {}),
    ...overrides,
  };
}

function makeTree(
  nodes: readonly AriaTreeNodeObservation[],
  overrides: Partial<Omit<AriaTreeObservation, 'nodes'>> = {},
): AriaTreeObservation {
  return {
    document: 'src/Tree.tsx',
    treeScope: 'main',
    treeId: 'tree-1',
    complete: true,
    ...overrides,
    nodes,
  };
}

function makeSnapshot(
  snapshotId: string,
  trees: readonly AriaTreeObservation[],
  complete = true,
): AriaTreeSnapshot {
  return { snapshotId, complete, trees };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function scoreWitnesses(
  actual: readonly AriaTreeExpansionVisibilityDiagnostic[],
  expected: readonly AriaTreeExpansionVisibilityDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex(
      (candidate) => canonical(candidate) === canonical(diagnostic),
    );
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

describe('compareAriaTreeExpansionVisibility', () => {
  it('traces the first hiding group in a nested tree and cites treeitem, child, and group locations', () => {
    const baseNodes: AriaTreeNodeObservation[] = [
      makeNode({
        id: 'root',
        role: 'tree',
        ownerIds: [],
        location: { path: 'src/Nav.tsx', line: 1 },
      }),
      makeNode({
        id: 'branch-a',
        role: 'treeitem',
        ownerIds: ['root'],
        expanded: 'true',
        location: { path: 'src/Nav.tsx', line: 4, column: 3 },
      }),
      makeNode({
        id: 'group-a',
        role: 'group',
        ownerIds: ['branch-a'],
        location: { path: 'src/Nav.tsx', line: 6, column: 5 },
      }),
      makeNode({
        id: 'branch-b',
        role: 'treeitem',
        ownerIds: ['group-a'],
        expanded: 'true',
        location: { path: 'src/Nav.tsx', line: 8, column: 7 },
      }),
      makeNode({
        id: 'group-b-visible',
        role: 'group',
        ownerIds: ['branch-b'],
        location: { path: 'src/Nav.tsx', line: 10, column: 9 },
      }),
      makeNode({
        id: 'group-b-first-hidden',
        role: 'group',
        ownerIds: ['group-b-visible'],
        location: { path: 'src/Nav.tsx', line: 12, column: 11 },
      }),
      makeNode({
        id: 'group-b-second-hidden',
        role: 'group',
        ownerIds: ['group-b-first-hidden'],
        location: { path: 'src/Nav.tsx', line: 14, column: 13 },
      }),
      makeNode({
        id: 'leaf-c',
        role: 'treeitem',
        ownerIds: ['group-b-second-hidden'],
        expanded: 'unset',
        location: { path: 'src/Nav.tsx', line: 16, column: 15 },
      }),
    ];

    const headNodes = baseNodes.map((node) =>
      node.id === 'group-b-first-hidden' || node.id === 'group-b-second-hidden'
        ? { ...node, visibility: 'hidden' as const }
        : node,
    );

    const result = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Nav.tsx' })]),
      after: makeSnapshot('head', [makeTree(headNodes, { document: 'src/Nav.tsx' })]),
    });

    expect(result).toEqual({
      validatorVersion: ARIA_TREE_EXPANSION_VISIBILITY_VERSION,
      mappingVersion: 'wcag-2.2-aria-tree-v1',
      rule: ARIA_TREE_EXPANSION_VISIBILITY_RULE,
      status: 'complete',
      evidenceCeiling: 'static_tool',
      inconclusive: [],
      diagnostics: [
        {
          rule: ARIA_TREE_EXPANSION_VISIBILITY_RULE,
          mapping: 'mapped',
          findingType: 'aria',
          wcag: ['1.3.1', '4.1.2'],
          document: 'src/Nav.tsx',
          treeScope: 'main',
          treeId: 'tree-1',
          treeitemId: 'branch-b',
          childId: 'leaf-c',
          hidingGroupId: 'group-b-first-hidden',
          location: { path: 'src/Nav.tsx', line: 8, column: 7 },
          treeitemLocation: { path: 'src/Nav.tsx', line: 8, column: 7 },
          childLocation: { path: 'src/Nav.tsx', line: 16, column: 15 },
          hidingGroupLocation: { path: 'src/Nav.tsx', line: 12, column: 11 },
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('flags only the hidden sibling while keeping an exposed sibling clean', () => {
    const baseNodes: AriaTreeNodeObservation[] = [
      makeNode({
        id: 'root',
        role: 'tree',
        ownerIds: [],
        location: { path: 'src/Sib.tsx', line: 1 },
      }),
      makeNode({
        id: 'parent',
        role: 'treeitem',
        ownerIds: ['root'],
        expanded: 'true',
        location: { path: 'src/Sib.tsx', line: 4 },
      }),
      makeNode({
        id: 'group-visible',
        role: 'group',
        ownerIds: ['parent'],
        location: { path: 'src/Sib.tsx', line: 6 },
      }),
      makeNode({
        id: 'sibling-open',
        role: 'treeitem',
        ownerIds: ['group-visible'],
        location: { path: 'src/Sib.tsx', line: 8 },
      }),
      makeNode({
        id: 'group-hidden',
        role: 'group',
        ownerIds: ['parent'],
        location: { path: 'src/Sib.tsx', line: 12 },
      }),
      makeNode({
        id: 'sibling-hidden',
        role: 'treeitem',
        ownerIds: ['group-hidden'],
        location: { path: 'src/Sib.tsx', line: 14 },
      }),
    ];

    const headNodes = baseNodes.map((node) =>
      node.id === 'group-hidden' ? { ...node, visibility: 'hidden' as const } : node,
    );

    const result = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Sib.tsx' })]),
      after: makeSnapshot('head', [makeTree(headNodes, { document: 'src/Sib.tsx' })]),
    });

    expect(result.status).toBe('complete');
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      treeitemId: 'parent',
      childId: 'sibling-hidden',
      hidingGroupId: 'group-hidden',
      treeitemLocation: { path: 'src/Sib.tsx', line: 4 },
      childLocation: { path: 'src/Sib.tsx', line: 14 },
      hidingGroupLocation: { path: 'src/Sib.tsx', line: 12 },
    });
  });

  it('excludes legitimate collapsed branches including a collapsed intermediate treeitem', () => {
    const baseNodes: AriaTreeNodeObservation[] = [
      makeNode({
        id: 'root',
        role: 'tree',
        ownerIds: [],
        location: { path: 'src/Col.tsx', line: 1 },
      }),
      makeNode({
        id: 'outer',
        role: 'treeitem',
        ownerIds: ['root'],
        expanded: 'true',
        location: { path: 'src/Col.tsx', line: 4 },
      }),
      makeNode({
        id: 'g-outer',
        role: 'group',
        ownerIds: ['outer'],
        location: { path: 'src/Col.tsx', line: 6 },
      }),
      makeNode({
        id: 'middle',
        role: 'treeitem',
        ownerIds: ['g-outer'],
        expanded: 'true',
        location: { path: 'src/Col.tsx', line: 8 },
      }),
      makeNode({
        id: 'g-middle',
        role: 'group',
        ownerIds: ['middle'],
        location: { path: 'src/Col.tsx', line: 10 },
      }),
      makeNode({
        id: 'inner',
        role: 'treeitem',
        ownerIds: ['g-middle'],
        expanded: 'true',
        location: { path: 'src/Col.tsx', line: 12 },
      }),
      makeNode({
        id: 'g-inner',
        role: 'group',
        ownerIds: ['inner'],
        location: { path: 'src/Col.tsx', line: 14 },
      }),
      makeNode({
        id: 'leaf',
        role: 'treeitem',
        ownerIds: ['g-inner'],
        location: { path: 'src/Col.tsx', line: 16 },
      }),
    ];

    // middle becomes collapsed while outer and inner remain expanded=true and groups become hidden.
    const headNodes = baseNodes.map((node) => {
      if (node.id === 'middle') return { ...node, expanded: 'false' as const };
      if (node.id === 'g-middle' || node.id === 'g-inner')
        return { ...node, visibility: 'hidden' as const };
      return node;
    });

    const result = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Col.tsx' })]),
      after: makeSnapshot('head', [makeTree(headNodes, { document: 'src/Col.tsx' })]),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('excludes children moved to another parent treeitem or another tree', () => {
    const baseTree = makeTree(
      [
        makeNode({
          id: 'root',
          role: 'tree',
          ownerIds: [],
          location: { path: 'src/Move.tsx', line: 1 },
        }),
        makeNode({
          id: 'p1',
          role: 'treeitem',
          ownerIds: ['root'],
          expanded: 'true',
          location: { path: 'src/Move.tsx', line: 4 },
        }),
        makeNode({
          id: 'g1',
          role: 'group',
          ownerIds: ['p1'],
          location: { path: 'src/Move.tsx', line: 6 },
        }),
        makeNode({
          id: 'moved-child',
          role: 'treeitem',
          ownerIds: ['g1'],
          location: { path: 'src/Move.tsx', line: 8 },
        }),
        makeNode({
          id: 'p2',
          role: 'treeitem',
          ownerIds: ['root'],
          expanded: 'true',
          location: { path: 'src/Move.tsx', line: 12 },
        }),
        makeNode({
          id: 'g2',
          role: 'group',
          ownerIds: ['p2'],
          location: { path: 'src/Move.tsx', line: 14 },
        }),
      ],
      { document: 'src/Move.tsx' },
    );

    const headTree = makeTree(
      [
        makeNode({
          id: 'root',
          role: 'tree',
          ownerIds: [],
          location: { path: 'src/Move.tsx', line: 1 },
        }),
        makeNode({
          id: 'p1',
          role: 'treeitem',
          ownerIds: ['root'],
          expanded: 'true',
          location: { path: 'src/Move.tsx', line: 4 },
        }),
        makeNode({
          id: 'g1',
          role: 'group',
          ownerIds: ['p1'],
          location: { path: 'src/Move.tsx', line: 6 },
        }),
        makeNode({
          id: 'p2',
          role: 'treeitem',
          ownerIds: ['root'],
          expanded: 'true',
          location: { path: 'src/Move.tsx', line: 12 },
        }),
        makeNode({
          id: 'g2',
          role: 'group',
          ownerIds: ['p2'],
          visibility: 'hidden',
          location: { path: 'src/Move.tsx', line: 14 },
        }),
        makeNode({
          id: 'moved-child',
          role: 'treeitem',
          ownerIds: ['g2'],
          location: { path: 'src/Move.tsx', line: 16 },
        }),
      ],
      { document: 'src/Move.tsx' },
    );

    const result = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [baseTree]),
      after: makeSnapshot('head', [headTree]),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('isolates multiple trees with repeated local identifiers in the same document and scope', () => {
    const buildTree = (treeId: string, baseLine: number, hideGroup: boolean) =>
      makeTree(
        [
          makeNode({
            id: 'root',
            role: 'tree',
            ownerIds: [],
            location: { path: 'src/Multi.tsx', line: baseLine },
          }),
          makeNode({
            id: 'branch',
            role: 'treeitem',
            ownerIds: ['root'],
            expanded: 'true',
            location: { path: 'src/Multi.tsx', line: baseLine + 2 },
          }),
          makeNode({
            id: 'group',
            role: 'group',
            ownerIds: ['branch'],
            visibility: hideGroup ? 'hidden' : 'visible',
            location: { path: 'src/Multi.tsx', line: baseLine + 4 },
          }),
          makeNode({
            id: 'leaf',
            role: 'treeitem',
            ownerIds: ['group'],
            location: { path: 'src/Multi.tsx', line: baseLine + 6 },
          }),
        ],
        { document: 'src/Multi.tsx', treeScope: 'main', treeId },
      );

    const result = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [
        buildTree('tree-a', 10, false),
        buildTree('tree-b', 40, false),
      ]),
      after: makeSnapshot('head', [buildTree('tree-a', 10, false), buildTree('tree-b', 40, true)]),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      treeId: 'tree-b',
      treeitemId: 'branch',
      childId: 'leaf',
      hidingGroupId: 'group',
      treeitemLocation: { path: 'src/Multi.tsx', line: 42 },
      hidingGroupLocation: { path: 'src/Multi.tsx', line: 44 },
      childLocation: { path: 'src/Multi.tsx', line: 46 },
    });
  });

  it('returns inconclusive for ownership ambiguity, missing owners, and ownership cycles', () => {
    const baseNodes: AriaTreeNodeObservation[] = [
      makeNode({
        id: 'root',
        role: 'tree',
        ownerIds: [],
        location: { path: 'src/Own.tsx', line: 1 },
      }),
      makeNode({
        id: 'branch',
        role: 'treeitem',
        ownerIds: ['root'],
        expanded: 'true',
        location: { path: 'src/Own.tsx', line: 4 },
      }),
      makeNode({
        id: 'g1',
        role: 'group',
        ownerIds: ['branch'],
        location: { path: 'src/Own.tsx', line: 6 },
      }),
      makeNode({
        id: 'g2',
        role: 'group',
        ownerIds: ['branch'],
        location: { path: 'src/Own.tsx', line: 8 },
      }),
      makeNode({
        id: 'c-ambig',
        role: 'treeitem',
        ownerIds: ['g1'],
        location: { path: 'src/Own.tsx', line: 10 },
      }),
      makeNode({
        id: 'c-missing',
        role: 'treeitem',
        ownerIds: ['g1'],
        location: { path: 'src/Own.tsx', line: 12 },
      }),
      makeNode({
        id: 'c-cycle',
        role: 'treeitem',
        ownerIds: ['g2'],
        location: { path: 'src/Own.tsx', line: 14 },
      }),
    ];

    const headNodes: AriaTreeNodeObservation[] = [
      makeNode({
        id: 'root',
        role: 'tree',
        ownerIds: [],
        location: { path: 'src/Own.tsx', line: 1 },
      }),
      makeNode({
        id: 'branch',
        role: 'treeitem',
        ownerIds: ['root'],
        expanded: 'true',
        location: { path: 'src/Own.tsx', line: 4 },
      }),
      makeNode({
        id: 'g1',
        role: 'group',
        ownerIds: ['branch'],
        visibility: 'hidden',
        location: { path: 'src/Own.tsx', line: 6 },
      }),
      makeNode({
        id: 'g2',
        role: 'group',
        ownerIds: ['c-cycle'],
        visibility: 'hidden',
        location: { path: 'src/Own.tsx', line: 8 },
      }),
      makeNode({
        id: 'c-ambig',
        role: 'treeitem',
        ownerIds: ['g1', 'g2'],
        ownership: 'explicit',
        location: { path: 'src/Own.tsx', line: 10 },
      }),
      makeNode({
        id: 'c-missing',
        role: 'treeitem',
        ownerIds: ['nonexistent-group'],
        location: { path: 'src/Own.tsx', line: 12 },
      }),
      makeNode({
        id: 'c-cycle',
        role: 'treeitem',
        ownerIds: ['g2'],
        location: { path: 'src/Own.tsx', line: 14 },
      }),
    ];

    const result = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Own.tsx' })]),
      after: makeSnapshot('head', [makeTree(headNodes, { document: 'src/Own.tsx' })]),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        status: 'inconclusive',
        side: 'after',
        document: 'src/Own.tsx',
        treeScope: 'main',
        treeId: 'tree-1',
        childId: 'c-ambig',
        location: { path: 'src/Own.tsx', line: 10 },
        reason: 'ownership_ambiguity',
        nodeId: 'c-ambig',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        status: 'inconclusive',
        side: 'after',
        document: 'src/Own.tsx',
        treeScope: 'main',
        treeId: 'tree-1',
        childId: 'c-missing',
        location: { path: 'src/Own.tsx', line: 12 },
        reason: 'missing_owner',
        nodeId: 'c-missing',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        status: 'inconclusive',
        side: 'after',
        document: 'src/Own.tsx',
        treeScope: 'main',
        treeId: 'tree-1',
        childId: 'c-cycle',
        location: { path: 'src/Own.tsx', line: 14 },
        reason: 'ownership_cycle',
        nodeId: 'c-cycle',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('returns inconclusive for incomplete visibility chains, unknown expanded state, and incomplete trees', () => {
    const baseNodes: AriaTreeNodeObservation[] = [
      makeNode({
        id: 'root',
        role: 'tree',
        ownerIds: [],
        location: { path: 'src/Inc.tsx', line: 1 },
      }),
      makeNode({
        id: 'branch',
        role: 'treeitem',
        ownerIds: ['root'],
        expanded: 'true',
        location: { path: 'src/Inc.tsx', line: 4 },
      }),
      makeNode({
        id: 'g-outer',
        role: 'group',
        ownerIds: ['branch'],
        location: { path: 'src/Inc.tsx', line: 6 },
      }),
      makeNode({
        id: 'g-inner',
        role: 'group',
        ownerIds: ['g-outer'],
        location: { path: 'src/Inc.tsx', line: 8 },
      }),
      makeNode({
        id: 'leaf',
        role: 'treeitem',
        ownerIds: ['g-inner'],
        location: { path: 'src/Inc.tsx', line: 10 },
      }),
    ];

    // Unknown visibility after a hidden outer group still renders the visibility chain incomplete.
    const headPartialVis = baseNodes.map((node) => {
      if (node.id === 'g-outer') return { ...node, visibility: 'hidden' as const };
      if (node.id === 'g-inner') return { ...node, visibility: 'unknown' as const };
      return node;
    });

    const visResult = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Inc.tsx' })]),
      after: makeSnapshot('head', [makeTree(headPartialVis, { document: 'src/Inc.tsx' })]),
    });

    expect(visResult.status).toBe('inconclusive');
    expect(visResult.diagnostics).toEqual([]);
    expect(visResult.inconclusive).toMatchObject([
      {
        status: 'inconclusive',
        side: 'after',
        childId: 'leaf',
        reason: 'incomplete_visibility_chain',
        nodeId: 'g-inner',
      },
    ]);

    // Unset expanded state on ancestor treeitem is inconclusive.
    const headUnsetExpanded = baseNodes.map((node) => {
      if (node.id === 'branch') return { ...node, expanded: 'unset' as const };
      if (node.id === 'g-outer') return { ...node, visibility: 'hidden' as const };
      return node;
    });
    const expResult = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Inc.tsx' })]),
      after: makeSnapshot('head', [makeTree(headUnsetExpanded, { document: 'src/Inc.tsx' })]),
    });
    expect(expResult.status).toBe('inconclusive');
    expect(expResult.diagnostics).toEqual([]);
    expect(expResult.inconclusive).toMatchObject([
      {
        side: 'after',
        childId: 'leaf',
        reason: 'unknown_expanded_state',
        nodeId: 'branch',
      },
    ]);

    // Incomplete tree flag prevents definite defect or clean claim.
    const incompleteTreeResult = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Inc.tsx' })]),
      after: makeSnapshot('head', [
        makeTree(
          baseNodes.map((node) =>
            node.id === 'g-outer' ? { ...node, visibility: 'hidden' as const } : node,
          ),
          { document: 'src/Inc.tsx', complete: false },
        ),
      ]),
    });
    expect(incompleteTreeResult.status).toBe('inconclusive');
    expect(incompleteTreeResult.diagnostics).toEqual([]);
    expect(incompleteTreeResult.inconclusive).toMatchObject([
      { side: 'after', childId: 'leaf', reason: 'incomplete_tree' },
    ]);
  });

  it('keeps unmapped rules visible without inventing WCAG criteria and respects clean exclusions', () => {
    const baseNodes: AriaTreeNodeObservation[] = [
      makeNode({
        id: 'root',
        role: 'tree',
        ownerIds: [],
        location: { path: 'src/Map.tsx', line: 1 },
      }),
      makeNode({
        id: 'branch',
        role: 'treeitem',
        ownerIds: ['root'],
        expanded: 'true',
        location: { path: 'src/Map.tsx', line: 4 },
      }),
      makeNode({
        id: 'g1',
        role: 'group',
        ownerIds: ['branch'],
        location: { path: 'src/Map.tsx', line: 6 },
      }),
      makeNode({
        id: 'leaf-hit',
        role: 'treeitem',
        ownerIds: ['g1'],
        location: { path: 'src/Map.tsx', line: 8 },
      }),
      makeNode({
        id: 'g2',
        role: 'group',
        ownerIds: ['branch'],
        visibility: 'hidden',
        location: { path: 'src/Map.tsx', line: 12 },
      }),
      makeNode({
        id: 'leaf-already-hidden',
        role: 'treeitem',
        ownerIds: ['g2'],
        location: { path: 'src/Map.tsx', line: 14 },
      }),
      makeNode({
        id: 'g3',
        role: 'group',
        ownerIds: ['branch'],
        location: { path: 'src/Map.tsx', line: 18 },
      }),
      makeNode({
        id: 'leaf-self-hidden',
        role: 'treeitem',
        ownerIds: ['g3'],
        location: { path: 'src/Map.tsx', line: 20 },
      }),
    ];

    const headNodes: AriaTreeNodeObservation[] = baseNodes.map((node) => {
      if (node.id === 'g1') return { ...node, visibility: 'hidden' as const };
      if (node.id === 'leaf-self-hidden') return { ...node, visibility: 'hidden' as const };
      return node;
    });

    const input = {
      provenance: PROVENANCE,
      mappings: { version: 'empty-v1', rules: [] },
      before: makeSnapshot('base', [makeTree(baseNodes, { document: 'src/Map.tsx' })]),
      after: makeSnapshot('head', [makeTree(headNodes, { document: 'src/Map.tsx' })]),
    };
    const beforeCopy = structuredClone(input);

    const result = compareAriaTreeExpansionVisibility(input);

    // Input must never be mutated.
    expect(input).toEqual(beforeCopy);
    expect(result.diagnostics).toEqual([
      {
        rule: ARIA_TREE_EXPANSION_VISIBILITY_RULE,
        mapping: 'unmapped',
        wcag: [],
        document: 'src/Map.tsx',
        treeScope: 'main',
        treeId: 'tree-1',
        treeitemId: 'branch',
        childId: 'leaf-hit',
        hidingGroupId: 'g1',
        location: { path: 'src/Map.tsx', line: 4 },
        treeitemLocation: { path: 'src/Map.tsx', line: 4 },
        childLocation: { path: 'src/Map.tsx', line: 8 },
        hidingGroupLocation: { path: 'src/Map.tsx', line: 6 },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('rejects invalid normalized inputs and enforces comparison bounds', () => {
    const validBase = makeSnapshot('base', [
      makeTree([makeNode({ id: 'root', role: 'tree', ownerIds: [] })]),
    ]);

    // Invalid provenance status
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: { status: 'skipped' as 'executed', tool: 't', toolVersion: '1.0.0' },
        mappings: MAPPINGS,
        before: validBase,
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Traversal location path
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', [
          makeTree([
            makeNode({
              id: 'root',
              role: 'tree',
              ownerIds: [],
              location: { path: '../secret.tsx', line: 1 },
            }),
          ]),
        ]),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // expanded on non-treeitem node
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', [
          makeTree([makeNode({ id: 'g', role: 'group', ownerIds: [], expanded: 'true' })]),
        ]),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Duplicate ownerIds on a node
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', [
          makeTree([makeNode({ id: 'item', role: 'treeitem', ownerIds: ['g1', 'g1'] })]),
        ]),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Exceeds MAX_TREES
    const tooManyTrees = Array.from(
      { length: ARIA_TREE_EXPANSION_VISIBILITY_MAX_TREES + 1 },
      (_, idx) => makeTree([], { treeId: `t-${idx}` }),
    );
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', tooManyTrees),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Exceeds MAX_NODES_PER_TREE
    const tooManyNodesInTree = Array.from(
      { length: ARIA_TREE_EXPANSION_VISIBILITY_MAX_NODES_PER_TREE + 1 },
      (_, idx) => makeNode({ id: `n-${idx}`, role: 'other', ownerIds: [] }),
    );
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', [makeTree(tooManyNodesInTree)]),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Exceeds MAX_TOTAL_NODES across multiple trees
    const threeFullTrees = Array.from({ length: 3 }, (_, tIdx) =>
      makeTree(
        Array.from(
          { length: Math.floor(ARIA_TREE_EXPANSION_VISIBILITY_MAX_TOTAL_NODES / 2) },
          (_, nIdx) => makeNode({ id: `n-${nIdx}`, role: 'other', ownerIds: [] }),
        ),
        { treeId: `t-${tIdx}` },
      ),
    );
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', threeFullTrees),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Exceeds MAX_OWNERS_PER_NODE
    const tooManyOwners = Array.from(
      { length: ARIA_TREE_EXPANSION_VISIBILITY_MAX_OWNERS_PER_NODE + 1 },
      (_, idx) => `o-${idx}`,
    );
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', [
          makeTree([makeNode({ id: 'n', role: 'treeitem', ownerIds: tooManyOwners })]),
        ]),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Exceeds MAX_PATH_DEPTH
    const deepNodes: AriaTreeNodeObservation[] = [
      makeNode({ id: 'n-0', role: 'tree', ownerIds: [] }),
    ];
    for (let i = 1; i <= ARIA_TREE_EXPANSION_VISIBILITY_MAX_PATH_DEPTH; i++) {
      deepNodes.push(
        makeNode({
          id: `n-${i}`,
          role: i === ARIA_TREE_EXPANSION_VISIBILITY_MAX_PATH_DEPTH ? 'treeitem' : 'group',
          ownerIds: [`n-${i - 1}`],
        }),
      );
    }
    const deepSnapshot = makeSnapshot('deep', [makeTree(deepNodes)]);
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: deepSnapshot,
        after: deepSnapshot,
      }),
    ).toThrow('invalid normalized input');

    // Control character in treeId
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', [makeTree([], { treeId: 'bad\u0000id' })]),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Sparse array in nodes
    const sparseNodes = new Array<AriaTreeNodeObservation>(2);
    sparseNodes[0] = makeNode({ id: 'root', role: 'tree', ownerIds: [] });
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', [makeTree(sparseNodes)]),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');

    // Exceeds MAX_CHARACTERS
    const longId = 'a'.repeat(500);
    const charTreeCount =
      Math.ceil(ARIA_TREE_EXPANSION_VISIBILITY_MAX_CHARACTERS / (500 * 500)) + 2;
    const hugeNodes = Array.from({ length: 500 }, (_, idx) =>
      makeNode({
        id: `${idx}-${longId.slice(0, 490)}`,
        role: 'other',
        ownerIds: [],
        location: { path: `${'p'.repeat(480)}/${idx}.tsx`, line: 1 },
      }),
    );
    const hugeTrees = Array.from({ length: charTreeCount }, (_, idx) =>
      makeTree(hugeNodes, { treeId: `t-${idx}` }),
    );
    expect(() =>
      compareAriaTreeExpansionVisibility({
        provenance: PROVENANCE,
        mappings: MAPPINGS,
        before: makeSnapshot('base', hugeTrees),
        after: validBase,
      }),
    ).toThrow('invalid normalized input');
  });

  it('handles ambiguity on an intervening group, before-side unknowns, and cross-tree child moves', () => {
    // 1. Ambiguous ownership on an intervening group propagates inconclusive to its child.
    const baseGroupAmbig = makeTree([
      makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
      makeNode({ id: 'b1', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
      makeNode({ id: 'b2', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
      makeNode({ id: 'g-mid', role: 'group', ownerIds: ['b1'] }),
      makeNode({ id: 'leaf', role: 'treeitem', ownerIds: ['g-mid'] }),
    ]);
    const headGroupAmbig = makeTree([
      makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
      makeNode({ id: 'b1', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
      makeNode({ id: 'b2', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
      makeNode({
        id: 'g-mid',
        role: 'group',
        ownerIds: ['b1', 'b2'],
        ownership: 'ambiguous',
        visibility: 'hidden',
      }),
      makeNode({ id: 'leaf', role: 'treeitem', ownerIds: ['g-mid'] }),
    ]);
    const groupAmbigResult = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [baseGroupAmbig]),
      after: makeSnapshot('head', [headGroupAmbig]),
    });
    expect(groupAmbigResult.status).toBe('inconclusive');
    expect(groupAmbigResult.diagnostics).toEqual([]);
    expect(groupAmbigResult.inconclusive).toMatchObject([
      { side: 'after', childId: 'leaf', reason: 'ownership_ambiguity', nodeId: 'g-mid' },
    ]);

    // 2. Before-side unknown visibility yields before-side inconclusive.
    const baseUnknownVis = makeTree([
      makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
      makeNode({ id: 'b1', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
      makeNode({ id: 'g1', role: 'group', ownerIds: ['b1'], visibility: 'unknown' }),
      makeNode({ id: 'leaf', role: 'treeitem', ownerIds: ['g1'] }),
    ]);
    const headHidden = makeTree([
      makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
      makeNode({ id: 'b1', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
      makeNode({ id: 'g1', role: 'group', ownerIds: ['b1'], visibility: 'hidden' }),
      makeNode({ id: 'leaf', role: 'treeitem', ownerIds: ['g1'] }),
    ]);
    const beforeUnknownResult = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [baseUnknownVis]),
      after: makeSnapshot('head', [headHidden]),
    });
    expect(beforeUnknownResult.status).toBe('inconclusive');
    expect(beforeUnknownResult.diagnostics).toEqual([]);
    expect(beforeUnknownResult.inconclusive).toMatchObject([
      { side: 'before', childId: 'leaf', reason: 'incomplete_visibility_chain', nodeId: 'g1' },
    ]);

    // 3. Child moved from tree-1 to tree-2 (where tree-2's group is hidden) is excluded.
    const crossTreeResult = compareAriaTreeExpansionVisibility({
      provenance: PROVENANCE,
      mappings: MAPPINGS,
      before: makeSnapshot('base', [
        makeTree(
          [
            makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
            makeNode({ id: 'b1', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
            makeNode({ id: 'g1', role: 'group', ownerIds: ['b1'] }),
            makeNode({ id: 'moved', role: 'treeitem', ownerIds: ['g1'] }),
          ],
          { treeId: 'tree-1' },
        ),
        makeTree(
          [
            makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
            makeNode({ id: 'b2', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
            makeNode({ id: 'g2', role: 'group', ownerIds: ['b2'] }),
          ],
          { treeId: 'tree-2' },
        ),
      ]),
      after: makeSnapshot('head', [
        makeTree(
          [
            makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
            makeNode({ id: 'b1', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
            makeNode({ id: 'g1', role: 'group', ownerIds: ['b1'] }),
          ],
          { treeId: 'tree-1' },
        ),
        makeTree(
          [
            makeNode({ id: 'root', role: 'tree', ownerIds: [] }),
            makeNode({ id: 'b2', role: 'treeitem', ownerIds: ['root'], expanded: 'true' }),
            makeNode({ id: 'g2', role: 'group', ownerIds: ['b2'], visibility: 'hidden' }),
            makeNode({ id: 'moved', role: 'treeitem', ownerIds: ['g2'] }),
          ],
          { treeId: 'tree-2' },
        ),
      ]),
    });
    expect(crossTreeResult.status).toBe('complete');
    expect(crossTreeResult.diagnostics).toEqual([]);
    expect(crossTreeResult.inconclusive).toEqual([]);
  });
});

interface CorpusCase {
  readonly id: string;
  readonly classification: 'clean' | 'defect' | 'unknown';
  readonly before: AriaTreeSnapshot;
  readonly after: AriaTreeSnapshot;
  readonly expectedDiagnostics: readonly AriaTreeExpansionVisibilityDiagnostic[];
  readonly expectedInconclusive: readonly AriaTreeExpansionVisibilityInconclusive[];
}

interface Corpus {
  readonly version: number;
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/aria-tree-expansion-visibility-v1/corpus.json',
    import.meta.url,
  ),
);

const REQUIRED_CASE_IDS = [
  'nested-tree-first-hiding-group',
  'one-hidden-sibling',
  'collapsed-intermediate-treeitem',
  'child-moved-to-another-parent',
  'multiple-trees-repeated-local-ids',
  'ownership-ambiguity-unknown',
  'incomplete-visibility-chain-unknown',
  'unknown-expanded-state-unknown',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ARIA tree expansion visibility corpus v1', () => {
  it('replays independent clean, defect, and unknown labels with exact witness precision and recall', () => {
    const corpus = loadCorpus();
    const actualDefects: AriaTreeExpansionVisibilityDiagnostic[] = [];
    const expectedDefects: AriaTreeExpansionVisibilityDiagnostic[] = [];
    let cleanCases = 0;
    let defectCases = 0;
    let unknownCases = 0;
    let inconclusivePaths = 0;

    for (const item of corpus.cases) {
      const result = compareAriaTreeExpansionVisibility({
        provenance: corpus.provenance,
        mappings: corpus.mappings,
        before: item.before,
        after: item.after,
      });

      expect(result.evidenceCeiling).toBe('static_tool');
      expect(result.inconclusive, `${item.id}: inconclusive witness match`).toEqual(
        item.expectedInconclusive,
      );

      if (item.classification === 'unknown') {
        unknownCases++;
        expect(result.status, `${item.id}: unknown path must return inconclusive`).toBe(
          'inconclusive',
        );
        expect(
          result.diagnostics,
          `${item.id}: unknown path must not emit definite defects`,
        ).toEqual([]);
        inconclusivePaths += result.inconclusive.length;
        continue;
      }

      expect(result.status, `${item.id}: conclusive case status`).toBe('complete');
      expect(result.inconclusive, `${item.id}: conclusive case must have no unknowns`).toEqual([]);

      if (item.classification === 'clean') {
        cleanCases++;
        expect(item.expectedDiagnostics, `${item.id}: clean label has no defects`).toEqual([]);
      } else {
        defectCases++;
        expect(
          item.expectedDiagnostics.length,
          `${item.id}: defect label has witnesses`,
        ).toBeGreaterThan(0);
      }

      const caseScore = scoreWitnesses(result.diagnostics, item.expectedDiagnostics);
      expect(caseScore.extras, `${item.id}: extra witnesses`).toBe(0);
      expect(caseScore.misses, `${item.id}: missed witnesses`).toBe(0);

      actualDefects.push(...result.diagnostics);
      expectedDefects.push(...item.expectedDiagnostics);
    }

    const total = scoreWitnesses(actualDefects, expectedDefects);
    console.info('ARIA tree expansion visibility corpus scores', {
      ...total,
      cleanCases,
      defectCases,
      unknownCases,
      inconclusivePaths,
    });

    expect(total).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(cleanCases).toBe(2);
    expect(defectCases).toBe(3);
    expect(unknownCases).toBe(3);
    expect(inconclusivePaths).toBe(3);
  });

  it('penalizes a mutated witness even when total diagnostic counts match', () => {
    const corpus = loadCorpus();
    const actualDefects: AriaTreeExpansionVisibilityDiagnostic[] = [];
    const expectedDefects: AriaTreeExpansionVisibilityDiagnostic[] = [];

    for (const item of corpus.cases) {
      if (item.classification === 'unknown') continue;
      const result = compareAriaTreeExpansionVisibility({
        provenance: corpus.provenance,
        mappings: corpus.mappings,
        before: item.before,
        after: item.after,
      });
      actualDefects.push(...result.diagnostics);
      expectedDefects.push(...item.expectedDiagnostics);
    }

    // Mutate the first hidingGroupId while keeping the exact count of 3 diagnostics.
    const mutated = actualDefects.map((diagnostic, index) =>
      index === 0 ? { ...diagnostic, hidingGroupId: 'group-api-deep' } : diagnostic,
    );
    expect(mutated).toHaveLength(expectedDefects.length);
    expect(scoreWitnesses(mutated, expectedDefects)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
