import { describe, expect, it } from 'vitest';
import {
  ARIA_HIDDEN_FOCUS_COVERAGE_VERSION,
  ARIA_HIDDEN_FOCUS_MAX_NODES,
  ARIA_HIDDEN_FOCUS_MAX_SCOPES,
  ARIA_HIDDEN_FOCUS_RULE,
  evaluateAriaHiddenFocusCoverage,
  type AriaHiddenFocusNode,
} from '../src/aria-hidden-focus-coverage.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-normalizer',
  toolVersion: '1.0.0',
};

const mappedRules = {
  version: 'accessfirst-map-1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: ARIA_HIDDEN_FOCUS_RULE,
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};

const unmappedRules = {
  version: 'accessfirst-map-1',
  rules: [],
};

function node(
  id: string,
  parentId: string | null,
  overrides: Partial<AriaHiddenFocusNode> = {},
): AriaHiddenFocusNode {
  return {
    treeScope: 'doc-root',
    id,
    parentId,
    ariaHidden: 'unset',
    focusability: 'nonfocusable',
    location: { path: 'src/view.tsx', line: 10, column: 2 },
    ...overrides,
  };
}

describe('ARIA hidden focus coverage', () => {
  it('flags a focusable descendant under aria-hidden=true with mapped Tier 0 evidence', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: mappedRules,
      nodes: [
        node('panel', null, { ariaHidden: 'true', location: { path: 'src/view.tsx', line: 5 } }),
        node('submit', 'panel', {
          focusability: 'focusable',
          location: { path: 'src/view.tsx', line: 8, column: 6, endLine: 8, endColumn: 24 },
        }),
      ],
    });

    expect(result).toEqual({
      validatorVersion: ARIA_HIDDEN_FOCUS_COVERAGE_VERSION,
      mappingVersion: 'accessfirst-map-1',
      rule: ARIA_HIDDEN_FOCUS_RULE,
      skippedNonfocusable: 1,
      inconclusiveCount: 0,
      violationCount: 1,
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          status: 'violation',
          treeScope: 'doc-root',
          nodeId: 'submit',
          location: { path: 'src/view.tsx', line: 8, column: 6, endLine: 8, endColumn: 24 },
          hidingAncestorId: 'panel',
          hidingAncestorIds: ['panel'],
          rule: ARIA_HIDDEN_FOCUS_RULE,
          mapping: 'mapped',
          findingType: 'aria',
          wcag: ['4.1.2'],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('tracks the hiding ancestor through nested nodes including an inner aria-hidden=false', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: mappedRules,
      nodes: [
        node('outer', null, { ariaHidden: 'true' }),
        node('wrapper', 'outer', { ariaHidden: 'false' }),
        node('container', 'wrapper', { ariaHidden: 'unset' }),
        node('btn', 'container', {
          focusability: 'focusable',
          location: { path: 'src/dialog.tsx', line: 22, column: 4 },
        }),
      ],
    });

    expect(result.violationCount).toBe(1);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.diagnostics[0]).toMatchObject({
      status: 'violation',
      nodeId: 'btn',
      hidingAncestorId: 'outer',
      hidingAncestorIds: ['outer'],
      location: { path: 'src/dialog.tsx', line: 22, column: 4 },
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
  });

  it('records multiple hiding ancestors from nearest to outermost', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: mappedRules,
      nodes: [
        node('outer', null, { ariaHidden: 'true' }),
        node('middle', 'outer', { ariaHidden: 'false' }),
        node('inner', 'middle', { ariaHidden: 'true' }),
        node('link', 'inner', {
          focusability: 'focusable',
          location: { path: 'src/nav.tsx', line: 14 },
        }),
      ],
    });

    expect(result.violationCount).toBe(1);
    expect(result.diagnostics[0]).toMatchObject({
      status: 'violation',
      nodeId: 'link',
      hidingAncestorId: 'inner',
      hidingAncestorIds: ['inner', 'outer'],
    });
  });

  it('does not flag a visible sibling or a node whose hiding attribute was removed', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: mappedRules,
      nodes: [
        node('root', null, { ariaHidden: 'unset' }),
        node('hidden', 'root', { ariaHidden: 'true' }),
        node('visible-sibling', 'root', {
          ariaHidden: 'unset',
          focusability: 'focusable',
          location: { path: 'src/panel.tsx', line: 10 },
        }),
        node('formerly-hidden', 'root', { ariaHidden: 'unset' }),
        node('unhidden-button', 'formerly-hidden', {
          focusability: 'focusable',
          location: { path: 'src/panel.tsx', line: 18 },
        }),
      ],
    });

    expect(result.violationCount).toBe(0);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.diagnostics).toEqual([]);
  });

  it('skips explicitly nonfocusable controls such as disabled controls under aria-hidden=true', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: mappedRules,
      nodes: [
        node('hidden', null, { ariaHidden: 'true' }),
        node('disabled-btn', 'hidden', {
          focusability: 'nonfocusable',
          location: { path: 'src/form.tsx', line: 9 },
        }),
        node('disabled-input', 'hidden', {
          focusability: 'nonfocusable',
          location: { path: 'src/form.tsx', line: 12 },
        }),
      ],
    });

    expect(result.violationCount).toBe(0);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.skippedNonfocusable).toBe(3);
    expect(result.diagnostics).toEqual([]);
  });

  it('isolates separate tree scopes even when node ids overlap', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: mappedRules,
      nodes: [
        node('host', null, { treeScope: 'light-dom', ariaHidden: 'true' }),
        node('child', 'host', {
          treeScope: 'light-dom',
          focusability: 'focusable',
          location: { path: 'src/light.tsx', line: 4 },
        }),
        // Same parent id in a separate shadow scope with no matching parent in that scope.
        node('child', 'host', {
          treeScope: 'shadow-dom',
          focusability: 'focusable',
          location: { path: 'src/shadow.tsx', line: 4 },
        }),
        node('visible-host', null, { treeScope: 'other-tree', ariaHidden: 'unset' }),
        node('visible-child', 'visible-host', {
          treeScope: 'other-tree',
          focusability: 'focusable',
          location: { path: 'src/other.tsx', line: 4 },
        }),
      ],
    });

    expect(result.violationCount).toBe(1);
    expect(result.inconclusiveCount).toBe(1);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'violation',
        treeScope: 'light-dom',
        nodeId: 'child',
        hidingAncestorId: 'host',
      }),
      expect.objectContaining({
        status: 'inconclusive',
        treeScope: 'shadow-dom',
        nodeId: 'child',
        reason: 'missing_parent',
      }),
    ]);
  });

  it('treats uncertain focusability, dynamic ancestry, missing parents and cycles as inconclusive', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: mappedRules,
      nodes: [
        node('hidden', null, { ariaHidden: 'true' }),
        node('uncertain-ctrl', 'hidden', {
          focusability: 'uncertain',
          location: { path: 'src/a.tsx', line: 1 },
        }),
        node('dyn-parent', null, { ariaHidden: 'dynamic' }),
        node('dyn-child', 'dyn-parent', {
          focusability: 'focusable',
          location: { path: 'src/a.tsx', line: 2 },
        }),
        node('orphan', 'does-not-exist', {
          focusability: 'focusable',
          location: { path: 'src/a.tsx', line: 3 },
        }),
        node('cycle-a', 'cycle-b', {
          ariaHidden: 'unset',
          focusability: 'focusable',
          location: { path: 'src/a.tsx', line: 4 },
        }),
        node('cycle-b', 'cycle-a', {
          ariaHidden: 'unset',
          focusability: 'nonfocusable',
          location: { path: 'src/a.tsx', line: 5 },
        }),
      ],
    });

    expect(result.violationCount).toBe(0);
    expect(result.inconclusiveCount).toBe(4);
    expect(result.diagnostics.map((d) => [d.nodeId, d.reason])).toEqual([
      ['uncertain-ctrl', 'uncertain_focusability'],
      ['dyn-child', 'dynamic_ancestry'],
      ['orphan', 'missing_parent'],
      ['cycle-a', 'cycle'],
    ]);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.evidenceLevel).toBe('static_tool');
      expect(diagnostic.evidence).toEqual({ source: 'static_tool', tier: 0 });
    }
  });

  it('produces identical output regardless of input node ordering', () => {
    const ordered = [
      node('outer', null, { ariaHidden: 'true', location: { path: 'src/z.tsx', line: 1 } }),
      node('inner', 'outer', { ariaHidden: 'false', location: { path: 'src/z.tsx', line: 2 } }),
      node('btn-a', 'inner', {
        focusability: 'focusable',
        location: { path: 'src/a.tsx', line: 3 },
      }),
      node('btn-b', 'outer', {
        focusability: 'focusable',
        location: { path: 'src/b.tsx', line: 1 },
      }),
    ];
    const reversed = [...ordered].reverse();

    expect(
      evaluateAriaHiddenFocusCoverage({ provenance, mappings: mappedRules, nodes: ordered }),
    ).toEqual(
      evaluateAriaHiddenFocusCoverage({ provenance, mappings: mappedRules, nodes: reversed }),
    );
  });

  it('leaves violations unmapped when no matching trusted rule is supplied', () => {
    const result = evaluateAriaHiddenFocusCoverage({
      provenance,
      mappings: unmappedRules,
      nodes: [
        node('hidden', null, { ariaHidden: 'true' }),
        node('btn', 'hidden', {
          focusability: 'focusable',
          location: { path: 'src/unmapped.tsx', line: 7 },
        }),
      ],
    });

    expect(result.violationCount).toBe(1);
    expect(result.diagnostics[0]).toMatchObject({
      status: 'violation',
      mapping: 'unmapped',
      wcag: [],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.diagnostics[0]?.findingType).toBeUndefined();
  });

  it('rejects duplicate ids in the same scope and enforces input bounds', () => {
    expect(() =>
      evaluateAriaHiddenFocusCoverage({
        provenance,
        mappings: mappedRules,
        nodes: [node('dup', null), node('dup', null)],
      }),
    ).toThrow('invalid normalized input');

    const tooManyNodes = Array.from({ length: ARIA_HIDDEN_FOCUS_MAX_NODES + 1 }, (_, i) =>
      node(`n-${i}`, null),
    );
    expect(() =>
      evaluateAriaHiddenFocusCoverage({
        provenance,
        mappings: mappedRules,
        nodes: tooManyNodes,
      }),
    ).toThrow('invalid normalized input');

    const tooManyScopes = Array.from({ length: ARIA_HIDDEN_FOCUS_MAX_SCOPES + 1 }, (_, i) =>
      node('n', null, { treeScope: `scope-${i}` }),
    );
    expect(() =>
      evaluateAriaHiddenFocusCoverage({
        provenance,
        mappings: mappedRules,
        nodes: tooManyScopes,
      }),
    ).toThrow('invalid normalized input');
  });
});
