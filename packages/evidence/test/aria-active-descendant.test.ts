import { describe, expect, it } from 'vitest';
import {
  ARIA_ACTIVE_DESCENDANT_MAX_TRAVERSAL_STEPS,
  checkAriaActiveDescendant,
  type AriaActiveDescendantCheckInput,
  type AriaActiveDescendantDocument,
  type AriaActiveDescendantNode,
  type AriaActiveDescendantObservation,
  type AriaActiveDescendantRolePolicy,
} from '../src/aria-active-descendant.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-normalizer',
  toolVersion: '1.0.0',
};

const mappings = {
  version: 'accessfirst-map-1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: 'aria/activedescendant',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};

const comboboxPolicy: AriaActiveDescendantRolePolicy = {
  sourceRole: 'combobox',
  targetRoles: ['option'],
  allowedRelationships: ['descendant', 'owned_descendant', 'controlled_popup'],
  allowedPopupRoles: ['listbox'],
  rule: 'aria/activedescendant',
};

const listboxPolicy: AriaActiveDescendantRolePolicy = {
  sourceRole: 'listbox',
  targetRoles: ['option'],
  allowedRelationships: ['descendant', 'owned_descendant'],
  rule: 'aria/activedescendant',
};

const strictDescendantPolicy: AriaActiveDescendantRolePolicy = {
  sourceRole: 'listbox',
  targetRoles: ['option'],
  allowedRelationships: ['descendant'],
  rule: 'aria/activedescendant',
};

const baseRolePolicies = {
  version: 'aria-activedescendant-policies-1',
  policies: [comboboxPolicy, listboxPolicy],
};

const doc = (
  documentId: string,
  ownershipComplete = true,
  controlsComplete = true,
): AriaActiveDescendantDocument => ({
  documentId,
  ownershipComplete,
  controlsComplete,
});

const node = (
  overrides: Partial<AriaActiveDescendantNode> & Pick<AriaActiveDescendantNode, 'nodeId'>,
): AriaActiveDescendantNode => ({
  documentId: 'doc-1',
  role: null,
  parentNodeId: null,
  connected: true,
  ...overrides,
});

const obs = (
  overrides: Partial<AriaActiveDescendantObservation> &
    Pick<AriaActiveDescendantObservation, 'sourceNodeId' | 'targetId'>,
): AriaActiveDescendantObservation => ({
  documentId: 'doc-1',
  location: { path: 'src/combobox.tsx', line: 10, column: 2 },
  ...overrides,
});

function run(overrides: Partial<AriaActiveDescendantCheckInput>) {
  return checkAriaActiveDescendant({
    provenance,
    mappings,
    rolePolicies: baseRolePolicies,
    documents: [doc('doc-1')],
    nodes: [],
    observations: [],
    ...overrides,
  });
}

describe('checkAriaActiveDescendant', () => {
  it('accepts a direct DOM descendant with matching role policy and Tier 0 static_tool mapping', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox', id: 'list-1' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'lb' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.validatorVersion).toBe('1.0.0');
    expect(result.policyVersion).toBe('aria-activedescendant-policies-1');
    expect(result.mappingVersion).toBe('accessfirst-map-1');
    expect(result.diagnostics).toEqual([
      {
        documentId: 'doc-1',
        sourceNodeId: 'lb',
        sourceRole: 'listbox',
        targetId: 'opt-1',
        targetNodeId: 'opt',
        targetRole: 'option',
        location: { path: 'src/combobox.tsx', line: 10, column: 2 },
        status: 'valid',
        relationship: 'descendant',
        rule: 'aria/activedescendant',
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('accepts an owned descendant when policy allows owned_descendant', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox', ownsIds: ['owned-group'] }),
        node({ nodeId: 'grp', role: 'group', id: 'owned-group' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'grp' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'valid',
      relationship: 'owned_descendant',
      targetNodeId: 'opt',
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('reports an owned descendant as invalid when policy only allows direct descendants', () => {
    const result = run({
      rolePolicies: { version: 'strict-1', policies: [strictDescendantPolicy] },
      nodes: [
        node({ nodeId: 'lb', role: 'listbox', ownsIds: ['opt-1'] }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'invalid',
      reason: 'outside_permitted_subtree',
      targetNodeId: 'opt',
      targetRole: 'option',
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
    });
  });

  it('accepts a target inside a supported controlled popup container', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'cb', role: 'combobox', controlsIds: ['popup-list'] }),
        node({ nodeId: 'popup', role: 'listbox', id: 'popup-list' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'popup' }),
      ],
      observations: [obs({ sourceNodeId: 'cb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'valid',
      relationship: 'controlled_popup',
      targetNodeId: 'opt',
      targetRole: 'option',
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
  });

  it('rejects a target inside a controlled popup whose role is not allowed by the policy', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'cb', role: 'combobox', controlsIds: ['popup-dialog'] }),
        node({ nodeId: 'popup', role: 'dialog', id: 'popup-dialog' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'popup' }),
      ],
      observations: [obs({ sourceNodeId: 'cb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'invalid',
      reason: 'outside_permitted_subtree',
      targetNodeId: 'opt',
      mapping: 'mapped',
    });
  });

  it('reports an existing target outside the permitted subtree as invalid', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'other-lb', role: 'listbox' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'other-lb' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'invalid',
      reason: 'outside_permitted_subtree',
      targetId: 'opt-1',
      targetNodeId: 'opt',
      targetRole: 'option',
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('reports duplicate IDs in the same document as inconclusive with sorted node IDs', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'opt-b', role: 'option', id: 'dup', parentNodeId: 'lb' }),
        node({ nodeId: 'opt-a', role: 'option', id: 'dup', parentNodeId: 'lb' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'dup' } })],
    });

    expect(result.diagnostics[0]).toEqual({
      documentId: 'doc-1',
      sourceNodeId: 'lb',
      sourceRole: 'listbox',
      targetId: 'dup',
      location: { path: 'src/combobox.tsx', line: 10, column: 2 },
      status: 'inconclusive',
      reason: 'duplicate_id',
      duplicateNodeIds: ['opt-a', 'opt-b'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.diagnostics[0]).not.toHaveProperty('mapping');
    expect(result.diagnostics[0]).not.toHaveProperty('wcag');
  });

  it('scopes identical IDs strictly to their own document', () => {
    const result = run({
      documents: [doc('doc-a'), doc('doc-b')],
      nodes: [
        node({ documentId: 'doc-a', nodeId: 'lb-a', role: 'listbox' }),
        node({
          documentId: 'doc-a',
          nodeId: 'opt-a',
          role: 'option',
          id: 'shared-id',
          parentNodeId: 'lb-a',
        }),
        node({ documentId: 'doc-b', nodeId: 'lb-b', role: 'listbox' }),
        node({ documentId: 'doc-b', nodeId: 'opt-b', role: 'option', id: 'shared-id' }),
      ],
      observations: [
        obs({
          documentId: 'doc-a',
          sourceNodeId: 'lb-a',
          targetId: { kind: 'literal', id: 'shared-id' },
        }),
        obs({
          documentId: 'doc-b',
          sourceNodeId: 'lb-b',
          targetId: { kind: 'literal', id: 'shared-id' },
        }),
      ],
    });

    expect(result.diagnostics[0]).toMatchObject({
      documentId: 'doc-a',
      status: 'valid',
      relationship: 'descendant',
      targetNodeId: 'opt-a',
    });
    expect(result.diagnostics[1]).toMatchObject({
      documentId: 'doc-b',
      status: 'invalid',
      reason: 'outside_permitted_subtree',
      targetNodeId: 'opt-b',
    });
  });

  it('reports detached targets as invalid when a rule mapping is supplied', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'lb', connected: false }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'invalid',
      reason: 'detached_target',
      targetNodeId: 'opt',
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
  });

  it('reports incomplete ownership evidence as inconclusive when target is not a direct descendant', () => {
    const result = run({
      documents: [doc('doc-1', false, true)],
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'incomplete_ownership',
      targetNodeId: 'opt',
    });
    expect(result.diagnostics[0]).not.toHaveProperty('mapping');
    expect(result.diagnostics[0]).not.toHaveProperty('wcag');
  });

  it('handles parent and aria-owns cycles without unbounded traversal', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox', ownsIds: ['grp-a'] }),
        node({
          nodeId: 'grp-a',
          role: 'group',
          id: 'grp-a',
          parentNodeId: 'grp-b',
          ownsIds: ['grp-b'],
        }),
        node({
          nodeId: 'grp-b',
          role: 'group',
          id: 'grp-b',
          parentNodeId: 'grp-a',
          ownsIds: ['grp-a'],
        }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'cycle_detected',
      targetNodeId: 'opt',
    });
    expect(result.diagnostics[0]).not.toHaveProperty('wcag');
  });

  it('evaluates a deep valid descendant chain within the bounded traversal cap', () => {
    const nodes: AriaActiveDescendantNode[] = [node({ nodeId: 'lb', role: 'listbox' })];
    const chainLength = Math.min(ARIA_ACTIVE_DESCENDANT_MAX_TRAVERSAL_STEPS, 500);
    for (let i = 0; i < chainLength; i++) {
      nodes.push(
        node({
          nodeId: `n-${i}`,
          role: 'group',
          parentNodeId: i === 0 ? 'lb' : `n-${i - 1}`,
        }),
      );
    }
    nodes.push(node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'n-499' }));

    const result = run({
      nodes,
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'valid',
      relationship: 'descendant',
      targetNodeId: 'opt',
    });
  });

  it('reports missing_wcag_mapping and unknown_role_policy without static_tool match fields', () => {
    const noMapping = run({
      mappings: { version: 'empty', rules: [] },
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'lb' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(noMapping.diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'missing_wcag_mapping',
    });
    expect(noMapping.diagnostics[0]).not.toHaveProperty('mapping');
    expect(noMapping.diagnostics[0]).not.toHaveProperty('wcag');

    const unknownRole = run({
      nodes: [
        node({ nodeId: 'custom', role: 'widget' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'custom' }),
      ],
      observations: [obs({ sourceNodeId: 'custom', targetId: { kind: 'literal', id: 'opt-1' } })],
    });

    expect(unknownRole.diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unknown_role_policy',
    });
    expect(unknownRole.diagnostics[0]).not.toHaveProperty('mapping');
  });

  it('reports dynamic targetId and unresolved roles as inconclusive', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'anon', role: null }),
        node({ nodeId: 'opt-no-role', role: null, id: 'opt-nr', parentNodeId: 'lb' }),
      ],
      observations: [
        obs({ sourceNodeId: 'lb', targetId: { kind: 'dynamic' } }),
        obs({ sourceNodeId: 'anon', targetId: { kind: 'literal', id: 'opt-nr' } }),
        obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-nr' } }),
      ],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'dynamic_target',
    });
    expect(result.diagnostics[1]).toMatchObject({
      status: 'inconclusive',
      reason: 'unresolved_source_role',
    });
    expect(result.diagnostics[2]).toMatchObject({
      status: 'inconclusive',
      reason: 'unresolved_target_role',
    });
  });

  it('reports missing_target as invalid when target ID does not exist in the document', () => {
    const result = run({
      nodes: [node({ nodeId: 'lb', role: 'listbox' })],
      observations: [
        obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'does-not-exist' } }),
      ],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'invalid',
      reason: 'missing_target',
      targetId: 'does-not-exist',
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
  });

  it('reports invalid_target_role when target is in subtree but role is disallowed by policy', () => {
    const result = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'btn', role: 'button', id: 'btn-1', parentNodeId: 'lb' }),
      ],
      observations: [obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'btn-1' } })],
    });

    expect(result.diagnostics[0]).toMatchObject({
      status: 'invalid',
      reason: 'disallowed_target_role',
      targetNodeId: 'btn',
      targetRole: 'button',
      mapping: 'mapped',
      wcag: ['4.1.2'],
    });
  });

  it('strips extra location metadata and rejects invalid inputs with a fixed error', () => {
    const cleaned = run({
      nodes: [
        node({ nodeId: 'lb', role: 'listbox' }),
        node({ nodeId: 'opt', role: 'option', id: 'opt-1', parentNodeId: 'lb' }),
      ],
      observations: [
        {
          ...obs({ sourceNodeId: 'lb', targetId: { kind: 'literal', id: 'opt-1' } }),
          location: {
            path: 'src/combobox.tsx',
            line: 10,
            column: 2,
            extra: 'raw-secret',
          } as never,
        },
      ],
    });
    expect(cleaned.diagnostics[0]?.location).toEqual({
      path: 'src/combobox.tsx',
      line: 10,
      column: 2,
    });

    expect(() =>
      run({
        provenance: { ...provenance, status: 'skipped' as never },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        documents: [doc('doc-1'), doc('doc-1')],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        nodes: [
          node({ nodeId: 'dup-node', role: 'listbox' }),
          node({ nodeId: 'dup-node', role: 'option' }),
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        rolePolicies: {
          version: 'v1',
          policies: [listboxPolicy, listboxPolicy],
        },
      }),
    ).toThrow('invalid normalized input');

    const tooManyNodes = Array.from({ length: 1001 }, (_, i) =>
      node({ nodeId: `n-${i}`, role: 'option' }),
    );
    expect(() => run({ nodes: tooManyNodes })).toThrow('invalid normalized input');
  });
});
