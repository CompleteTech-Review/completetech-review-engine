import { describe, expect, it } from 'vitest';
import {
  ARIA_COMBOBOX_POPUP_ROLE_RULE,
  ARIA_COMBOBOX_POPUP_ROLE_VERSION,
  inspectAriaComboboxPopupRoles,
  type AriaComboboxPopupNode,
} from '../src/aria-combobox-popup-role.js';

const node = (
  path: string,
  line: number,
  extra: Omit<AriaComboboxPopupNode, 'location'>,
  column?: number,
): AriaComboboxPopupNode => ({
  location: { path, line, ...(column === undefined ? {} : { column }) },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaComboboxPopupNode[],
  extra: { complete?: boolean; dynamicContent?: boolean } = {},
) => ({ id, complete: true, dynamicContent: false, nodes, ...extra });

describe('ARIA combobox popup role agreement inspection', () => {
  it('reports a mismatch on an expanded combobox and maps static evidence from caller mappings', () => {
    const report = inspectAriaComboboxPopupRoles(
      {
        documents: [
          doc('search', [
            node(
              'src/search.tsx',
              12,
              {
                treeScope: 'main',
                role: 'combobox',
                ariaExpanded: 'true',
                ariaHaspopup: 'tree',
                ariaControls: 'search-popup',
              },
              5,
            ),
            node(
              'src/search.tsx',
              24,
              { treeScope: 'main', id: 'search-popup', role: 'listbox' },
              3,
            ),
          ]),
        ],
      },
      { status: 'executed', tool: 'eslint-plugin-jsx-a11y', toolVersion: '6.10.0' },
      {
        version: '2026.1',
        rules: [
          {
            tool: 'eslint-plugin-jsx-a11y',
            toolVersion: '6.10.0',
            rule: ARIA_COMBOBOX_POPUP_ROLE_RULE,
            findingType: 'aria',
            wcag: ['4.1.2'],
          },
        ],
      },
    );

    expect(report.validatorVersion).toBe(ARIA_COMBOBOX_POPUP_ROLE_VERSION);
    expect(report.mappingVersion).toBe('2026.1');
    expect(report.results).toEqual([
      {
        document: 'search',
        treeScope: 'main',
        attribute: 'aria-controls',
        token: 'search-popup',
        location: { path: 'src/search.tsx', line: 12, column: 5 },
        targetLocation: { path: 'src/search.tsx', line: 24, column: 3 },
        expanded: 'expanded',
        popupSource: 'explicit',
        expectedPopup: 'tree',
        actualRole: 'listbox',
        targetStatus: 'resolved',
        status: 'mismatch',
      },
    ]);
    expect(report.observations).toEqual([
      {
        rule: ARIA_COMBOBOX_POPUP_ROLE_RULE,
        location: { path: 'src/search.tsx', line: 12, column: 5 },
      },
    ]);
    expect(report.diagnostics).toEqual([
      {
        rule: ARIA_COMBOBOX_POPUP_ROLE_RULE,
        location: { path: 'src/search.tsx', line: 12, column: 5 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('treats omitted aria-haspopup on a combobox as an implicit listbox separately from explicit types', () => {
    const report = inspectAriaComboboxPopupRoles({
      documents: [
        doc('widgets', [
          node('src/combo.tsx', 1, {
            treeScope: 'doc',
            role: 'combobox',
            ariaExpanded: 'true',
            ariaControls: 'implicit-list',
          }),
          node('src/combo.tsx', 2, { treeScope: 'doc', id: 'implicit-list', role: 'listbox' }),
          node('src/combo.tsx', 3, {
            treeScope: 'doc',
            role: 'combobox',
            ariaHaspopup: 'true',
            ariaControls: 'menu-popup',
          }),
          node('src/combo.tsx', 4, { treeScope: 'doc', id: 'menu-popup', role: 'menu' }),
          node('src/combo.tsx', 5, {
            treeScope: 'doc',
            role: 'combobox',
            ariaHaspopup: 'true',
            ariaControls: 'implicit-list',
          }),
          node('src/combo.tsx', 6, {
            treeScope: 'doc',
            role: 'combobox',
            ariaHaspopup: 'tree',
            ariaControls: 'tree-popup',
          }),
          node('src/combo.tsx', 7, { treeScope: 'doc', id: 'tree-popup', role: 'tree' }),
          node('src/combo.tsx', 8, {
            treeScope: 'doc',
            role: 'combobox',
            ariaHaspopup: 'grid',
            ariaControls: 'grid-popup',
          }),
          node('src/combo.tsx', 9, { treeScope: 'doc', id: 'grid-popup', role: 'grid' }),
          node('src/combo.tsx', 10, {
            treeScope: 'doc',
            role: 'combobox',
            ariaHaspopup: 'dialog',
            ariaControls: 'dialog-popup',
          }),
          node('src/combo.tsx', 11, { treeScope: 'doc', id: 'dialog-popup', role: 'dialog' }),
        ]),
      ],
    });

    expect(
      report.results.map(({ popupSource, expectedPopup, actualRole, status }) => ({
        popupSource,
        expectedPopup,
        actualRole,
        status,
      })),
    ).toEqual([
      { popupSource: 'implicit', expectedPopup: 'listbox', actualRole: 'listbox', status: 'match' },
      { popupSource: 'explicit', expectedPopup: 'menu', actualRole: 'menu', status: 'match' },
      { popupSource: 'explicit', expectedPopup: 'menu', actualRole: 'listbox', status: 'mismatch' },
      { popupSource: 'explicit', expectedPopup: 'tree', actualRole: 'tree', status: 'match' },
      { popupSource: 'explicit', expectedPopup: 'grid', actualRole: 'grid', status: 'match' },
      { popupSource: 'explicit', expectedPopup: 'dialog', actualRole: 'dialog', status: 'match' },
    ]);
    expect(report.observations).toEqual([
      { rule: ARIA_COMBOBOX_POPUP_ROLE_RULE, location: { path: 'src/combo.tsx', line: 5 } },
    ]);
  });

  it('allows two combobox controls to share one popup within the same document scope', () => {
    const report = inspectAriaComboboxPopupRoles({
      documents: [
        doc('shared', [
          node('src/filters.tsx', 10, {
            treeScope: 'toolbar',
            role: 'combobox',
            ariaHaspopup: 'listbox',
            ariaControls: 'shared-options',
          }),
          node('src/filters.tsx', 20, {
            treeScope: 'toolbar',
            role: 'combobox',
            ariaHaspopup: 'grid',
            ariaControls: 'shared-options',
          }),
          node('src/filters.tsx', 30, {
            treeScope: 'toolbar',
            id: 'shared-options',
            role: 'listbox',
          }),
        ]),
      ],
    });

    expect(report.results.map(({ location, status }) => [location.line, status])).toEqual([
      [10, 'match'],
      [20, 'mismatch'],
    ]);
    expect(report.observations).toEqual([
      { rule: ARIA_COMBOBOX_POPUP_ROLE_RULE, location: { path: 'src/filters.tsx', line: 20 } },
    ]);
  });

  it('isolates IDs by document and treeScope and keeps ambiguous targets unavailable', () => {
    const report = inspectAriaComboboxPopupRoles({
      documents: [
        doc('first', [
          node('src/a.tsx', 1, {
            treeScope: 'shadow',
            role: 'combobox',
            ariaControls: 'dup-popup',
          }),
          node('src/a.tsx', 2, { treeScope: 'document', id: 'dup-popup', role: 'menu' }),
          node('src/a.tsx', 3, { treeScope: 'shadow', id: 'dup-popup', role: 'listbox' }),
          node('src/a.tsx', 4, { treeScope: 'shadow', id: 'dup-popup', role: 'tree' }),
        ]),
        doc('second', [
          node('src/b.tsx', 1, {
            treeScope: 'shadow',
            role: 'combobox',
            ariaControls: 'dup-popup',
          }),
          node('src/b.tsx', 2, { treeScope: 'shadow', id: 'dup-popup', role: 'listbox' }),
        ]),
      ],
    });

    expect(
      report.results.map(({ document, treeScope, targetStatus, status, reason }) => ({
        document,
        treeScope,
        targetStatus,
        status,
        reason,
      })),
    ).toEqual([
      {
        document: 'first',
        treeScope: 'shadow',
        targetStatus: 'ambiguous',
        status: 'unavailable',
        reason: 'ambiguous-target',
      },
      {
        document: 'second',
        treeScope: 'shadow',
        targetStatus: 'resolved',
        status: 'match',
        reason: undefined,
      },
    ]);
    expect(report.observations).toEqual([]);
  });

  it('keeps a collapsed control with an absent popup and other unavailable states distinct from mismatches', () => {
    const report = inspectAriaComboboxPopupRoles({
      documents: [
        doc('collapsed', [
          node('src/c.tsx', 1, {
            treeScope: 'root',
            role: 'combobox',
            ariaExpanded: 'false',
            ariaControls: 'unmounted-popup',
          }),
        ]),
        doc(
          'dynamic',
          [
            node('src/d.tsx', 2, {
              treeScope: 'root',
              role: 'combobox',
              ariaExpanded: 'true',
              ariaControls: 'late-popup',
            }),
          ],
          { dynamicContent: true },
        ),
        doc('complete-absent', [
          node('src/e.tsx', 3, {
            treeScope: 'root',
            role: 'combobox',
            ariaExpanded: 'true',
            ariaControls: 'missing-popup',
          }),
        ]),
        doc('unknown-role', [
          node('src/f.tsx', 4, {
            treeScope: 'root',
            role: 'combobox',
            ariaControls: 'no-role',
          }),
          node('src/f.tsx', 5, { treeScope: 'root', id: 'no-role' }),
        ]),
      ],
    });

    expect(
      report.results.map(({ document, status, reason }) => [document, status, reason]),
    ).toEqual([
      ['collapsed', 'unavailable', 'collapsed-popup-absent'],
      ['dynamic', 'unavailable', 'incomplete-document'],
      ['complete-absent', 'unavailable', 'target-absent'],
      ['unknown-role', 'unavailable', 'unknown-target-role'],
    ]);
    expect(report.observations).toEqual([]);
  });

  it('keeps resolved targets in incomplete and dynamic documents unavailable', () => {
    const report = inspectAriaComboboxPopupRoles({
      documents: [
        doc(
          'dynamic-resolved',
          [
            node('src/dynamic.tsx', 1, {
              treeScope: 'root',
              role: 'combobox',
              ariaHaspopup: 'tree',
              ariaControls: 'popup',
            }),
            node('src/dynamic.tsx', 2, { treeScope: 'root', id: 'popup', role: 'listbox' }),
          ],
          { dynamicContent: true },
        ),
        doc(
          'incomplete-resolved',
          [
            node('src/incomplete.tsx', 3, {
              treeScope: 'root',
              role: 'combobox',
              ariaHaspopup: 'tree',
              ariaControls: 'popup',
            }),
            node('src/incomplete.tsx', 4, { treeScope: 'root', id: 'popup', role: 'listbox' }),
          ],
          { complete: false },
        ),
      ],
    });

    expect(
      report.results.map(({ document, targetLocation, actualRole, status, reason }) => ({
        document,
        targetLocation,
        actualRole,
        status,
        reason,
      })),
    ).toEqual([
      {
        document: 'dynamic-resolved',
        targetLocation: { path: 'src/dynamic.tsx', line: 2 },
        actualRole: 'listbox',
        status: 'unavailable',
        reason: 'incomplete-document',
      },
      {
        document: 'incomplete-resolved',
        targetLocation: { path: 'src/incomplete.tsx', line: 4 },
        actualRole: 'listbox',
        status: 'unavailable',
        reason: 'incomplete-document',
      },
    ]);
    expect(report.observations).toEqual([]);
  });

  it('caps mapped observations at the evidence mapper limit', () => {
    const nodes: AriaComboboxPopupNode[] = [];
    for (let index = 1; index <= 1001; index++) {
      nodes.push(
        node('src/many.tsx', index, {
          treeScope: 'root',
          role: 'combobox',
          ariaHaspopup: 'tree',
          ariaControls: `popup-${index}`,
        }),
        node('src/many.tsx', index + 2000, {
          treeScope: 'root',
          id: `popup-${index}`,
          role: 'listbox',
        }),
      );
    }

    const report = inspectAriaComboboxPopupRoles(
      { documents: [doc('many', nodes)] },
      { status: 'executed', tool: 'axe', toolVersion: '4.10.0' },
      {
        version: '2026.1',
        rules: [
          {
            tool: 'axe',
            toolVersion: '4.10.0',
            rule: ARIA_COMBOBOX_POPUP_ROLE_RULE,
            findingType: 'aria',
            wcag: ['4.1.2'],
          },
        ],
      },
    );

    expect(report.results).toHaveLength(1001);
    expect(report.results.every(({ status }) => status === 'mismatch')).toBe(true);
    expect(report.observations).toHaveLength(1000);
    expect(report.diagnostics).toHaveLength(1000);
  });

  it('rejects unpaired provenance/mapping arguments and duplicate document ids', () => {
    expect(() =>
      inspectAriaComboboxPopupRoles(
        { documents: [] },
        { status: 'executed', tool: 'axe', toolVersion: '4.10.0' },
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      inspectAriaComboboxPopupRoles({ documents: [doc('same', []), doc('same', [])] }),
    ).toThrow('invalid normalized input');
  });
});
