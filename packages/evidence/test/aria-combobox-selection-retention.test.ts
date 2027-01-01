import { describe, expect, it } from 'vitest';
import {
  ARIA_COMBOBOX_SELECTION_RETENTION_MAX_DOCUMENTS,
  ARIA_COMBOBOX_SELECTION_RETENTION_MAX_OBSERVATIONS,
  ARIA_COMBOBOX_SELECTION_RETENTION_RULE,
  ARIA_COMBOBOX_SELECTION_RETENTION_VERSION,
  compareAriaComboboxSelectionRetention,
  type AriaComboboxSelectionDocument,
  type AriaComboboxSelectionNode,
} from '../src/aria-combobox-selection-retention.js';

const node = (
  path: string,
  line: number,
  extra: Omit<AriaComboboxSelectionNode, 'location'>,
  column?: number,
): AriaComboboxSelectionNode => ({
  location: { path, line, ...(column === undefined ? {} : { column }) },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaComboboxSelectionNode[],
  extra: { complete?: boolean; dynamicContent?: boolean } = {},
): AriaComboboxSelectionDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

const provenance = {
  status: 'executed' as const,
  tool: 'eslint-plugin-jsx-a11y',
  toolVersion: '6.10.0',
};

const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'eslint-plugin-jsx-a11y',
      toolVersion: '6.10.0',
      rule: ARIA_COMBOBOX_SELECTION_RETENTION_RULE,
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};

describe('ARIA combobox selection retention comparison', () => {
  it('reports a retained active option that loses its explicit selected state after rerender', () => {
    const report = compareAriaComboboxSelectionRetention(
      {
        before: {
          documents: [
            doc('doc-1', [
              node(
                'src/search.tsx',
                10,
                {
                  treeScope: 'main',
                  id: 'combo',
                  role: 'combobox',
                  ariaControls: 'listbox',
                  ariaActiveDescendant: 'opt-1',
                  selectionContract: 'selection_follows_focus',
                  selectionMode: 'single',
                },
                3,
              ),
              node('src/search.tsx', 20, { treeScope: 'main', id: 'listbox', role: 'listbox' }),
              node('src/search.tsx', 21, {
                treeScope: 'main',
                id: 'opt-1',
                role: 'option',
                ownerListboxId: 'listbox',
                ariaSelected: 'true',
              }),
              node('src/search.tsx', 22, {
                treeScope: 'main',
                id: 'opt-2',
                role: 'option',
                ownerListboxId: 'listbox',
                ariaSelected: 'false',
              }),
            ]),
          ],
        },
        after: {
          documents: [
            doc('doc-1', [
              node(
                'src/search.tsx',
                10,
                {
                  treeScope: 'main',
                  id: 'combo',
                  role: 'combobox',
                  ariaControls: 'listbox',
                  ariaActiveDescendant: 'opt-1',
                  selectionContract: 'selection_follows_focus',
                  selectionMode: 'single',
                },
                3,
              ),
              node('src/search.tsx', 20, { treeScope: 'main', id: 'listbox', role: 'listbox' }),
              node(
                'src/search.tsx',
                21,
                {
                  treeScope: 'main',
                  id: 'opt-1',
                  role: 'option',
                  ownerListboxId: 'listbox',
                  ariaSelected: 'false',
                },
                5,
              ),
              node('src/search.tsx', 22, {
                treeScope: 'main',
                id: 'opt-2',
                role: 'option',
                ownerListboxId: 'listbox',
                ariaSelected: 'false',
              }),
            ]),
          ],
        },
      },
      provenance,
      mappings,
    );

    expect(report.validatorVersion).toBe(ARIA_COMBOBOX_SELECTION_RETENTION_VERSION);
    expect(report.mappingVersion).toBe('2026.1');
    expect(report.evidenceCeiling).toBe('static_tool');
    expect(report.observationsTruncated).toBe(false);
    expect(report.results).toEqual([
      {
        document: 'doc-1',
        treeScope: 'main',
        controlId: 'combo',
        listboxId: 'listbox',
        location: { path: 'src/search.tsx', line: 10, column: 3 },
        activeLocation: { path: 'src/search.tsx', line: 21, column: 5 },
        beforeActiveId: 'opt-1',
        beforeSelectedId: 'opt-1',
        afterActiveId: 'opt-1',
        status: 'newly_divergent',
        divergenceKind: 'lost_selection',
      },
    ]);
    expect(report.observations).toEqual([
      {
        rule: ARIA_COMBOBOX_SELECTION_RETENTION_RULE,
        location: { path: 'src/search.tsx', line: 10, column: 3 },
      },
    ]);
    expect(report.diagnostics).toEqual([
      {
        rule: ARIA_COMBOBOX_SELECTION_RETENTION_RULE,
        location: { path: 'src/search.tsx', line: 10, column: 3 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('treats a correctly synchronized switch as synchronized with no observations', () => {
    const report = compareAriaComboboxSelectionRetention({
      before: {
        documents: [
          doc('doc-1', [
            node('src/combo.tsx', 10, {
              treeScope: 'root',
              id: 'combo',
              role: 'combobox',
              ariaControls: 'lb',
              ariaActiveDescendant: 'opt-1',
              selectionContract: 'selection_follows_focus',
            }),
            node('src/combo.tsx', 20, { treeScope: 'root', id: 'lb', role: 'listbox' }),
            node('src/combo.tsx', 21, {
              treeScope: 'root',
              id: 'opt-1',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'true',
            }),
            node('src/combo.tsx', 22, {
              treeScope: 'root',
              id: 'opt-2',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'false',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('doc-1', [
            node('src/combo.tsx', 10, {
              treeScope: 'root',
              id: 'combo',
              role: 'combobox',
              ariaControls: 'lb',
              ariaActiveDescendant: 'opt-2',
              selectionContract: 'selection_follows_focus',
            }),
            node('src/combo.tsx', 20, { treeScope: 'root', id: 'lb', role: 'listbox' }),
            node('src/combo.tsx', 21, {
              treeScope: 'root',
              id: 'opt-1',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'false',
            }),
            node('src/combo.tsx', 22, {
              treeScope: 'root',
              id: 'opt-2',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'true',
            }),
          ]),
        ],
      },
    });

    expect(report.results).toEqual([
      {
        document: 'doc-1',
        treeScope: 'root',
        controlId: 'combo',
        listboxId: 'lb',
        location: { path: 'src/combo.tsx', line: 10 },
        activeLocation: { path: 'src/combo.tsx', line: 22 },
        selectedLocation: { path: 'src/combo.tsx', line: 22 },
        beforeActiveId: 'opt-1',
        beforeSelectedId: 'opt-1',
        afterActiveId: 'opt-2',
        afterSelectedId: 'opt-2',
        status: 'synchronized',
      },
    ]);
    expect(report.observations).toEqual([]);
    expect(report.diagnostics).toEqual([]);
  });

  it('reports a stale previous selection when active descendant advances without moving selection', () => {
    const report = compareAriaComboboxSelectionRetention({
      before: {
        documents: [
          doc('doc-1', [
            node('src/combo.tsx', 10, {
              treeScope: 'root',
              id: 'combo',
              role: 'combobox',
              ariaControls: 'lb',
              ariaActiveDescendant: 'opt-1',
              selectionContract: 'selection_follows_focus',
            }),
            node('src/combo.tsx', 20, { treeScope: 'root', id: 'lb', role: 'listbox' }),
            node('src/combo.tsx', 21, {
              treeScope: 'root',
              id: 'opt-1',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'true',
            }),
            node('src/combo.tsx', 22, {
              treeScope: 'root',
              id: 'opt-2',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'false',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('doc-1', [
            node('src/combo.tsx', 10, {
              treeScope: 'root',
              id: 'combo',
              role: 'combobox',
              ariaControls: 'lb',
              ariaActiveDescendant: 'opt-2',
              selectionContract: 'selection_follows_focus',
            }),
            node('src/combo.tsx', 20, { treeScope: 'root', id: 'lb', role: 'listbox' }),
            node('src/combo.tsx', 21, {
              treeScope: 'root',
              id: 'opt-1',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'true',
            }),
            node('src/combo.tsx', 22, {
              treeScope: 'root',
              id: 'opt-2',
              role: 'option',
              ownerListboxId: 'lb',
              ariaSelected: 'false',
            }),
          ]),
        ],
      },
    });

    expect(report.results).toEqual([
      {
        document: 'doc-1',
        treeScope: 'root',
        controlId: 'combo',
        listboxId: 'lb',
        location: { path: 'src/combo.tsx', line: 10 },
        activeLocation: { path: 'src/combo.tsx', line: 22 },
        selectedLocation: { path: 'src/combo.tsx', line: 21 },
        beforeActiveId: 'opt-1',
        beforeSelectedId: 'opt-1',
        afterActiveId: 'opt-2',
        afterSelectedId: 'opt-1',
        status: 'newly_divergent',
        divergenceKind: 'stale_selection',
      },
    ]);
    expect(report.observations).toEqual([
      {
        rule: ARIA_COMBOBOX_SELECTION_RETENTION_RULE,
        location: { path: 'src/combo.tsx', line: 10 },
      },
    ]);
  });

  it('isolates repeated IDs across distinct tree scopes and documents', () => {
    const scopeNodes = (treeScope: string, path: string, afterSelected: 'true' | 'false') => [
      node(path, 10, {
        treeScope,
        id: 'combo',
        role: 'combobox',
        ariaControls: 'lb',
        ariaActiveDescendant: 'opt-1',
        selectionContract: 'selection_follows_focus',
      }),
      node(path, 20, { treeScope, id: 'lb', role: 'listbox' }),
      node(path, 21, {
        treeScope,
        id: 'opt-1',
        role: 'option',
        ownerListboxId: 'lb',
        ariaSelected: afterSelected,
      }),
    ];

    const report = compareAriaComboboxSelectionRetention({
      before: {
        documents: [
          doc('doc-a', [
            ...scopeNodes('scope-2', 'src/b.tsx', 'true'),
            ...scopeNodes('scope-1', 'src/a.tsx', 'true'),
          ]),
          doc('doc-b', scopeNodes('scope-1', 'src/c.tsx', 'true')),
        ],
      },
      after: {
        documents: [
          doc('doc-b', scopeNodes('scope-1', 'src/c.tsx', 'true')),
          doc('doc-a', [
            ...scopeNodes('scope-2', 'src/b.tsx', 'false'),
            ...scopeNodes('scope-1', 'src/a.tsx', 'true'),
          ]),
        ],
      },
    });

    expect(report.results.map((r) => [r.document, r.treeScope, r.status])).toEqual([
      ['doc-a', 'scope-1', 'synchronized'],
      ['doc-a', 'scope-2', 'newly_divergent'],
      ['doc-b', 'scope-1', 'synchronized'],
    ]);
    expect(report.observations).toEqual([
      {
        rule: ARIA_COMBOBOX_SELECTION_RETENTION_RULE,
        location: { path: 'src/b.tsx', line: 10 },
      },
    ]);
  });

  it('skips editable controls without a caller-declared selection-follows-focus contract', () => {
    const baseNodes = (contract?: 'selection_follows_focus' | 'manual' | 'unknown') => [
      node('src/editable.tsx', 5, {
        treeScope: 'main',
        id: 'combo',
        role: 'combobox',
        ariaControls: 'lb',
        ariaActiveDescendant: 'opt-1',
        ...(contract === undefined ? {} : { selectionContract: contract }),
      }),
      node('src/editable.tsx', 15, { treeScope: 'main', id: 'lb', role: 'listbox' }),
      node('src/editable.tsx', 16, {
        treeScope: 'main',
        id: 'opt-1',
        role: 'option',
        ownerListboxId: 'lb',
        ariaSelected: 'false',
      }),
    ];

    for (const contract of [undefined, 'manual', 'unknown'] as const) {
      const report = compareAriaComboboxSelectionRetention({
        before: { documents: [doc('d', baseNodes(contract))] },
        after: { documents: [doc('d', baseNodes(contract))] },
      });
      expect(report.results).toEqual([
        {
          document: 'd',
          treeScope: 'main',
          controlId: 'combo',
          location: { path: 'src/editable.tsx', line: 5 },
          status: 'skipped',
          reason: 'missing_focus_contract',
        },
      ]);
      expect(report.observations).toEqual([]);
    }
  });

  it('marks ambiguous listbox or option ownership as unavailable without emitting observations', () => {
    const makePair = (afterNodes: readonly AriaComboboxSelectionNode[]) =>
      compareAriaComboboxSelectionRetention({
        before: {
          documents: [
            doc('d', [
              node('src/a.tsx', 1, {
                treeScope: 's',
                id: 'combo',
                role: 'combobox',
                ariaControls: 'lb',
                ariaActiveDescendant: 'opt-1',
                selectionContract: 'selection_follows_focus',
              }),
              node('src/a.tsx', 2, { treeScope: 's', id: 'lb', role: 'listbox' }),
              node('src/a.tsx', 3, {
                treeScope: 's',
                id: 'opt-1',
                role: 'option',
                ownerListboxId: 'lb',
                ariaSelected: 'true',
              }),
            ]),
          ],
        },
        after: { documents: [doc('d', afterNodes)] },
      });

    const dupListbox = makePair([
      node('src/a.tsx', 1, {
        treeScope: 's',
        id: 'combo',
        role: 'combobox',
        ariaControls: 'lb',
        ariaActiveDescendant: 'opt-1',
        selectionContract: 'selection_follows_focus',
      }),
      node('src/a.tsx', 2, { treeScope: 's', id: 'lb', role: 'listbox' }),
      node('src/a.tsx', 3, { treeScope: 's', id: 'lb', role: 'listbox' }),
      node('src/a.tsx', 4, {
        treeScope: 's',
        id: 'opt-1',
        role: 'option',
        ownerListboxId: 'lb',
        ariaSelected: 'false',
      }),
    ]);
    expect(dupListbox.results[0]?.status).toBe('unavailable');
    expect(dupListbox.results[0]?.reason).toBe('ambiguous_ownership');
    expect(dupListbox.observations).toEqual([]);

    const foreignOption = makePair([
      node('src/a.tsx', 1, {
        treeScope: 's',
        id: 'combo',
        role: 'combobox',
        ariaControls: 'lb',
        ariaActiveDescendant: 'opt-1',
        selectionContract: 'selection_follows_focus',
      }),
      node('src/a.tsx', 2, { treeScope: 's', id: 'lb', role: 'listbox' }),
      node('src/a.tsx', 3, {
        treeScope: 's',
        id: 'opt-1',
        role: 'option',
        ownerListboxId: 'other-lb',
        ariaSelected: 'false',
      }),
    ]);
    expect(foreignOption.results[0]?.status).toBe('unavailable');
    expect(foreignOption.results[0]?.reason).toBe('ambiguous_ownership');
    expect(foreignOption.observations).toEqual([]);
  });

  it('marks incomplete or dynamic observations as unavailable without emitting observations', () => {
    const nodes = (selected: 'true' | 'false') => [
      node('src/d.tsx', 1, {
        treeScope: 's',
        id: 'combo',
        role: 'combobox',
        ariaControls: 'lb',
        ariaActiveDescendant: 'opt-1',
        selectionContract: 'selection_follows_focus',
      }),
      node('src/d.tsx', 2, { treeScope: 's', id: 'lb', role: 'listbox' }),
      node('src/d.tsx', 3, {
        treeScope: 's',
        id: 'opt-1',
        role: 'option',
        ownerListboxId: 'lb',
        ariaSelected: selected,
      }),
    ];

    const dynamicAfter = compareAriaComboboxSelectionRetention({
      before: { documents: [doc('d', nodes('true'))] },
      after: { documents: [doc('d', nodes('false'), { dynamicContent: true })] },
    });
    expect(dynamicAfter.results[0]?.status).toBe('unavailable');
    expect(dynamicAfter.results[0]?.reason).toBe('incomplete_or_dynamic');
    expect(dynamicAfter.observations).toEqual([]);

    const incompleteBefore = compareAriaComboboxSelectionRetention({
      before: { documents: [doc('d', nodes('true'), { complete: false })] },
      after: { documents: [doc('d', nodes('false'))] },
    });
    expect(incompleteBefore.results[0]?.status).toBe('unavailable');
    expect(incompleteBefore.results[0]?.reason).toBe('incomplete_or_dynamic');
    expect(incompleteBefore.observations).toEqual([]);
  });

  it('does not re-report an unchanged prior divergence and resolves cleared divergences', () => {
    const makeNodes = (selected: 'true' | 'false') => [
      node('src/e.tsx', 1, {
        treeScope: 's',
        id: 'combo',
        role: 'combobox',
        ariaControls: 'lb',
        ariaActiveDescendant: 'opt-1',
        selectionContract: 'selection_follows_focus',
      }),
      node('src/e.tsx', 2, { treeScope: 's', id: 'lb', role: 'listbox' }),
      node('src/e.tsx', 3, {
        treeScope: 's',
        id: 'opt-1',
        role: 'option',
        ownerListboxId: 'lb',
        ariaSelected: selected,
      }),
    ];

    const existing = compareAriaComboboxSelectionRetention({
      before: { documents: [doc('d', makeNodes('false'))] },
      after: { documents: [doc('d', makeNodes('false'))] },
    });
    expect(existing.results[0]?.status).toBe('existing_divergence');
    expect(existing.observations).toEqual([]);

    const resolved = compareAriaComboboxSelectionRetention({
      before: { documents: [doc('d', makeNodes('false'))] },
      after: { documents: [doc('d', makeNodes('true'))] },
    });
    expect(resolved.results[0]?.status).toBe('resolved');
    expect(resolved.observations).toEqual([]);
  });

  it('rejects ambiguous document or control identities and out-of-bounds inputs', () => {
    const valid = doc('d', []);
    const dupDocs = { documents: [valid, doc('d', [])] };
    expect(() =>
      compareAriaComboboxSelectionRetention({ before: dupDocs, after: { documents: [] } }),
    ).toThrow('invalid normalized input');

    const dupCombo = {
      documents: [
        doc('d', [
          node('src/x.tsx', 1, { treeScope: 's', id: 'combo', role: 'combobox' }),
          node('src/x.tsx', 2, { treeScope: 's', id: 'combo', role: 'combobox' }),
        ]),
      ],
    };
    expect(() =>
      compareAriaComboboxSelectionRetention({ before: dupCombo, after: { documents: [] } }),
    ).toThrow('invalid normalized input');

    const tooManyDocs = {
      documents: Array.from(
        { length: ARIA_COMBOBOX_SELECTION_RETENTION_MAX_DOCUMENTS + 1 },
        (_, i) => doc(`d-${i}`, []),
      ),
    };
    expect(() =>
      compareAriaComboboxSelectionRetention({ before: tooManyDocs, after: { documents: [] } }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaComboboxSelectionRetention(
        { before: { documents: [] }, after: { documents: [] } },
        provenance,
      ),
    ).toThrow('invalid normalized input');
  });

  it('caps emitted observations at 1000 while returning sorted results', () => {
    const count = ARIA_COMBOBOX_SELECTION_RETENTION_MAX_OBSERVATIONS + 5;
    const makeSnapshot = (selected: 'true' | 'false') => ({
      documents: [
        doc(
          'bulk',
          Array.from({ length: count }, (_, i) => {
            const suffix = String(count - i).padStart(4, '0');
            return [
              node(`src/bulk-${suffix}.tsx`, 1, {
                treeScope: 'main',
                id: `combo-${suffix}`,
                role: 'combobox',
                ariaControls: `lb-${suffix}`,
                ariaActiveDescendant: `opt-${suffix}`,
                selectionContract: 'selection_follows_focus',
              }),
              node(`src/bulk-${suffix}.tsx`, 2, {
                treeScope: 'main',
                id: `lb-${suffix}`,
                role: 'listbox',
              }),
              node(`src/bulk-${suffix}.tsx`, 3, {
                treeScope: 'main',
                id: `opt-${suffix}`,
                role: 'option',
                ownerListboxId: `lb-${suffix}`,
                ariaSelected: selected,
              }),
            ];
          }).flat(),
        ),
      ],
    });

    const report = compareAriaComboboxSelectionRetention(
      { before: makeSnapshot('true'), after: makeSnapshot('false') },
      provenance,
      mappings,
    );

    expect(report.results).toHaveLength(count);
    expect(report.results[0]?.controlId).toBe('combo-0001');
    expect(report.observations).toHaveLength(ARIA_COMBOBOX_SELECTION_RETENTION_MAX_OBSERVATIONS);
    expect(report.observationsTruncated).toBe(true);
    expect(report.diagnostics).toHaveLength(ARIA_COMBOBOX_SELECTION_RETENTION_MAX_OBSERVATIONS);
    expect(report.diagnostics[0]?.evidenceLevel).toBe('static_tool');
  });
});
