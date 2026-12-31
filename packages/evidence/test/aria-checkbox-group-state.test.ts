import { describe, expect, it } from 'vitest';
import {
  mapAriaCheckboxGroupState,
  type AriaCheckboxGroupObservation,
  type AriaCheckboxNode,
} from '../src/aria-checkbox-group-state.js';

const provenance = { status: 'executed' as const, tool: 'aria-lint', toolVersion: '1.0.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'aria-lint',
      toolVersion: '1.0.0',
      rule: 'aria/checkbox-group-state-mismatch',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};

const node = (
  documentId: string,
  id: string,
  ariaChecked: AriaCheckboxNode['ariaChecked'],
  line: number,
  path = 'src/filters.tsx',
): AriaCheckboxNode => ({
  documentId,
  id,
  role: 'checkbox',
  ariaChecked,
  location: { path, line },
});

const group = (
  documentId: string,
  parentId: string,
  ariaControlsIds: readonly string[],
  overrides: Partial<AriaCheckboxGroupObservation> = {},
): AriaCheckboxGroupObservation => ({
  documentId,
  parentId,
  aggregateRelationship: true,
  ariaControlsIds,
  membershipComplete: true,
  rule: 'aria/checkbox-group-state-mismatch',
  location: { path: 'src/filters.tsx', line: 10 },
  ...overrides,
});

const changed = [{ path: 'src/filters.tsx', lines: [{ start: 1, end: 25 }] }];

describe('ARIA checkbox group state', () => {
  it('flags a stale mixed parent state when all children are true', () => {
    const result = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'mixed', 10),
        node('doc-a', 'c1', 'true', 11),
        node('doc-a', 'c2', 'true', 12),
      ],
      [group('doc-a', 'all', ['c1', 'c2'])],
      changed,
    );

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evaluations).toMatchObject([
      {
        documentId: 'doc-a',
        parentId: 'all',
        status: 'mismatch',
        declaredParentState: 'mixed',
        expectedParentState: 'true',
        changeMatch: 'changed_line',
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule: 'aria/checkbox-group-state-mismatch',
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('flags a stale mixed parent state when all children are false', () => {
    const result = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'mixed', 10),
        node('doc-a', 'c1', 'false', 11),
        node('doc-a', 'c2', 'false', 12),
      ],
      [group('doc-a', 'all', ['c1', 'c2'])],
      changed,
    );

    expect(result.evaluations[0]).toMatchObject({
      status: 'mismatch',
      declaredParentState: 'mixed',
      expectedParentState: 'false',
    });
    expect(result.diagnostics).toHaveLength(1);
  });

  it('distinguishes all, none and mixed for partially checked children', () => {
    const nodes = [
      node('doc-a', 'all-true', 'true', 1),
      node('doc-a', 't1', 'true', 2),
      node('doc-a', 't2', 'true', 3),
      node('doc-a', 'all-false', 'false', 4),
      node('doc-a', 'f1', 'false', 5),
      node('doc-a', 'f2', 'false', 6),
      node('doc-a', 'partial-ok', 'mixed', 7),
      node('doc-a', 'p1', 'true', 8),
      node('doc-a', 'p2', 'false', 9),
      node('doc-a', 'partial-stale', 'true', 10),
    ];
    const groups = [
      group('doc-a', 'all-true', ['t1', 't2'], { location: { path: 'src/filters.tsx', line: 1 } }),
      group('doc-a', 'all-false', ['f1', 'f2'], { location: { path: 'src/filters.tsx', line: 4 } }),
      group('doc-a', 'partial-ok', ['p1', 'p2'], {
        location: { path: 'src/filters.tsx', line: 7 },
      }),
      group('doc-a', 'partial-stale', ['p1', 'p2'], {
        location: { path: 'src/filters.tsx', line: 10 },
      }),
    ];

    const result = mapAriaCheckboxGroupState(provenance, mappings, nodes, groups, changed);

    expect(
      result.evaluations.map((item) => [item.parentId, item.status, item.expectedParentState]),
    ).toEqual([
      ['all-false', 'consistent', 'false'],
      ['all-true', 'consistent', 'true'],
      ['partial-ok', 'consistent', 'mixed'],
      ['partial-stale', 'mismatch', 'mixed'],
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.location.line).toBe(10);
  });

  it('requires an explicit aggregate relationship beyond aria-controls', () => {
    const result = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [node('doc-a', 'parent', 'false', 10), node('doc-a', 'c1', 'true', 11)],
      [group('doc-a', 'parent', ['c1'], { aggregateRelationship: false })],
      changed,
    );

    expect(result.evaluations[0]).toMatchObject({
      status: 'skipped',
      reason: 'not_aggregate',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive for empty or incomplete membership', () => {
    const nodes = [node('doc-a', 'all', 'mixed', 10), node('doc-a', 'c1', 'true', 11)];
    const empty = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      nodes,
      [group('doc-a', 'all', [])],
      changed,
    );
    const incomplete = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      nodes,
      [group('doc-a', 'all', ['c1'], { membershipComplete: false })],
      changed,
    );

    expect(empty.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'empty_membership',
    });
    expect(empty.diagnostics).toEqual([]);
    expect(incomplete.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'incomplete_membership',
    });
    expect(incomplete.diagnostics).toEqual([]);
  });

  it('returns inconclusive for unknown or ambiguous child and parent states', () => {
    const unknownChild = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'true', 10),
        node('doc-a', 'c1', 'true', 11),
        node('doc-a', 'c2', 'unknown', 12),
      ],
      [group('doc-a', 'all', ['c1', 'c2'])],
      changed,
    );
    const mixedChild = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'true', 10),
        node('doc-a', 'c1', 'true', 11),
        node('doc-a', 'c2', 'mixed', 12),
      ],
      [group('doc-a', 'all', ['c1', 'c2'])],
      changed,
    );
    const unknownParent = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [node('doc-a', 'all', 'unknown', 10), node('doc-a', 'c1', 'true', 11)],
      [group('doc-a', 'all', ['c1'])],
      changed,
    );

    expect(unknownChild.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unknown_child_state',
    });
    expect(mixedChild.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'ambiguous_child_state',
    });
    expect(unknownParent.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unknown_parent_state',
    });
    expect(unknownChild.diagnostics).toEqual([]);
    expect(mixedChild.diagnostics).toEqual([]);
    expect(unknownParent.diagnostics).toEqual([]);
  });

  it('marks duplicate IDs in the same document as inconclusive', () => {
    const dupChild = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'false', 10),
        node('doc-a', 'c1', 'true', 11),
        node('doc-a', 'c1', 'false', 12),
      ],
      [group('doc-a', 'all', ['c1'])],
      changed,
    );
    const dupParent = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'false', 10),
        node('doc-a', 'all', 'true', 11),
        node('doc-a', 'c1', 'true', 12),
      ],
      [group('doc-a', 'all', ['c1'])],
      changed,
    );

    expect(dupChild.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'duplicate_child_id',
    });
    expect(dupChild.diagnostics).toEqual([]);
    expect(dupParent.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'duplicate_parent_id',
    });
    expect(dupParent.diagnostics).toEqual([]);
  });

  it('keeps identical IDs in different documents isolated', () => {
    const result = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'true', 10, 'src/a.tsx'),
        node('doc-a', 'c1', 'true', 11, 'src/a.tsx'),
        node('doc-b', 'all', 'mixed', 10, 'src/b.tsx'),
        node('doc-b', 'c1', 'false', 11, 'src/b.tsx'),
      ],
      [
        group('doc-a', 'all', ['c1'], { location: { path: 'src/a.tsx', line: 10 } }),
        group('doc-b', 'all', ['c1'], { location: { path: 'src/b.tsx', line: 10 } }),
      ],
      [
        { path: 'src/a.tsx', lines: [{ start: 1, end: 20 }] },
        { path: 'src/b.tsx', lines: [{ start: 1, end: 20 }] },
      ],
    );

    expect(result.evaluations).toMatchObject([
      {
        documentId: 'doc-a',
        parentId: 'all',
        status: 'consistent',
        declaredParentState: 'true',
        expectedParentState: 'true',
      },
      {
        documentId: 'doc-b',
        parentId: 'all',
        status: 'mismatch',
        declaredParentState: 'mixed',
        expectedParentState: 'false',
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.location.path).toBe('src/b.tsx');
  });

  it('handles missing nodes and self-references as inconclusive', () => {
    const missingChild = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [node('doc-a', 'all', 'true', 10)],
      [group('doc-a', 'all', ['missing'])],
      changed,
    );
    const missingParent = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [node('doc-a', 'c1', 'true', 11)],
      [group('doc-a', 'all', ['c1'])],
      changed,
    );
    const selfRef = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [node('doc-a', 'all', 'true', 10)],
      [group('doc-a', 'all', ['all'])],
      changed,
    );

    expect(missingChild.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'missing_child',
    });
    expect(missingParent.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'missing_parent',
    });
    expect(selfRef.evaluations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'self_reference',
    });
  });

  it('attributes diagnostics only to changed lines and preserves unmapped rules', () => {
    const result = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [
        node('doc-a', 'all', 'mixed', 30),
        node('doc-a', 'c1', 'true', 31),
        node('doc-b', 'all', 'mixed', 10),
        node('doc-b', 'c1', 'false', 11),
      ],
      [
        group('doc-a', 'all', ['c1'], { location: { path: 'src/filters.tsx', line: 30 } }),
        group('doc-b', 'all', ['c1'], {
          rule: 'custom/unmapped-rule',
          location: { path: 'src/filters.tsx', line: 10 },
        }),
      ],
      [{ path: 'src/filters.tsx', lines: [{ start: 1, end: 20 }] }],
    );

    expect(result.evaluations).toMatchObject([
      { documentId: 'doc-a', status: 'mismatch', changeMatch: 'changed_file' },
      { documentId: 'doc-b', status: 'mismatch', changeMatch: 'changed_line' },
    ]);
    expect(result.diagnostics).toMatchObject([
      {
        rule: 'custom/unmapped-rule',
        location: { path: 'src/filters.tsx', line: 10 },
        mapping: 'unmapped',
        wcag: [],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('orders results deterministically and rejects invalid input', () => {
    const nodes = [
      node('doc-b', 'all', 'mixed', 10),
      node('doc-b', 'c1', 'true', 11),
      node('doc-a', 'all', 'mixed', 10),
      node('doc-a', 'c1', 'false', 11),
    ];
    const groups = [group('doc-b', 'all', ['c1']), group('doc-a', 'all', ['c1'])];
    const forward = mapAriaCheckboxGroupState(provenance, mappings, nodes, groups, changed);
    const reversed = mapAriaCheckboxGroupState(
      provenance,
      mappings,
      [...nodes].reverse(),
      [...groups].reverse(),
      changed,
    );
    expect(reversed).toEqual(forward);
    expect(forward.evaluations.map((item) => item.documentId)).toEqual(['doc-a', 'doc-b']);

    expect(() =>
      mapAriaCheckboxGroupState(
        provenance,
        mappings,
        [{ ...node('doc-a', 'c1', 'true', 1), role: 'radio' as never }],
        [],
        changed,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapAriaCheckboxGroupState(
        provenance,
        mappings,
        [{ ...node('doc-a', 'c1', 'true', 1), ariaChecked: 'checked' as never }],
        [],
        changed,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapAriaCheckboxGroupState(
        provenance,
        mappings,
        [],
        [group('doc-a', 'all', ['c1'], { aggregateRelationship: 'yes' as never })],
        changed,
      ),
    ).toThrow('invalid normalized input');
  });
});
