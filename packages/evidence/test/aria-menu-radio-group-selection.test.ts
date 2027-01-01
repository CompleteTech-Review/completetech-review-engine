import { describe, expect, it } from 'vitest';
import {
  ARIA_MENU_RADIO_GROUP_SELECTION_RULE,
  ARIA_MENU_RADIO_GROUP_SELECTION_VERSION,
  ARIA_MENU_RADIO_MAX_NODES,
  ARIA_MENU_RADIO_MAX_OWNERSHIP,
  evaluateAriaMenuRadioGroupSelection,
  type AriaMenuItemCheckedState,
  type AriaMenuRadioNode,
  type AriaMenuRadioSnapshot,
  type AriaOwnershipRecord,
} from '../src/aria-menu-radio-group-selection.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-aria',
  toolVersion: '1.4.0',
};

const mappings = {
  version: '2026.2',
  rules: [
    {
      tool: 'accessfirst-aria',
      toolVersion: '1.4.0',
      rule: ARIA_MENU_RADIO_GROUP_SELECTION_RULE,
      findingType: 'aria' as const,
      wcag: ['1.3.1', '4.1.2'],
    },
  ],
};

function node(
  id: string,
  role: string,
  line: number,
  options: {
    ariaChecked?: AriaMenuItemCheckedState;
    path?: string;
    column?: number;
  } = {},
): AriaMenuRadioNode {
  return {
    id,
    role,
    ...(options.ariaChecked === undefined ? {} : { ariaChecked: options.ariaChecked }),
    location: {
      path: options.path ?? 'src/menu.tsx',
      line,
      ...(options.column === undefined ? {} : { column: options.column }),
    },
  };
}

function owns(
  ownerId: string,
  ownedId: string,
  source?: AriaOwnershipRecord['source'],
): AriaOwnershipRecord {
  return source === undefined ? { ownerId, ownedId } : { ownerId, ownedId, source };
}

function snapshot(
  nodes: readonly AriaMenuRadioNode[],
  ownership: readonly AriaOwnershipRecord[],
): AriaMenuRadioSnapshot {
  return { nodes, ownership };
}

describe('ARIA menuitemradio group selection conflicts', () => {
  it('accepts one checked radio item per group with zero diagnostics', () => {
    const base = snapshot(
      [
        node('main-menu', 'menu', 10),
        node('group-sort', 'group', 12),
        node('sort-asc', 'menuitemradio', 13, { ariaChecked: 'true' }),
        node('sort-desc', 'menuitemradio', 14, { ariaChecked: 'false' }),
      ],
      [
        owns('main-menu', 'group-sort', 'dom'),
        owns('group-sort', 'sort-asc', 'dom'),
        owns('group-sort', 'sort-desc', 'dom'),
      ],
    );
    const head = snapshot(
      [
        node('main-menu', 'menu', 10),
        node('group-sort', 'group', 12),
        node('sort-asc', 'menuitemradio', 13, { ariaChecked: 'false' }),
        node('sort-desc', 'menuitemradio', 14, { ariaChecked: 'true' }),
      ],
      [
        owns('main-menu', 'group-sort', 'dom'),
        owns('group-sort', 'sort-asc', 'dom'),
        owns('group-sort', 'sort-desc', 'dom'),
      ],
    );

    const result = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: base,
      after: head,
    });

    expect(result).toEqual({
      validatorVersion: ARIA_MENU_RADIO_GROUP_SELECTION_VERSION,
      mappingVersion: '2026.2',
      rule: ARIA_MENU_RADIO_GROUP_SELECTION_RULE,
      status: 'complete',
      diagnostics: [],
      anomalies: [],
      summary: {
        beforeGroups: 1,
        afterGroups: 1,
        newConflicts: 0,
        preExistingConflicts: 0,
        unknownCheckedItemsBefore: 0,
        unknownCheckedItemsAfter: 0,
        ignoredCheckboxesBefore: 0,
        ignoredCheckboxesAfter: 0,
        deduplicatedEdgesBefore: 0,
        deduplicatedEdgesAfter: 0,
      },
      evidenceCeiling: 'static_tool',
      evidenceClaims: {
        conformance: false,
        browserExecuted: false,
        runtimeInteraction: false,
      },
    });
  });

  it('reports a group newly containing multiple checked radio menu items with deterministic identities and menu', () => {
    const before = snapshot(
      [
        node('view-menu', 'menu', 5),
        node('density-group', 'group', 8),
        node('density-compact', 'menuitemradio', 9, { ariaChecked: 'true' }),
        node('density-cozy', 'menuitemradio', 10, { ariaChecked: 'false' }),
        node('density-wide', 'menuitemradio', 11, { ariaChecked: 'false' }),
      ],
      [
        owns('view-menu', 'density-group'),
        owns('density-group', 'density-wide'),
        owns('density-group', 'density-compact'),
        owns('density-group', 'density-cozy'),
      ],
    );
    const after = snapshot(
      [
        node('view-menu', 'menu', 5),
        node('density-group', 'group', 8),
        node('density-wide', 'menuitemradio', 11, { ariaChecked: 'true' }),
        node('density-compact', 'menuitemradio', 9, { ariaChecked: 'true' }),
        node('density-cozy', 'menuitemradio', 10, { ariaChecked: 'false' }),
      ],
      [
        owns('view-menu', 'density-group'),
        owns('density-group', 'density-wide'),
        owns('density-group', 'density-compact'),
        owns('density-group', 'density-cozy'),
      ],
    );

    const result = evaluateAriaMenuRadioGroupSelection(provenance, mappings, { before, after });

    expect(result.status).toBe('complete');
    expect(result.summary.newConflicts).toBe(1);
    expect(result.summary.preExistingConflicts).toBe(0);
    expect(result.diagnostics).toEqual([
      {
        rule: ARIA_MENU_RADIO_GROUP_SELECTION_RULE,
        location: { path: 'src/menu.tsx', line: 8 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1', '4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
        menuId: 'view-menu',
        menuRole: 'menu',
        menuLocation: { path: 'src/menu.tsx', line: 5 },
        groupId: 'density-group',
        groupKind: 'group',
        checkedItemIds: ['density-compact', 'density-wide'],
        checkedItems: [
          { id: 'density-compact', location: { path: 'src/menu.tsx', line: 9 } },
          { id: 'density-wide', location: { path: 'src/menu.tsx', line: 11 } },
        ],
        beforeCheckedItemIds: ['density-compact'],
      },
    ]);
  });

  it('reports conflicts directly under a menu or newly added group, and skips pre-existing conflicts', () => {
    const before = snapshot(
      [
        node('legacy-menu', 'menu', 1),
        node('legacy-a', 'menuitemradio', 2, { ariaChecked: 'true' }),
        node('legacy-b', 'menuitemradio', 3, { ariaChecked: 'true' }),
        node('direct-menu', 'menubar', 20),
        node('direct-1', 'menuitemradio', 21, { ariaChecked: 'true' }),
        node('direct-2', 'menuitemradio', 22, { ariaChecked: 'false' }),
      ],
      [
        owns('legacy-menu', 'legacy-a'),
        owns('legacy-menu', 'legacy-b'),
        owns('direct-menu', 'direct-1'),
        owns('direct-menu', 'direct-2'),
      ],
    );
    const after = snapshot(
      [
        node('legacy-menu', 'menu', 1),
        node('legacy-a', 'menuitemradio', 2, { ariaChecked: 'true' }),
        node('legacy-b', 'menuitemradio', 3, { ariaChecked: 'true' }),
        node('legacy-c', 'menuitemradio', 4, { ariaChecked: 'true' }),
        node('direct-menu', 'menubar', 20),
        node('direct-1', 'menuitemradio', 21, { ariaChecked: 'true' }),
        node('direct-2', 'menuitemradio', 22, { ariaChecked: 'true' }),
        node('added-group', 'group', 30),
        node('added-1', 'menuitemradio', 31, { ariaChecked: 'true' }),
        node('added-2', 'menuitemradio', 32, { ariaChecked: 'true' }),
      ],
      [
        owns('legacy-menu', 'legacy-a'),
        owns('legacy-menu', 'legacy-b'),
        owns('legacy-menu', 'legacy-c'),
        owns('direct-menu', 'direct-1'),
        owns('direct-menu', 'direct-2'),
        owns('direct-menu', 'added-group'),
        owns('added-group', 'added-1'),
        owns('added-group', 'added-2'),
      ],
    );

    const result = evaluateAriaMenuRadioGroupSelection(provenance, mappings, { before, after });

    expect(result.summary.preExistingConflicts).toBe(1);
    expect(result.summary.newConflicts).toBe(2);
    expect(result.diagnostics.map((d) => [d.menuId, d.menuRole, d.groupId, d.groupKind])).toEqual([
      ['direct-menu', 'menubar', 'added-group', 'group'],
      ['direct-menu', 'menubar', 'direct-menu', 'menu'],
    ]);
    expect(result.diagnostics[0]?.beforeCheckedItemIds).toEqual([]);
    expect(result.diagnostics[1]?.beforeCheckedItemIds).toEqual(['direct-1']);
  });

  it('respects separate group boundaries, nested explicit groups, and transparent wrappers', () => {
    const snap = snapshot(
      [
        node('format-menu', 'menu', 1),
        node('li-direct', 'none', 2),
        node('direct-radio', 'menuitemradio', 3, { ariaChecked: 'true' }),
        node('li-group-a', 'presentation', 5),
        node('group-a', 'group', 6),
        node('wrap-a', 'generic', 7),
        node('a-1', 'menuitemradio', 8, { ariaChecked: 'true' }),
        node('a-2', 'menuitemradio', 9, { ariaChecked: 'false' }),
        node('group-b', 'group', 12),
        node('b-1', 'menuitemradio', 13, { ariaChecked: 'true' }),
        node('nested-group', 'group', 15),
        node('nested-1', 'menuitemradio', 16, { ariaChecked: 'true' }),
      ],
      [
        owns('format-menu', 'li-direct'),
        owns('li-direct', 'direct-radio'),
        owns('format-menu', 'li-group-a'),
        owns('li-group-a', 'group-a'),
        owns('group-a', 'wrap-a'),
        owns('wrap-a', 'a-1'),
        owns('group-a', 'a-2'),
        owns('format-menu', 'group-b'),
        owns('group-b', 'b-1'),
        owns('group-b', 'nested-group'),
        owns('nested-group', 'nested-1'),
      ],
    );

    const result = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot([], []),
      after: snap,
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.summary.afterGroups).toBe(4);
  });

  it('isolates nested submenus from outer menus and groups and attributes submenu conflicts accurately', () => {
    const before = snapshot(
      [
        node('root-menu', 'menu', 1),
        node('root-radio', 'menuitemradio', 2, { ariaChecked: 'true' }),
        node('outer-group', 'group', 4),
        node('outer-radio', 'menuitemradio', 5, { ariaChecked: 'true' }),
        node('submenu-trigger', 'menuitem', 8),
        node('theme-submenu', 'menu', 10),
        node('theme-group', 'group', 11),
        node('theme-light', 'menuitemradio', 12, { ariaChecked: 'true' }),
        node('theme-dark', 'menuitemradio', 13, { ariaChecked: 'false' }),
        node('group-submenu', 'menu', 20),
        node('sub-choice', 'menuitemradio', 21, { ariaChecked: 'true' }),
      ],
      [
        owns('root-menu', 'root-radio'),
        owns('root-menu', 'outer-group'),
        owns('outer-group', 'outer-radio'),
        owns('outer-group', 'group-submenu'),
        owns('group-submenu', 'sub-choice'),
        owns('root-menu', 'submenu-trigger'),
        owns('submenu-trigger', 'theme-submenu'),
        owns('theme-submenu', 'theme-group'),
        owns('theme-group', 'theme-light'),
        owns('theme-group', 'theme-dark'),
      ],
    );
    const after = snapshot(
      [
        ...before.nodes.filter((item) => item.id !== 'theme-dark'),
        node('theme-dark', 'menuitemradio', 13, { ariaChecked: 'true' }),
      ],
      before.ownership,
    );

    const result = evaluateAriaMenuRadioGroupSelection(provenance, mappings, { before, after });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      menuId: 'theme-submenu',
      menuRole: 'menu',
      menuLocation: { path: 'src/menu.tsx', line: 10 },
      groupId: 'theme-group',
      groupKind: 'group',
      location: { path: 'src/menu.tsx', line: 11 },
      checkedItemIds: ['theme-dark', 'theme-light'],
      beforeCheckedItemIds: ['theme-light'],
    });
  });

  it('handles a checked item moved between groups across conflict, safe, and resolving moves', () => {
    const conflictMove = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('editor-menu', 'menu', 1),
          node('group-1', 'group', 2),
          node('group-2', 'group', 10),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 11, { ariaChecked: 'true' }),
        ],
        [
          owns('editor-menu', 'group-1'),
          owns('editor-menu', 'group-2'),
          owns('group-1', 'r1'),
          owns('group-2', 'r2'),
        ],
      ),
      after: snapshot(
        [
          node('editor-menu', 'menu', 1),
          node('group-1', 'group', 2),
          node('group-2', 'group', 10),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 4, { ariaChecked: 'true' }),
        ],
        [
          owns('editor-menu', 'group-1'),
          owns('editor-menu', 'group-2'),
          owns('group-1', 'r1'),
          owns('group-1', 'r2'),
        ],
      ),
    });

    expect(conflictMove.diagnostics).toHaveLength(1);
    expect(conflictMove.diagnostics[0]).toMatchObject({
      menuId: 'editor-menu',
      groupId: 'group-1',
      checkedItemIds: ['r1', 'r2'],
      beforeCheckedItemIds: ['r1'],
    });

    const safeMove = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('editor-menu', 'menu', 1),
          node('group-1', 'group', 2),
          node('group-2', 'group', 10),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 11, { ariaChecked: 'false' }),
        ],
        [
          owns('editor-menu', 'group-1'),
          owns('editor-menu', 'group-2'),
          owns('group-1', 'r1'),
          owns('group-2', 'r2'),
        ],
      ),
      after: snapshot(
        [
          node('editor-menu', 'menu', 1),
          node('group-1', 'group', 2),
          node('group-2', 'group', 10),
          node('r1', 'menuitemradio', 12, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 11, { ariaChecked: 'false' }),
        ],
        [
          owns('editor-menu', 'group-1'),
          owns('editor-menu', 'group-2'),
          owns('group-2', 'r1'),
          owns('group-2', 'r2'),
        ],
      ),
    });

    expect(safeMove.diagnostics).toEqual([]);

    const resolvingMove = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('editor-menu', 'menu', 1),
          node('group-1', 'group', 2),
          node('group-2', 'group', 10),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 4, { ariaChecked: 'true' }),
        ],
        [
          owns('editor-menu', 'group-1'),
          owns('editor-menu', 'group-2'),
          owns('group-1', 'r1'),
          owns('group-1', 'r2'),
        ],
      ),
      after: snapshot(
        [
          node('editor-menu', 'menu', 1),
          node('group-1', 'group', 2),
          node('group-2', 'group', 10),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 11, { ariaChecked: 'true' }),
        ],
        [
          owns('editor-menu', 'group-1'),
          owns('editor-menu', 'group-2'),
          owns('group-1', 'r1'),
          owns('group-2', 'r2'),
        ],
      ),
    });

    expect(resolvingMove.diagnostics).toEqual([]);
  });

  it('evaluates multiple independent menus separately and sorts conflicts deterministically', () => {
    const before = snapshot(
      [
        node('menu-z', 'menu', 1, { path: 'src/z.tsx' }),
        node('z-1', 'menuitemradio', 2, { ariaChecked: 'true', path: 'src/z.tsx' }),
        node('z-2', 'menuitemradio', 3, { ariaChecked: 'false', path: 'src/z.tsx' }),
        node('menu-a', 'menubar', 1, { path: 'src/a.tsx' }),
        node('a-1', 'menuitemradio', 2, { ariaChecked: 'true', path: 'src/a.tsx' }),
        node('a-2', 'menuitemradio', 3, { ariaChecked: 'false', path: 'src/a.tsx' }),
        node('menu-m', 'menu', 1, { path: 'src/m.tsx' }),
        node('m-1', 'menuitemradio', 2, { ariaChecked: 'true', path: 'src/m.tsx' }),
      ],
      [
        owns('menu-z', 'z-1'),
        owns('menu-z', 'z-2'),
        owns('menu-a', 'a-1'),
        owns('menu-a', 'a-2'),
        owns('menu-m', 'm-1'),
      ],
    );
    const after = snapshot(
      [
        node('menu-z', 'menu', 1, { path: 'src/z.tsx' }),
        node('z-1', 'menuitemradio', 2, { ariaChecked: 'true', path: 'src/z.tsx' }),
        node('z-2', 'menuitemradio', 3, { ariaChecked: 'true', path: 'src/z.tsx' }),
        node('menu-a', 'menubar', 1, { path: 'src/a.tsx' }),
        node('a-1', 'menuitemradio', 2, { ariaChecked: 'true', path: 'src/a.tsx' }),
        node('a-2', 'menuitemradio', 3, { ariaChecked: 'true', path: 'src/a.tsx' }),
        node('menu-m', 'menu', 1, { path: 'src/m.tsx' }),
        node('m-1', 'menuitemradio', 2, { ariaChecked: 'true', path: 'src/m.tsx' }),
      ],
      before.ownership,
    );

    const forward = evaluateAriaMenuRadioGroupSelection(provenance, mappings, { before, after });
    const reversed = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot([...before.nodes].reverse(), [...before.ownership].reverse()),
      after: snapshot([...after.nodes].reverse(), [...after.ownership].reverse()),
    });

    expect(reversed).toEqual(forward);
    expect(forward.diagnostics.map((d) => d.menuId)).toEqual(['menu-a', 'menu-z']);
  });

  it('excludes unchecked and unknown states from checked radio counts and marks unknown state incomplete', () => {
    const noConflict = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('m', 'menu', 1),
          node('r1', 'menuitemradio', 2, { ariaChecked: 'false' }),
          node('r2', 'menuitemradio', 3, { ariaChecked: 'false' }),
          node('r3', 'menuitemradio', 4, { ariaChecked: 'false' }),
        ],
        [owns('m', 'r1'), owns('m', 'r2'), owns('m', 'r3')],
      ),
      after: snapshot(
        [
          node('m', 'menu', 1),
          node('r1', 'menuitemradio', 2, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 3, { ariaChecked: 'unknown' }),
          node('r3', 'menuitemradio', 4),
          node('r4', 'menuitemradio', 5, { ariaChecked: 'false' }),
        ],
        [owns('m', 'r1'), owns('m', 'r2'), owns('m', 'r3'), owns('m', 'r4')],
      ),
    });

    expect(noConflict.status).toBe('incomplete');
    expect(noConflict.diagnostics).toEqual([]);
    expect(noConflict.summary.unknownCheckedItemsAfter).toBe(2);

    const definiteWithUnknown = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('m', 'menu', 1),
          node('r1', 'menuitemradio', 2, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 3, { ariaChecked: 'false' }),
          node('r3', 'menuitemradio', 4, { ariaChecked: 'unknown' }),
        ],
        [owns('m', 'r1'), owns('m', 'r2'), owns('m', 'r3')],
      ),
      after: snapshot(
        [
          node('m', 'menu', 1),
          node('r1', 'menuitemradio', 2, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r3', 'menuitemradio', 4, { ariaChecked: 'unknown' }),
        ],
        [owns('m', 'r1'), owns('m', 'r2'), owns('m', 'r3')],
      ),
    });

    expect(definiteWithUnknown.status).toBe('incomplete');
    expect(definiteWithUnknown.diagnostics).toHaveLength(1);
    expect(definiteWithUnknown.diagnostics[0]?.checkedItemIds).toEqual(['r1', 'r2']);
  });

  it('keeps menuitemcheckbox items out of the radio count', () => {
    const before = snapshot(
      [
        node('prefs', 'menu', 1),
        node('r1', 'menuitemradio', 2, { ariaChecked: 'true' }),
        node('cb1', 'menuitemcheckbox', 3, { ariaChecked: 'false' }),
        node('cb2', 'menuitemcheckbox', 4, { ariaChecked: 'mixed' }),
      ],
      [owns('prefs', 'r1'), owns('prefs', 'cb1'), owns('prefs', 'cb2')],
    );
    const after = snapshot(
      [
        node('prefs', 'menu', 1),
        node('r1', 'menuitemradio', 2, { ariaChecked: 'true' }),
        node('cb1', 'menuitemcheckbox', 3, { ariaChecked: 'true' }),
        node('cb2', 'menuitemcheckbox', 4, { ariaChecked: 'true' }),
      ],
      before.ownership,
    );

    const checkboxesIgnored = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before,
      after,
    });
    expect(checkboxesIgnored.status).toBe('complete');
    expect(checkboxesIgnored.diagnostics).toEqual([]);
    expect(checkboxesIgnored.summary.ignoredCheckboxesBefore).toBe(2);
    expect(checkboxesIgnored.summary.ignoredCheckboxesAfter).toBe(2);

    const convertedToRadio = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before,
      after: snapshot(
        [
          node('prefs', 'menu', 1),
          node('r1', 'menuitemradio', 2, { ariaChecked: 'true' }),
          node('cb1', 'menuitemradio', 3, { ariaChecked: 'true' }),
        ],
        [owns('prefs', 'r1'), owns('prefs', 'cb1')],
      ),
    });
    expect(convertedToRadio.diagnostics).toHaveLength(1);
    expect(convertedToRadio.diagnostics[0]?.checkedItemIds).toEqual(['cb1', 'r1']);
  });

  it('deduplicates repeated ownership edges and surfaces conflicting multi-owner duplicate ownership', () => {
    const repeatedEdge = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [node('m', 'menu', 1), node('r1', 'menuitemradio', 2, { ariaChecked: 'false' })],
        [owns('m', 'r1', 'dom')],
      ),
      after: snapshot(
        [node('m', 'menu', 1), node('r1', 'menuitemradio', 2, { ariaChecked: 'true' })],
        [owns('m', 'r1', 'dom'), owns('m', 'r1', 'aria-owns')],
      ),
    });

    expect(repeatedEdge.status).toBe('complete');
    expect(repeatedEdge.diagnostics).toEqual([]);
    expect(repeatedEdge.summary.deduplicatedEdgesAfter).toBe(1);

    const multiOwner = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('m1', 'menu', 1),
          node('g1', 'group', 2),
          node('g2', 'group', 5),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r-shared', 'menuitemradio', 6, { ariaChecked: 'true' }),
          node('m2', 'menu', 20),
          node('m2-a', 'menuitemradio', 21, { ariaChecked: 'true' }),
          node('m2-b', 'menuitemradio', 22, { ariaChecked: 'false' }),
        ],
        [
          owns('m1', 'g1'),
          owns('m1', 'g2'),
          owns('g1', 'r1'),
          owns('g2', 'r-shared'),
          owns('m2', 'm2-a'),
          owns('m2', 'm2-b'),
        ],
      ),
      after: snapshot(
        [
          node('m1', 'menu', 1),
          node('g1', 'group', 2),
          node('g2', 'group', 5),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r-shared', 'menuitemradio', 6, { ariaChecked: 'true' }),
          node('m2', 'menu', 20),
          node('m2-a', 'menuitemradio', 21, { ariaChecked: 'true' }),
          node('m2-b', 'menuitemradio', 22, { ariaChecked: 'true' }),
        ],
        [
          owns('m1', 'g1'),
          owns('m1', 'g2'),
          owns('g1', 'r1'),
          owns('g1', 'r-shared', 'aria-owns'),
          owns('g2', 'r-shared', 'dom'),
          owns('m2', 'm2-a'),
          owns('m2', 'm2-b'),
        ],
      ),
    });

    expect(multiOwner.status).toBe('incomplete');
    expect(multiOwner.anomalies).toEqual([
      {
        kind: 'duplicate_ownership',
        side: 'after',
        nodeId: 'r-shared',
        ownerIds: ['g1', 'g2'],
        location: { path: 'src/menu.tsx', line: 6 },
      },
    ]);
    // Ambiguous item r-shared does not cause a false conflict in g1, while m2's real conflict reports.
    expect(multiOwner.diagnostics).toHaveLength(1);
    expect(multiOwner.diagnostics[0]).toMatchObject({
      menuId: 'm2',
      groupId: 'm2',
      checkedItemIds: ['m2-a', 'm2-b'],
    });

    // An explicit group claimed by two menus is excluded instead of guessing a containing menu.
    const ambiguousGroup = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot([], []),
      after: snapshot(
        [
          node('m1', 'menu', 1),
          node('m2', 'menu', 10),
          node('shared-group', 'group', 20),
          node('r1', 'menuitemradio', 21, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 22, { ariaChecked: 'true' }),
        ],
        [
          owns('m1', 'shared-group'),
          owns('m2', 'shared-group'),
          owns('shared-group', 'r1'),
          owns('shared-group', 'r2'),
        ],
      ),
    });

    expect(ambiguousGroup.status).toBe('incomplete');
    expect(ambiguousGroup.diagnostics).toEqual([]);
    expect(ambiguousGroup.anomalies).toEqual([
      {
        kind: 'duplicate_ownership',
        side: 'after',
        nodeId: 'shared-group',
        ownerIds: ['m1', 'm2'],
        location: { path: 'src/menu.tsx', line: 20 },
      },
    ]);
  });

  it('detects self-loops and multi-node ownership cycles without looping and flags unowned menu groups', () => {
    const cyclic = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('clean-menu', 'menu', 1),
          node('clean-a', 'menuitemradio', 2, { ariaChecked: 'true' }),
          node('clean-b', 'menuitemradio', 3, { ariaChecked: 'false' }),
        ],
        [owns('clean-menu', 'clean-a'), owns('clean-menu', 'clean-b')],
      ),
      after: snapshot(
        [
          node('clean-menu', 'menu', 1),
          node('clean-a', 'menuitemradio', 2, { ariaChecked: 'true' }),
          node('clean-b', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('self-group', 'group', 10),
          node('cycle-a', 'menu', 20),
          node('cycle-b', 'group', 21),
          node('cycle-r1', 'menuitemradio', 22, { ariaChecked: 'true' }),
          node('cycle-r2', 'menuitemradio', 23, { ariaChecked: 'true' }),
          node('orphan-group', 'group', 30),
          node('orphan-r1', 'menuitemradio', 31, { ariaChecked: 'true' }),
          node('non-menu-group', 'group', 40),
          node('btn', 'button', 41),
        ],
        [
          owns('clean-menu', 'clean-a'),
          owns('clean-menu', 'clean-b'),
          owns('self-group', 'self-group'),
          owns('cycle-a', 'cycle-b'),
          owns('cycle-b', 'cycle-a'),
          owns('cycle-b', 'cycle-r1'),
          owns('cycle-b', 'cycle-r2'),
          owns('orphan-group', 'orphan-r1'),
          owns('non-menu-group', 'btn'),
        ],
      ),
    });

    expect(cyclic.status).toBe('incomplete');
    expect(cyclic.diagnostics).toHaveLength(1);
    expect(cyclic.diagnostics[0]?.menuId).toBe('clean-menu');
    expect(cyclic.anomalies).toEqual([
      {
        kind: 'ownership_cycle',
        side: 'after',
        nodeIds: ['cycle-a', 'cycle-b'],
        location: { path: 'src/menu.tsx', line: 20 },
      },
      {
        kind: 'ownership_cycle',
        side: 'after',
        nodeIds: ['self-group'],
        location: { path: 'src/menu.tsx', line: 10 },
      },
      {
        kind: 'unowned_menu_group',
        side: 'after',
        nodeId: 'orphan-group',
        location: { path: 'src/menu.tsx', line: 30 },
      },
    ]);

    // Fixing a cycle on a group whose before-state could not be resolved suppresses a false new conflict.
    const fixedCycle = evaluateAriaMenuRadioGroupSelection(provenance, mappings, {
      before: snapshot(
        [
          node('m', 'menu', 1),
          node('g', 'group', 2),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 4, { ariaChecked: 'true' }),
        ],
        [owns('m', 'g'), owns('g', 'g'), owns('g', 'r1'), owns('g', 'r2')],
      ),
      after: snapshot(
        [
          node('m', 'menu', 1),
          node('g', 'group', 2),
          node('r1', 'menuitemradio', 3, { ariaChecked: 'true' }),
          node('r2', 'menuitemradio', 4, { ariaChecked: 'true' }),
        ],
        [owns('m', 'g'), owns('g', 'r1'), owns('g', 'r2')],
      ),
    });

    expect(fixedCycle.status).toBe('incomplete');
    expect(fixedCycle.diagnostics).toEqual([]);
    expect(fixedCycle.anomalies).toEqual([
      {
        kind: 'ownership_cycle',
        side: 'before',
        nodeIds: ['g'],
        location: { path: 'src/menu.tsx', line: 2 },
      },
    ]);
  });

  it('respects provenance, exact tool versions, unmapped rules, and does not mutate or copy untrusted metadata', () => {
    const before = snapshot(
      [node('m', 'menu', 1), node('r1', 'menuitemradio', 2, { ariaChecked: 'true' })],
      [owns('m', 'r1')],
    );
    const after = snapshot(
      [
        {
          ...node('m', 'menu', 1),
          ...({ evidenceLevel: 'runtime_verified', secretNote: 'do-not-copy' } as object),
        },
        node('r1', 'menuitemradio', 2, { ariaChecked: 'true' }),
        node('r2', 'menuitemradio', 3, { ariaChecked: 'true' }),
      ],
      [owns('m', 'r1'), owns('m', 'r2')],
    );
    const cloneBefore = structuredClone(before);
    const cloneAfter = structuredClone(after);

    const unmapped = evaluateAriaMenuRadioGroupSelection(
      { ...provenance, toolVersion: '1.4.0+build.2' },
      mappings,
      { rule: 'custom/menu-radio', before, after },
    );

    expect(before).toEqual(cloneBefore);
    expect(after).toEqual(cloneAfter);
    expect(JSON.stringify(unmapped)).not.toContain('do-not-copy');
    expect(unmapped.diagnostics).toEqual([
      expect.objectContaining({
        rule: 'custom/menu-radio',
        mapping: 'unmapped',
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      }),
    ]);

    expect(() =>
      evaluateAriaMenuRadioGroupSelection(
        { status: 'not-executed' as never, tool: 'accessfirst-aria', toolVersion: '1.4.0' },
        mappings,
        { before: snapshot([], []), after: snapshot([], []) },
      ),
    ).toThrow('invalid normalized input');
  });

  it('rejects malformed, dangling, duplicate-id, sparse, and oversized inputs without echoing values', () => {
    const empty = snapshot([], []);
    const run = (input: unknown) =>
      evaluateAriaMenuRadioGroupSelection(provenance, mappings, input as never);

    expect(() => run(null)).toThrow('invalid normalized input');
    expect(() => run({ rule: 'bad rule', before: empty, after: empty })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run({
        before: snapshot([node('dup', 'menu', 1), node('dup', 'menu', 2)], []),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot([node('m', 'Menu', 1)], []),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot([node('m', 'menu', 1, { ariaChecked: 'checked' as never })], []),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot([node('m', 'menu', 1)], [owns('m', 'missing-node')]),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot([node('m', 'menu', 1)], [owns('missing-owner', 'm')]),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot(
          [node('m', 'menu', 1), node('r1', 'menuitemradio', 2)],
          [owns('m', 'r1', 'heuristic' as never)],
        ),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot([node('m', 'menu', 1, { path: '../secret.tsx' })], []),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot(
          [
            {
              id: 'm',
              role: 'menu',
              location: { path: 'src/menu.tsx', line: 5, endLine: 4 },
            },
          ],
          [],
        ),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot(
          [
            {
              id: 'm',
              role: 'menu',
              location: { path: 'src/menu.tsx', line: 5, column: 4, endLine: 5, endColumn: 2 },
            },
          ],
          [],
        ),
        after: empty,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        before: snapshot(
          [
            {
              id: 'm',
              role: 'menu',
              location: { path: 'src/menu.tsx', line: 5, endColumn: 10 },
            },
          ],
          [],
        ),
        after: empty,
      }),
    ).toThrow('invalid normalized input');

    const sparseNodes = new Array(1);
    expect(() => run({ before: { nodes: sparseNodes, ownership: [] }, after: empty })).toThrow(
      'invalid normalized input',
    );
    const sparseOwnership = new Array(1);
    expect(() => run({ before: { nodes: [], ownership: sparseOwnership }, after: empty })).toThrow(
      'invalid normalized input',
    );

    const tooManyNodes = Array.from({ length: ARIA_MENU_RADIO_MAX_NODES + 1 }, (_, i) =>
      node(`n-${i}`, 'menuitem', i + 1),
    );
    expect(() => run({ before: snapshot(tooManyNodes, []), after: empty })).toThrow(
      'invalid normalized input',
    );

    const twoNodes = [node('m', 'menu', 1), node('r', 'menuitemradio', 2)];
    const tooManyOwnership = Array.from({ length: ARIA_MENU_RADIO_MAX_OWNERSHIP + 1 }, () =>
      owns('m', 'r'),
    );
    expect(() => run({ before: snapshot(twoNodes, tooManyOwnership), after: empty })).toThrow(
      'invalid normalized input',
    );
  });
});
