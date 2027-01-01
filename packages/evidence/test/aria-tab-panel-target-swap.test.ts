import { describe, expect, it } from 'vitest';
import type { AriaTabPanelDocument, AriaTabPanelNode } from '../src/aria-tab-panel-pairing.js';
import {
  ARIA_TAB_PANEL_TARGET_SWAP_VERSION,
  compareAriaTabPanelTargetSwaps,
} from '../src/aria-tab-panel-target-swap.js';

const mapping = { version: 'wcag-2026.1', inconsistentPairing: ['1.3.1'] };

const node = (
  line: number,
  extra: Omit<AriaTabPanelNode, 'location'>,
  path = 'src/tabs.tsx',
): AriaTabPanelNode => ({
  location: { path, line },
  ...extra,
});

const tab = (
  line: number,
  id: string,
  controls: string,
  treeScope = 'root',
  path = 'src/tabs.tsx',
) => node(line, { treeScope, id, role: 'tab', ariaControls: controls }, path);

const panel = (
  line: number,
  id: string,
  labelledby: string,
  treeScope = 'root',
  path = 'src/tabs.tsx',
) => node(line, { treeScope, id, role: 'tabpanel', ariaLabelledby: labelledby }, path);

const doc = (
  id: string,
  nodes: readonly AriaTabPanelNode[],
  extra: Partial<Pick<AriaTabPanelDocument, 'complete' | 'dynamicContent'>> = {},
): AriaTabPanelDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA tab and tabpanel target swap detection', () => {
  it('emits review observations for a reciprocal swap with current source location and static ceiling', () => {
    const result = compareAriaTabPanelTargetSwaps({
      mapping,
      before: [
        doc('settings', [
          tab(10, 'tab-a', 'panel-a'),
          tab(11, 'tab-b', 'panel-b'),
          panel(20, 'panel-a', 'tab-a'),
          panel(21, 'panel-b', 'tab-b'),
        ]),
      ],
      after: [
        doc('settings', [
          tab(14, 'tab-a', 'panel-b', 'root', 'src/settings-tabs.tsx'),
          tab(15, 'tab-b', 'panel-a', 'root', 'src/settings-tabs.tsx'),
          panel(24, 'panel-a', 'tab-b', 'root', 'src/settings-tabs.tsx'),
          panel(25, 'panel-b', 'tab-a', 'root', 'src/settings-tabs.tsx'),
        ]),
      ],
    });

    expect(result.validatorVersion).toBe(ARIA_TAB_PANEL_TARGET_SWAP_VERSION);
    expect(result.mappingVersion).toBe('wcag-2026.1');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.observations).toHaveLength(2);
    expect(result.observations).toEqual([
      {
        code: 'tab_panel_target_swapped',
        document: 'settings',
        treeScope: 'root',
        tabId: 'tab-a',
        previousPanelId: 'panel-a',
        currentPanelId: 'panel-b',
        location: { path: 'src/settings-tabs.tsx', line: 14 },
        previousLocation: { path: 'src/tabs.tsx', line: 10 },
        wcagViolation: false,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        code: 'tab_panel_target_swapped',
        document: 'settings',
        treeScope: 'root',
        tabId: 'tab-b',
        previousPanelId: 'panel-b',
        currentPanelId: 'panel-a',
        location: { path: 'src/settings-tabs.tsx', line: 15 },
        previousLocation: { path: 'src/tabs.tsx', line: 11 },
        wcagViolation: false,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    for (const observation of result.observations) {
      expect(observation).not.toHaveProperty('wcag');
    }
  });

  it('ignores DOM order and line number changes when pairings are unchanged', () => {
    const result = compareAriaTabPanelTargetSwaps({
      mapping,
      before: [
        doc('settings', [
          tab(1, 'tab-a', 'panel-a'),
          tab(2, 'tab-b', 'panel-b'),
          panel(3, 'panel-a', 'tab-a'),
          panel(4, 'panel-b', 'tab-b'),
        ]),
      ],
      after: [
        doc('settings', [
          panel(50, 'panel-b', 'tab-b'),
          tab(40, 'tab-b', 'panel-b'),
          panel(30, 'panel-a', 'tab-a'),
          tab(20, 'tab-a', 'panel-a'),
        ]),
      ],
    });

    expect(result.observations).toEqual([]);
    expect(result.results.map(({ tabId, status }) => ({ tabId, status }))).toEqual([
      { tabId: 'tab-a', status: 'unchanged' },
      { tabId: 'tab-b', status: 'unchanged' },
    ]);
  });

  it('isolates reused IDs across separate tree scopes and documents', () => {
    const result = compareAriaTabPanelTargetSwaps({
      mapping,
      before: [
        doc('page-a', [
          tab(1, 'tab-1', 'panel-1', 'scope-a'),
          tab(2, 'tab-2', 'panel-2', 'scope-a'),
          panel(3, 'panel-1', 'tab-1', 'scope-a'),
          panel(4, 'panel-2', 'tab-2', 'scope-a'),
          tab(10, 'tab-1', 'panel-1', 'scope-b'),
          tab(11, 'tab-2', 'panel-2', 'scope-b'),
          panel(12, 'panel-1', 'tab-1', 'scope-b'),
          panel(13, 'panel-2', 'tab-2', 'scope-b'),
        ]),
        doc('page-b', [
          tab(1, 'tab-1', 'panel-1', 'scope-a'),
          panel(2, 'panel-1', 'tab-1', 'scope-a'),
        ]),
      ],
      after: [
        doc('page-a', [
          tab(1, 'tab-1', 'panel-1', 'scope-a'),
          tab(2, 'tab-2', 'panel-2', 'scope-a'),
          panel(3, 'panel-1', 'tab-1', 'scope-a'),
          panel(4, 'panel-2', 'tab-2', 'scope-a'),
          tab(10, 'tab-1', 'panel-2', 'scope-b'),
          tab(11, 'tab-2', 'panel-1', 'scope-b'),
          panel(12, 'panel-2', 'tab-1', 'scope-b'),
          panel(13, 'panel-1', 'tab-2', 'scope-b'),
        ]),
        doc('page-b', [
          tab(1, 'tab-1', 'panel-1', 'scope-a'),
          panel(2, 'panel-1', 'tab-1', 'scope-a'),
        ]),
      ],
    });

    expect(result.observations).toHaveLength(2);
    expect(
      result.observations.map(({ document, treeScope, tabId }) => [document, treeScope, tabId]),
    ).toEqual([
      ['page-a', 'scope-b', 'tab-1'],
      ['page-a', 'scope-b', 'tab-2'],
    ]);
  });

  it('keeps dynamic or incomplete inventories unknown with no observations', () => {
    const result = compareAriaTabPanelTargetSwaps({
      mapping,
      before: [
        doc('dynamic', [
          tab(1, 'tab-a', 'panel-a'),
          tab(2, 'tab-b', 'panel-b'),
          panel(3, 'panel-a', 'tab-a'),
          panel(4, 'panel-b', 'tab-b'),
        ]),
        doc(
          'incomplete',
          [
            tab(1, 'tab-a', 'panel-a'),
            tab(2, 'tab-b', 'panel-b'),
            panel(3, 'panel-a', 'tab-a'),
            panel(4, 'panel-b', 'tab-b'),
          ],
          { complete: false },
        ),
      ],
      after: [
        doc(
          'dynamic',
          [
            tab(1, 'tab-a', 'panel-b'),
            tab(2, 'tab-b', 'panel-a'),
            panel(3, 'panel-b', 'tab-a'),
            panel(4, 'panel-a', 'tab-b'),
          ],
          { dynamicContent: true },
        ),
        doc('incomplete', [
          tab(1, 'tab-a', 'panel-b'),
          tab(2, 'tab-b', 'panel-a'),
          panel(3, 'panel-b', 'tab-a'),
          panel(4, 'panel-a', 'tab-b'),
        ]),
      ],
    });

    expect(result.observations).toEqual([]);
    expect(
      result.results.map(({ document, tabId, status, reason }) => [
        document,
        tabId,
        status,
        reason,
      ]),
    ).toEqual([
      ['dynamic', 'tab-a', 'unknown', 'dynamic_content'],
      ['dynamic', 'tab-b', 'unknown', 'dynamic_content'],
      ['incomplete', 'tab-a', 'unknown', 'incomplete_inventory'],
      ['incomplete', 'tab-b', 'unknown', 'incomplete_inventory'],
    ]);
  });

  it('treats ambiguous IDs in the same scope as unknown without emitting observations', () => {
    const result = compareAriaTabPanelTargetSwaps({
      mapping,
      before: [
        doc('ambiguous-panel', [
          tab(1, 'tab-a', 'panel-a'),
          panel(2, 'panel-a', 'tab-a'),
          panel(3, 'panel-b', 'tab-b'),
          tab(4, 'tab-b', 'panel-b'),
        ]),
        doc('ambiguous-tab', [
          tab(1, 'tab-a', 'panel-a'),
          panel(2, 'panel-a', 'tab-a'),
          panel(3, 'panel-b', 'tab-a'),
        ]),
      ],
      after: [
        doc('ambiguous-panel', [
          tab(1, 'tab-a', 'panel-b'),
          panel(2, 'panel-b', 'tab-a'),
          panel(3, 'panel-b', 'tab-a'),
          panel(4, 'panel-a', 'tab-b'),
          tab(5, 'tab-b', 'panel-a'),
        ]),
        doc('ambiguous-tab', [
          tab(1, 'tab-a', 'panel-b'),
          tab(2, 'tab-a', 'panel-a'),
          panel(3, 'panel-b', 'tab-a'),
          panel(4, 'panel-a', 'tab-a'),
        ]),
      ],
    });

    expect(result.observations).toEqual([]);
    expect(
      result.results
        .filter((entry) => entry.document === 'ambiguous-panel')
        .every((e) => e.status === 'unknown'),
    ).toBe(true);
    expect(
      result.results
        .filter((entry) => entry.document === 'ambiguous-tab')
        .every((e) => e.status === 'unknown'),
    ).toBe(true);
  });

  it('does not flag replacement panels or non-retained panels as target swaps', () => {
    const result = compareAriaTabPanelTargetSwaps({
      mapping,
      before: [
        doc('replaced', [tab(1, 'tab-a', 'panel-a'), panel(2, 'panel-a', 'tab-a')]),
        doc('removed-old', [
          tab(1, 'tab-a', 'panel-a'),
          panel(2, 'panel-a', 'tab-a'),
          panel(3, 'panel-b', 'tab-b'),
          tab(4, 'tab-b', 'panel-b'),
        ]),
      ],
      after: [
        doc('replaced', [tab(1, 'tab-a', 'panel-a-v2'), panel(2, 'panel-a-v2', 'tab-a')]),
        doc('removed-old', [tab(1, 'tab-a', 'panel-b'), panel(3, 'panel-b', 'tab-a')]),
      ],
    });

    expect(result.observations).toEqual([]);
    expect(result.results.map(({ document, tabId, status }) => [document, tabId, status])).toEqual([
      ['removed-old', 'tab-a', 'panel_replaced'],
      ['replaced', 'tab-a', 'panel_replaced'],
    ]);
  });

  it('does not treat unidirectional or inconsistent pairings as bidirectional swaps', () => {
    const result = compareAriaTabPanelTargetSwaps({
      mapping,
      before: [
        doc('unidirectional', [
          tab(1, 'tab-a', 'panel-a'),
          panel(2, 'panel-a', 'heading'),
          panel(3, 'panel-b', 'heading'),
          node(4, { treeScope: 'root', id: 'heading' }),
        ]),
        doc('inconsistent', [
          tab(1, 'tab-a', 'panel-a'),
          tab(2, 'tab-b', 'panel-b'),
          panel(3, 'panel-a', 'tab-b'),
          panel(4, 'panel-b', 'tab-a'),
        ]),
      ],
      after: [
        doc('unidirectional', [
          tab(1, 'tab-a', 'panel-b'),
          panel(2, 'panel-a', 'heading'),
          panel(3, 'panel-b', 'heading'),
          node(4, { treeScope: 'root', id: 'heading' }),
        ]),
        doc('inconsistent', [
          tab(1, 'tab-a', 'panel-b'),
          tab(2, 'tab-b', 'panel-a'),
          panel(3, 'panel-b', 'tab-a'),
          panel(4, 'panel-a', 'tab-b'),
        ]),
      ],
    });

    expect(result.observations).toEqual([]);
    expect(
      result.results.map(({ document, tabId, status, reason }) => [
        document,
        tabId,
        status,
        reason,
      ]),
    ).toEqual([
      ['inconsistent', 'tab-a', 'unknown', 'inconsistent_pairing'],
      ['inconsistent', 'tab-b', 'unknown', 'inconsistent_pairing'],
      ['unidirectional', 'tab-a', 'unknown', 'unidirectional_pairing'],
    ]);
  });

  it('propagates invalid input errors from aria-tab-panel-pairing', () => {
    expect(() =>
      compareAriaTabPanelTargetSwaps({
        mapping: { version: 'bad version', inconsistentPairing: ['1.3.1'] },
        before: [],
        after: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
