import { describe, expect, it } from 'vitest';
import {
  inspectAriaTabPanelPairing,
  type AriaTabPanelNode,
} from '../src/aria-tab-panel-pairing.js';

const node = (line: number, extra: Omit<AriaTabPanelNode, 'location'>) => ({
  location: { path: 'src/tabs.tsx', line },
  ...extra,
});
const tab = (line: number, id: string, controls: string) =>
  node(line, { treeScope: 'root', id, role: 'tab', ariaControls: controls });
const panel = (line: number, id: string, labelledby: string) =>
  node(line, { treeScope: 'root', id, role: 'tabpanel', ariaLabelledby: labelledby });
const document = (id: string, nodes: readonly AriaTabPanelNode[], extra = {}) => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});
const mapping = { version: 'wcag-2026.1', inconsistentPairing: ['1.3.1'] };

describe('ARIA tab and tabpanel pairing', () => {
  it('finds swapped panels and carries only supplied WCAG mapping and static attribution', () => {
    const result = inspectAriaTabPanelPairing({
      mapping,
      documents: [
        document('swapped', [
          tab(1, 'tab-a', 'panel-a'),
          tab(2, 'tab-b', 'panel-b'),
          panel(3, 'panel-a', 'tab-b'),
          panel(4, 'panel-b', 'tab-a'),
        ]),
      ],
    });
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]).toMatchObject({
      code: 'inconsistent_tab_panel_pairing',
      controllingTab: 'tab-a',
      panel: 'panel-a',
      wcag: ['1.3.1'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('allows additional non-tab label tokens and flags only a different tab token', () => {
    const result = inspectAriaTabPanelPairing({
      mapping,
      documents: [
        document('labels', [
          tab(1, 'current', 'content'),
          tab(2, 'other', 'other-content'),
          panel(3, 'content', 'heading description other'),
          node(4, { treeScope: 'root', id: 'heading' }),
          node(5, { treeScope: 'root', id: 'description' }),
          panel(6, 'other-content', 'other'),
        ]),
      ],
    });
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({ controllingTab: 'current', panel: 'content' });
  });

  it('isolates tree scopes and treats duplicate IDs as unknown', () => {
    const result = inspectAriaTabPanelPairing({
      mapping,
      documents: [
        document('scopes', [
          node(1, { treeScope: 'one', id: 'tab', role: 'tab', ariaControls: 'panel' }),
          node(2, { treeScope: 'one', id: 'panel', role: 'tabpanel', ariaLabelledby: 'other' }),
          node(3, { treeScope: 'one', id: 'other', role: 'tab' }),
          node(4, { treeScope: 'two', id: 'other', role: 'tab' }),
          node(5, { treeScope: 'two', id: 'tab-two', role: 'tab', ariaControls: 'duplicate' }),
          node(6, {
            treeScope: 'two',
            id: 'duplicate',
            role: 'tabpanel',
            ariaLabelledby: 'tab-two',
          }),
          node(7, { treeScope: 'two', id: 'duplicate', role: 'tabpanel', ariaLabelledby: 'other' }),
        ]),
      ],
    });
    expect(result.results.map(({ status }) => status)).toEqual(['inconsistent', 'unknown']);
  });

  it('keeps dynamic or incomplete cases unknown and ignores missing attributes', () => {
    const result = inspectAriaTabPanelPairing({
      mapping,
      documents: [
        document(
          'partial',
          [
            tab(1, 'tab', 'panel'),
            panel(2, 'panel', 'other'),
            node(3, { treeScope: 'root', id: 'other', role: 'tab' }),
          ],
          { complete: false },
        ),
        document('dynamic', [tab(4, 'tab2', 'panel2'), panel(5, 'panel2', 'other2')], {
          dynamicContent: true,
        }),
        document('missing', [
          node(6, { treeScope: 'root', id: 'no-controls', role: 'tab' }),
          node(7, { treeScope: 'root', id: 'no-labels', role: 'tabpanel' }),
        ]),
      ],
    });
    expect(result.results.map(({ status }) => status)).toEqual(['unknown', 'unknown']);
    expect(result.observations).toEqual([]);
  });
});
