import { describe, expect, it } from 'vitest';
import {
  inspectAriaTabPanelVisibility,
  type AriaTabPanelVisibilityNode,
} from '../src/aria-tab-panel-visibility.js';

const mapping = {
  version: 'accessfirst-2027.1',
  selectedPanelHidden: ['1.3.1'],
  unselectedPanelExposed: ['4.1.2'],
};
const node = (line: number, extra: Omit<AriaTabPanelVisibilityNode, 'location'>) => ({
  location: { path: 'src/tabs.tsx', line },
  ...extra,
});
const tabs = (
  scope = 'root',
  selected = 0,
  visibility: ['exposed' | 'hidden' | 'unknown', 'exposed' | 'hidden' | 'unknown'] = [
    'exposed',
    'hidden',
  ],
) => [
  node(1, { treeScope: scope, id: 'list', role: 'tablist' }),
  node(2, {
    treeScope: scope,
    id: 'tab-a',
    role: 'tab',
    tablistId: 'list',
    ariaControls: 'panel-a',
    selected: selected === 0,
  }),
  node(3, {
    treeScope: scope,
    id: 'tab-b',
    role: 'tab',
    tablistId: 'list',
    ariaControls: 'panel-b',
    selected: selected === 1,
  }),
  node(4, { treeScope: scope, id: 'panel-a', role: 'tabpanel', visibility: visibility[0] }),
  node(5, { treeScope: scope, id: 'panel-b', role: 'tabpanel', visibility: visibility[1] }),
];
const document = (id: string, nodes: readonly AriaTabPanelVisibilityNode[], extra = {}) => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA tab and tabpanel visibility', () => {
  it('accepts a valid static selection switch', () => {
    const result = inspectAriaTabPanelVisibility({
      mapping,
      documents: [document('switch', tabs('root', 1, ['hidden', 'exposed']))],
    });
    expect(result.results.map((entry) => entry.status)).toEqual(['consistent', 'consistent']);
    expect(result.observations).toEqual([]);
  });

  it('finds stale visibility on both sides after switching selection and retains both locations and supplied mappings', () => {
    const result = inspectAriaTabPanelVisibility({
      mapping,
      documents: [document('stale', tabs('root', 0, ['hidden', 'exposed']))],
    });
    expect(result.observations).toEqual([
      expect.objectContaining({
        kind: 'selected_panel_hidden',
        tab: 'tab-a',
        panel: 'panel-a',
        wcag: ['1.3.1'],
        tabLocation: { path: 'src/tabs.tsx', line: 2 },
        panelLocation: { path: 'src/tabs.tsx', line: 4 },
        evidenceLevel: 'static_tool',
      }),
      expect.objectContaining({
        kind: 'unselected_panel_exposed',
        tab: 'tab-b',
        panel: 'panel-b',
        wcag: ['4.1.2'],
        tabLocation: { path: 'src/tabs.tsx', line: 3 },
        panelLocation: { path: 'src/tabs.tsx', line: 5 },
        evidence: { source: 'static_tool', tier: 0 },
      }),
    ]);
    expect(result.mappingVersion).toBe(mapping.version);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('isolates duplicate IDs in separate tree scopes', () => {
    const result = inspectAriaTabPanelVisibility({
      mapping,
      documents: [document('scopes', [...tabs('one'), ...tabs('two', 1, ['hidden', 'exposed'])])],
    });
    expect(result.results).toHaveLength(4);
    expect(result.results.every(({ status }) => status === 'consistent')).toBe(true);
  });

  it('uses caller effective visibility, including hidden ancestors', () => {
    const result = inspectAriaTabPanelVisibility({
      mapping,
      documents: [document('ancestor-hidden', tabs('root', 0, ['hidden', 'hidden']))],
    });
    expect(result.observations.map(({ kind }) => kind)).toEqual(['selected_panel_hidden']);
  });

  it('keeps incomplete, dynamic, multi-select and unknown-visibility snapshots out of definite findings', () => {
    const result = inspectAriaTabPanelVisibility({
      mapping,
      documents: [
        document('incomplete', tabs(), { complete: false }),
        document('dynamic', tabs(), { dynamicContent: true }),
        document(
          'multi',
          tabs().map((item) => (item.id === 'list' ? { ...item, multiSelectable: true } : item)),
        ),
        document('ambiguous', [
          ...tabs(),
          node(6, { treeScope: 'root', id: 'panel-a', role: 'tabpanel', visibility: 'exposed' }),
        ]),
        document('unknown-visibility', tabs('root', 0, ['unknown', 'unknown'])),
      ],
    });
    expect(result.observations).toHaveLength(0);
    expect(result.results.some(({ status }) => status === 'unknown')).toBe(true);
  });
});
