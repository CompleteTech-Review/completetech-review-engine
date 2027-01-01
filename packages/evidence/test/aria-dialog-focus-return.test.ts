import { describe, expect, it } from 'vitest';
import {
  ARIA_DIALOG_FOCUS_RETURN_MAX_CLOSE_ACTIONS,
  ARIA_DIALOG_FOCUS_RETURN_MAX_NODES,
  ARIA_DIALOG_FOCUS_RETURN_MAX_SCOPES,
  ARIA_DIALOG_FOCUS_RETURN_RULE,
  ARIA_DIALOG_FOCUS_RETURN_VERSION,
  compareAriaDialogFocusReturn,
  type AriaDialogCloseAction,
  type AriaDialogNode,
} from '../src/aria-dialog-focus-return.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-normalizer',
  toolVersion: '1.0.0',
};

const unmappedRules = {
  version: 'accessfirst-map-1',
  rules: [],
};

const mappedRules = {
  version: 'accessfirst-map-1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: ARIA_DIALOG_FOCUS_RETURN_RULE,
      findingType: 'aria' as const,
      wcag: ['2.4.3'],
    },
  ],
};

function node(
  id: string,
  parentId: string | null = null,
  overrides: Partial<AriaDialogNode> = {},
): AriaDialogNode {
  return {
    document: 'doc-main',
    id,
    parentId,
    visibility: 'visible',
    focusability: 'focusable',
    disabled: false,
    location: { path: 'src/dialog.tsx', line: 10, column: 2 },
    ...overrides,
  };
}

function closeAction(
  dialogInstanceId: string,
  dialogNodeId: string,
  targetId: string,
  overrides: Partial<AriaDialogCloseAction> = {},
): AriaDialogCloseAction {
  return {
    document: 'doc-main',
    dialogInstanceId,
    closeActionId: 'close-btn',
    dialogNodeId,
    returnTarget: { kind: 'static', targetId },
    location: { path: 'src/dialog.tsx', line: 25, column: 4 },
    ...overrides,
  };
}

describe('ARIA dialog focus return comparison', () => {
  it('reports regressions when a previously resolvable target becomes missing, hidden, disabled, or inside the dismissed subtree', () => {
    const before = {
      nodes: [
        node('page', null, { focusability: 'nonfocusable' }),
        node('open-a', 'page'),
        node('open-b', 'page'),
        node('open-c', 'page'),
        node('open-d', 'page'),
        node('dlg-a', 'page', { focusability: 'nonfocusable' }),
        node('dlg-b', 'page', { focusability: 'nonfocusable' }),
        node('dlg-c', 'page', { focusability: 'nonfocusable' }),
        node('dlg-d', 'page', { focusability: 'nonfocusable' }),
      ],
      closeActions: [
        closeAction('inst-a', 'dlg-a', 'open-a', {
          location: { path: 'src/a.tsx', line: 10 },
        }),
        closeAction('inst-b', 'dlg-b', 'open-b', {
          location: { path: 'src/b.tsx', line: 10 },
        }),
        closeAction('inst-c', 'dlg-c', 'open-c', {
          location: { path: 'src/c.tsx', line: 10 },
        }),
        closeAction('inst-d', 'dlg-d', 'open-d', {
          location: { path: 'src/d.tsx', line: 10 },
        }),
      ],
    };

    const after = {
      nodes: [
        node('page', null, { focusability: 'nonfocusable' }),
        // open-a is missing
        node('open-b', 'page', { visibility: 'hidden' }),
        node('open-c', 'page', { disabled: true }),
        node('open-d', 'dlg-d'),
        node('dlg-a', 'page', { focusability: 'nonfocusable' }),
        node('dlg-b', 'page', { focusability: 'nonfocusable' }),
        node('dlg-c', 'page', { focusability: 'nonfocusable' }),
        node('dlg-d', 'page', { focusability: 'nonfocusable' }),
      ],
      closeActions: before.closeActions,
    };

    const result = compareAriaDialogFocusReturn({
      provenance,
      mappings: unmappedRules,
      before,
      after,
    });

    expect(result.validatorVersion).toBe(ARIA_DIALOG_FOCUS_RETURN_VERSION);
    expect(result.mappingVersion).toBe('accessfirst-map-1');
    expect(result.rule).toBe(ARIA_DIALOG_FOCUS_RETURN_RULE);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.regressionCount).toBe(4);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.retainedValidCount).toBe(0);
    expect(result.skippedUnretained).toBe(0);
    expect(result.inconclusive).toEqual([]);

    expect(result.regressions.map((d) => [d.dialogInstanceId, d.reason])).toEqual([
      ['inst-a', 'missing_target'],
      ['inst-b', 'target_hidden'],
      ['inst-c', 'target_disabled'],
      ['inst-d', 'inside_dismissed_subtree'],
    ]);

    for (const diagnostic of result.regressions) {
      expect(diagnostic.status).toBe('regression');
      expect(diagnostic.mapping).toBe('unmapped');
      expect(diagnostic.wcag).toEqual([]);
      expect(diagnostic.findingType).toBeUndefined();
      expect(diagnostic.evidenceLevel).toBe('static_tool');
      expect(diagnostic.evidence).toEqual({ source: 'static_tool', tier: 0 });
    }
  });

  it('allows nested dialogs returning focus to a control inside the still-open parent dialog', () => {
    const nodes = [
      node('page', null, { focusability: 'nonfocusable' }),
      node('parent-dialog', 'page', { focusability: 'nonfocusable' }),
      node('parent-action', 'parent-dialog'),
      node('child-dialog', 'parent-dialog', { focusability: 'nonfocusable' }),
      node('child-button', 'child-dialog'),
    ];
    const closeActions = [closeAction('child-inst', 'child-dialog', 'parent-action')];

    const result = compareAriaDialogFocusReturn({
      provenance,
      mappings: unmappedRules,
      before: { nodes, closeActions },
      after: { nodes, closeActions },
    });

    expect(result.regressionCount).toBe(0);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.retainedValidCount).toBe(1);
    expect(result.regressions).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('accepts a valid alternative return target without reporting a regression', () => {
    const nodes = [
      node('page', null, { focusability: 'nonfocusable' }),
      node('old-trigger', 'page', { visibility: 'hidden' }),
      node('new-trigger', 'page'),
      node('dlg', 'page', { focusability: 'nonfocusable' }),
    ];

    const result = compareAriaDialogFocusReturn({
      provenance,
      mappings: unmappedRules,
      before: {
        nodes: [
          node('page', null, { focusability: 'nonfocusable' }),
          node('old-trigger', 'page'),
          node('new-trigger', 'page'),
          node('dlg', 'page', { focusability: 'nonfocusable' }),
        ],
        closeActions: [closeAction('inst-1', 'dlg', 'old-trigger')],
      },
      after: {
        nodes,
        closeActions: [closeAction('inst-1', 'dlg', 'new-trigger')],
      },
    });

    expect(result.regressionCount).toBe(0);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.retainedValidCount).toBe(1);
    expect(result.regressions).toEqual([]);
  });

  it('isolates repeated node and dialog ids across documents', () => {
    const before = {
      nodes: [
        node('trigger', null, { document: 'doc-a' }),
        node('dlg', null, { document: 'doc-a', focusability: 'nonfocusable' }),
        node('trigger', null, { document: 'doc-b' }),
        node('dlg', null, { document: 'doc-b', focusability: 'nonfocusable' }),
      ],
      closeActions: [
        closeAction('inst', 'dlg', 'trigger', {
          document: 'doc-a',
          location: { path: 'src/doc-a.tsx', line: 12 },
        }),
        closeAction('inst', 'dlg', 'trigger', {
          document: 'doc-b',
          location: { path: 'src/doc-b.tsx', line: 12 },
        }),
      ],
    };

    // Hide trigger only in doc-b; doc-a must remain valid.
    const after = {
      nodes: [
        node('trigger', null, { document: 'doc-a' }),
        node('dlg', null, { document: 'doc-a', focusability: 'nonfocusable' }),
        node('trigger', null, { document: 'doc-b', visibility: 'hidden' }),
        node('dlg', null, { document: 'doc-b', focusability: 'nonfocusable' }),
      ],
      closeActions: before.closeActions,
    };

    const result = compareAriaDialogFocusReturn({
      provenance,
      mappings: unmappedRules,
      before,
      after,
    });

    expect(result.retainedValidCount).toBe(1);
    expect(result.regressionCount).toBe(1);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.regressions[0]).toMatchObject({
      document: 'doc-b',
      dialogInstanceId: 'inst',
      reason: 'target_hidden',
    });
  });

  it('separates unresolved dynamic references from definite regressions', () => {
    const nodes = [
      node('page', null, { focusability: 'nonfocusable' }),
      node('trigger', 'page'),
      node('dlg', 'page', { focusability: 'nonfocusable' }),
    ];

    const result = compareAriaDialogFocusReturn({
      provenance,
      mappings: unmappedRules,
      before: {
        nodes,
        closeActions: [closeAction('inst-1', 'dlg', 'trigger')],
      },
      after: {
        nodes,
        closeActions: [
          closeAction('inst-1', 'dlg', 'trigger', {
            returnTarget: { kind: 'dynamic', expression: 'lastActiveElement' },
          }),
        ],
      },
    });

    expect(result.regressionCount).toBe(0);
    expect(result.inconclusiveCount).toBe(1);
    expect(result.regressions).toEqual([]);
    expect(result.inconclusive[0]).toMatchObject({
      status: 'inconclusive',
      dialogInstanceId: 'inst-1',
      reason: 'dynamic_reference',
      reasons: ['dynamic_reference'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('separates duplicate targets and incomplete visibility, focusability, or disabled facts from regressions', () => {
    const before = {
      nodes: [
        node('page', null, { focusability: 'nonfocusable' }),
        node('dup-btn', 'page'),
        node('vis-btn', 'page'),
        node('foc-btn', 'page'),
        node('dis-btn', 'page'),
        node('dlg-dup', 'page', { focusability: 'nonfocusable' }),
        node('dlg-vis', 'page', { focusability: 'nonfocusable' }),
        node('dlg-foc', 'page', { focusability: 'nonfocusable' }),
        node('dlg-dis', 'page', { focusability: 'nonfocusable' }),
      ],
      closeActions: [
        closeAction('inst-dup', 'dlg-dup', 'dup-btn', {
          location: { path: 'src/1.tsx', line: 1 },
        }),
        closeAction('inst-vis', 'dlg-vis', 'vis-btn', {
          location: { path: 'src/2.tsx', line: 1 },
        }),
        closeAction('inst-foc', 'dlg-foc', 'foc-btn', {
          location: { path: 'src/3.tsx', line: 1 },
        }),
        closeAction('inst-dis', 'dlg-dis', 'dis-btn', {
          location: { path: 'src/4.tsx', line: 1 },
        }),
      ],
    };

    const after = {
      nodes: [
        node('page', null, { focusability: 'nonfocusable' }),
        node('dup-btn', 'page', { location: { path: 'src/1.tsx', line: 5 } }),
        node('dup-btn', 'page', { location: { path: 'src/1.tsx', line: 9 } }),
        node('vis-btn', 'page', { visibility: 'unknown' }),
        node('foc-btn', 'page', { focusability: 'unknown' }),
        node('dis-btn', 'page', { disabled: 'unknown' }),
        node('dlg-dup', 'page', { focusability: 'nonfocusable' }),
        node('dlg-vis', 'page', { focusability: 'nonfocusable' }),
        node('dlg-foc', 'page', { focusability: 'nonfocusable' }),
        node('dlg-dis', 'page', { focusability: 'nonfocusable' }),
      ],
      closeActions: before.closeActions,
    };

    const result = compareAriaDialogFocusReturn({
      provenance,
      mappings: unmappedRules,
      before,
      after,
    });

    expect(result.regressionCount).toBe(0);
    expect(result.inconclusiveCount).toBe(4);
    expect(result.regressions).toEqual([]);
    expect(result.inconclusive.map((d) => [d.dialogInstanceId, d.reason])).toEqual([
      ['inst-dup', 'duplicate_target'],
      ['inst-vis', 'incomplete_visibility'],
      ['inst-foc', 'incomplete_focusability'],
      ['inst-dis', 'incomplete_disabled'],
    ]);
  });

  it('produces identical output regardless of input ordering and skips unretained close actions', () => {
    const beforeNodes = [
      node('page', null, { focusability: 'nonfocusable' }),
      node('t1', 'page'),
      node('t2', 'page'),
      node('d1', 'page', { focusability: 'nonfocusable' }),
      node('d2', 'page', { focusability: 'nonfocusable' }),
    ];
    const beforeActions = [
      closeAction('inst-1', 'd1', 't1', { location: { path: 'src/z.tsx', line: 5 } }),
      closeAction('inst-2', 'd2', 't2', { location: { path: 'src/a.tsx', line: 5 } }),
      closeAction('removed', 'd1', 't1', {
        closeActionId: 'only-before',
        location: { path: 'src/old.tsx', line: 1 },
      }),
    ];
    const afterNodes = [
      node('page', null, { focusability: 'nonfocusable' }),
      node('t1', 'page', { visibility: 'hidden' }),
      node('t2', 'page', { visibility: 'unknown' }),
      node('d1', 'page', { focusability: 'nonfocusable' }),
      node('d2', 'page', { focusability: 'nonfocusable' }),
    ];
    const afterActions = [
      closeAction('inst-1', 'd1', 't1', { location: { path: 'src/z.tsx', line: 5 } }),
      closeAction('inst-2', 'd2', 't2', { location: { path: 'src/a.tsx', line: 5 } }),
      closeAction('added', 'd1', 't1', {
        closeActionId: 'only-after',
        location: { path: 'src/new.tsx', line: 1 },
      }),
    ];

    const first = compareAriaDialogFocusReturn({
      provenance,
      mappings: mappedRules,
      before: { nodes: beforeNodes, closeActions: beforeActions },
      after: { nodes: afterNodes, closeActions: afterActions },
    });
    const reversed = compareAriaDialogFocusReturn({
      provenance,
      mappings: mappedRules,
      before: {
        nodes: [...beforeNodes].reverse(),
        closeActions: [...beforeActions].reverse(),
      },
      after: {
        nodes: [...afterNodes].reverse(),
        closeActions: [...afterActions].reverse(),
      },
    });

    expect(first).toEqual(reversed);
    expect(first.skippedUnretained).toBe(2);
    expect(first.regressions[0]).toMatchObject({
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['2.4.3'],
    });
  });

  it('reports target_removed when a previously resolvable static target becomes none', () => {
    const nodes = [
      node('page', null, { focusability: 'nonfocusable' }),
      node('trigger', 'page'),
      node('dlg', 'page', { focusability: 'nonfocusable' }),
    ];

    const result = compareAriaDialogFocusReturn({
      provenance,
      mappings: unmappedRules,
      before: { nodes, closeActions: [closeAction('inst-1', 'dlg', 'trigger')] },
      after: {
        nodes,
        closeActions: [closeAction('inst-1', 'dlg', 'trigger', { returnTarget: { kind: 'none' } })],
      },
    });

    expect(result.regressionCount).toBe(1);
    expect(result.regressions[0]?.reason).toBe('target_removed');
  });

  it('rejects duplicate close action identities and enforces input bounds', () => {
    const validNodes = [node('dlg', null, { focusability: 'nonfocusable' })];
    const dupAction = closeAction('inst-1', 'dlg', 'missing');

    expect(() =>
      compareAriaDialogFocusReturn({
        provenance,
        mappings: unmappedRules,
        before: { nodes: validNodes, closeActions: [dupAction, dupAction] },
        after: { nodes: validNodes, closeActions: [] },
      }),
    ).toThrow('invalid normalized input');

    const tooManyNodes = Array.from({ length: ARIA_DIALOG_FOCUS_RETURN_MAX_NODES + 1 }, (_, i) =>
      node(`n-${i}`),
    );
    expect(() =>
      compareAriaDialogFocusReturn({
        provenance,
        mappings: unmappedRules,
        before: { nodes: tooManyNodes, closeActions: [] },
        after: { nodes: [], closeActions: [] },
      }),
    ).toThrow('invalid normalized input');

    const tooManyDocs = Array.from({ length: ARIA_DIALOG_FOCUS_RETURN_MAX_SCOPES + 1 }, (_, i) =>
      node('n', null, { document: `doc-${i}` }),
    );
    expect(() =>
      compareAriaDialogFocusReturn({
        provenance,
        mappings: unmappedRules,
        before: { nodes: tooManyDocs, closeActions: [] },
        after: { nodes: [], closeActions: [] },
      }),
    ).toThrow('invalid normalized input');

    const tooManyActions = Array.from(
      { length: ARIA_DIALOG_FOCUS_RETURN_MAX_CLOSE_ACTIONS + 1 },
      (_, i) => closeAction(`inst-${i}`, 'dlg', 'missing'),
    );
    expect(() =>
      compareAriaDialogFocusReturn({
        provenance,
        mappings: unmappedRules,
        before: { nodes: validNodes, closeActions: tooManyActions },
        after: { nodes: [], closeActions: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
