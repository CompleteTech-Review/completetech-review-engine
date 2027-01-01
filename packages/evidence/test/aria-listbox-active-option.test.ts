import { describe, expect, it } from 'vitest';
import {
  ARIA_LISTBOX_ACTIVE_OPTION_RULE,
  ARIA_LISTBOX_ACTIVE_OPTION_VERSION,
  compareAriaListboxActiveOptions,
  type AriaListboxDocument,
  type AriaListboxNode,
} from '../src/aria-listbox-active-option.js';

function doc(
  nodes: readonly AriaListboxNode[],
  overrides?: Partial<AriaListboxDocument>,
): AriaListboxDocument {
  return {
    id: 'doc-1',
    complete: true,
    dynamicContent: false,
    nodes,
    ...overrides,
  };
}

function node(
  overrides: Partial<AriaListboxNode> & Pick<AriaListboxNode, 'nodeId'>,
): AriaListboxNode {
  return {
    treeScope: 'light',
    location: { path: 'src/Listbox.tsx', line: 10 },
    visibility: 'visible',
    ...overrides,
  };
}

describe('compareAriaListboxActiveOptions', () => {
  it('keeps a valid listbox unchanged across revisions', () => {
    const revision = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'country-listbox',
            id: 'countries',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
            location: { path: 'src/Listbox.tsx', line: 10 },
          }),
          node({
            nodeId: 'o1',
            parentNodeId: 'lb',
            id: 'opt-1',
            role: 'option',
            location: { path: 'src/Listbox.tsx', line: 11 },
          }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before: revision, after: revision });

    expect(report.validatorVersion).toBe(ARIA_LISTBOX_ACTIVE_OPTION_VERSION);
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.regressions).toHaveLength(0);
    expect(report.observations).toHaveLength(0);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      widgetKey: 'country-listbox',
      change: 'unchanged',
      popupReused: false,
      popupControlSetChanged: false,
      after: {
        status: 'valid',
        ownedVia: 'dom',
        targetNodeId: 'o1',
      },
    });
  });

  it('distinguishes missing target regressions', () => {
    const before = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'country-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({ nodeId: 'o1', parentNodeId: 'lb', id: 'opt-1', role: 'option' }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'country-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-missing',
          }),
          node({ nodeId: 'o1', parentNodeId: 'lb', id: 'opt-1', role: 'option' }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before, after });

    expect(report.regressions).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      widgetKey: 'country-listbox',
      change: 'regressed',
      after: {
        status: 'missing-target',
        activeDescendant: 'opt-missing',
      },
    });
    expect(report.observations).toEqual([
      {
        rule: ARIA_LISTBOX_ACTIVE_OPTION_RULE,
        location: { path: 'src/Listbox.tsx', line: 10 },
      },
    ]);
  });

  it('distinguishes targets moved to another listbox', () => {
    const before = {
      documents: [
        doc([
          node({
            nodeId: 'lb-a',
            widgetKey: 'listbox-a',
            id: 'list-a',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({ nodeId: 'lb-b', id: 'list-b', role: 'listbox' }),
          node({ nodeId: 'o1', parentNodeId: 'lb-a', id: 'opt-1', role: 'option' }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc([
          node({
            nodeId: 'lb-a',
            widgetKey: 'listbox-a',
            id: 'list-a',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({ nodeId: 'lb-b', id: 'list-b', role: 'listbox' }),
          node({ nodeId: 'o1', parentNodeId: 'lb-b', id: 'opt-1', role: 'option' }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before, after });

    expect(report.regressions).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      change: 'regressed',
      after: {
        status: 'moved-to-other-listbox',
        actualListboxNodeId: 'lb-b',
        actualListboxId: 'list-b',
      },
    });
  });

  it('distinguishes hidden options and hidden ancestor groups', () => {
    const before = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'grouped-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({ nodeId: 'g1', parentNodeId: 'lb', role: 'group', visibility: 'visible' }),
          node({
            nodeId: 'o1',
            parentNodeId: 'g1',
            id: 'opt-1',
            role: 'option',
            visibility: 'visible',
          }),
        ]),
      ],
    };
    const afterOptionHidden = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'grouped-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({ nodeId: 'g1', parentNodeId: 'lb', role: 'group', visibility: 'visible' }),
          node({
            nodeId: 'o1',
            parentNodeId: 'g1',
            id: 'opt-1',
            role: 'option',
            visibility: 'hidden',
          }),
        ]),
      ],
    };
    const afterGroupHidden = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'grouped-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({ nodeId: 'g1', parentNodeId: 'lb', role: 'group', visibility: 'hidden' }),
          node({
            nodeId: 'o1',
            parentNodeId: 'g1',
            id: 'opt-1',
            role: 'option',
            visibility: 'visible',
          }),
        ]),
      ],
    };

    const optReport = compareAriaListboxActiveOptions({ before, after: afterOptionHidden });
    expect(optReport.results[0]).toMatchObject({
      change: 'regressed',
      after: { status: 'hidden-option' },
    });

    const grpReport = compareAriaListboxActiveOptions({ before, after: afterGroupHidden });
    expect(grpReport.results[0]).toMatchObject({
      change: 'regressed',
      after: { status: 'hidden-option' },
    });
  });

  it('distinguishes duplicate/ambiguous IDs in the same tree scope', () => {
    const before = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'dup-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-dup',
          }),
          node({ nodeId: 'o1', parentNodeId: 'lb', id: 'opt-dup', role: 'option' }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'dup-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-dup',
          }),
          node({ nodeId: 'o1', parentNodeId: 'lb', id: 'opt-dup', role: 'option' }),
          node({ nodeId: 'o2', parentNodeId: 'lb', id: 'opt-dup', role: 'option' }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before, after });

    expect(report.regressions).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      change: 'regressed',
      after: { status: 'ambiguous-id' },
    });
  });

  it('respects valid explicit aria-owns ownership including nested groups', () => {
    const revision = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'owned-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-deep',
            ariaOwns: 'grp-outer',
          }),
          node({
            nodeId: 'grp-outer',
            id: 'grp-outer',
            role: 'group',
            ariaOwns: 'grp-inner',
          }),
          node({
            nodeId: 'grp-inner',
            id: 'grp-inner',
            role: 'group',
          }),
          node({
            nodeId: 'opt-deep',
            parentNodeId: 'grp-inner',
            id: 'opt-deep',
            role: 'option',
          }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before: revision, after: revision });

    expect(report.regressions).toHaveLength(0);
    expect(report.results[0]).toMatchObject({
      change: 'unchanged',
      after: {
        status: 'valid',
        ownedVia: 'aria-owns',
        targetNodeId: 'opt-deep',
      },
    });
  });

  it('does not require active option to equal selected option in a multiselect listbox', () => {
    const revision = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'multi-listbox',
            role: 'listbox',
            ariaMultiselectable: 'true',
            ariaActivedescendant: 'opt-2',
          }),
          node({
            nodeId: 'o1',
            parentNodeId: 'lb',
            id: 'opt-1',
            role: 'option',
            ariaSelected: 'true',
          }),
          node({
            nodeId: 'o2',
            parentNodeId: 'lb',
            id: 'opt-2',
            role: 'option',
            ariaSelected: 'false',
          }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before: revision, after: revision });

    expect(report.regressions).toHaveLength(0);
    expect(report.observations).toHaveLength(0);
    expect(report.results[0]).toMatchObject({
      change: 'unchanged',
      after: {
        status: 'valid',
        multiselectable: true,
        activeSelected: 'false',
      },
    });
  });

  it('detects popup reuse across combobox controls', () => {
    const before = {
      documents: [
        doc([
          node({
            nodeId: 'cb-a',
            widgetKey: 'combo-a',
            role: 'combobox',
            ariaControls: 'shared-popup',
            ariaActivedescendant: 'opt-a1',
            location: { path: 'src/ComboA.tsx', line: 12 },
          }),
          node({
            nodeId: 'popup',
            id: 'shared-popup',
            role: 'listbox',
          }),
          node({
            nodeId: 'opt-a1',
            parentNodeId: 'popup',
            id: 'opt-a1',
            role: 'option',
          }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc([
          node({
            nodeId: 'cb-a',
            widgetKey: 'combo-a',
            role: 'combobox',
            ariaControls: 'shared-popup',
            ariaActivedescendant: 'opt-a1',
            location: { path: 'src/ComboA.tsx', line: 12 },
          }),
          node({
            nodeId: 'cb-b',
            widgetKey: 'combo-b',
            role: 'combobox',
            ariaControls: 'shared-popup',
            ariaActivedescendant: 'opt-b1',
            location: { path: 'src/ComboB.tsx', line: 20 },
          }),
          node({
            nodeId: 'popup',
            id: 'shared-popup',
            role: 'listbox',
          }),
          node({
            nodeId: 'opt-b1',
            parentNodeId: 'popup',
            id: 'opt-b1',
            role: 'option',
          }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before, after });

    expect(report.regressions).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      widgetKey: 'combo-a',
      change: 'regressed',
      popupReused: true,
      popupControlSetChanged: true,
      after: {
        status: 'missing-target',
        controlledByWidgetKeys: ['combo-a', 'combo-b'],
      },
    });
    expect(report.unpairedWidgets).toHaveLength(1);
    expect(report.unpairedWidgets[0]).toMatchObject({
      widgetKey: 'combo-b',
      side: 'after',
      snapshot: {
        status: 'valid',
        popupReused: true,
      },
    });
  });

  it('reports ownership cycles as indeterminate without looping', () => {
    const revision = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'cyclic-listbox',
            id: 'list-cycle',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
            ariaOwns: 'grp-a',
          }),
          node({
            nodeId: 'grp-a',
            id: 'grp-a',
            role: 'group',
            ariaOwns: 'grp-b',
          }),
          node({
            nodeId: 'grp-b',
            id: 'grp-b',
            role: 'group',
            ariaOwns: 'grp-a',
          }),
          node({
            nodeId: 'opt-1',
            parentNodeId: 'grp-b',
            id: 'opt-1',
            role: 'option',
          }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before: revision, after: revision });

    expect(report.regressions).toHaveLength(0);
    expect(report.indeterminate).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      change: 'indeterminate',
      after: {
        status: 'unavailable',
        reason: 'ownership-cycle',
      },
    });
  });

  it('reports unknown visibility as indeterminate instead of a defect', () => {
    const before = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'unknown-vis-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({
            nodeId: 'o1',
            parentNodeId: 'lb',
            id: 'opt-1',
            role: 'option',
            visibility: 'visible',
          }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'unknown-vis-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({
            nodeId: 'o1',
            parentNodeId: 'lb',
            id: 'opt-1',
            role: 'option',
            visibility: 'unknown',
          }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions({ before, after });

    expect(report.regressions).toHaveLength(0);
    expect(report.observations).toHaveLength(0);
    expect(report.indeterminate).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      change: 'indeterminate',
      after: {
        status: 'unavailable',
        reason: 'unknown-visibility',
      },
    });
  });

  it('maps defect observations through mapAriaRuleEvidence when provenance and mappings are supplied', () => {
    const before = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'mapped-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-1',
          }),
          node({ nodeId: 'o1', parentNodeId: 'lb', id: 'opt-1', role: 'option' }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc([
          node({
            nodeId: 'lb',
            widgetKey: 'mapped-listbox',
            role: 'listbox',
            ariaActivedescendant: 'opt-gone',
          }),
        ]),
      ],
    };

    const report = compareAriaListboxActiveOptions(
      { before, after },
      { status: 'executed', tool: 'access-first', toolVersion: '1.0.0' },
      {
        version: 'wcag-map-v1',
        rules: [
          {
            tool: 'access-first',
            toolVersion: '1.0.0',
            rule: ARIA_LISTBOX_ACTIVE_OPTION_RULE,
            findingType: 'aria',
            wcag: ['4.1.2'],
          },
        ],
      },
    );

    expect(report.mappingVersion).toBe('wcag-map-v1');
    expect(report.diagnostics).toEqual([
      {
        rule: ARIA_LISTBOX_ACTIVE_OPTION_RULE,
        location: { path: 'src/Listbox.tsx', line: 10 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('rejects malformed input and mismatched provenance/mapping arguments', () => {
    const empty = { documents: [] };
    expect(() =>
      compareAriaListboxActiveOptions(
        { before: empty, after: empty },
        { status: 'executed', tool: 'access-first', toolVersion: '1.0.0' },
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareAriaListboxActiveOptions({
        before: {
          documents: [
            doc([
              node({
                nodeId: 'orphan',
                parentNodeId: 'does-not-exist',
                role: 'option',
              }),
            ]),
          ],
        },
        after: empty,
      }),
    ).toThrow('invalid normalized input');
  });
});
