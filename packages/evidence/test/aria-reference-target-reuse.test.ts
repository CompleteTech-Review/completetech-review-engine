import { describe, expect, it } from 'vitest';
import {
  compareAriaReferenceTargetReuse,
  type StableAriaNodeIdentity,
} from '../src/aria-reference-target-reuse.js';
import type {
  AriaRelationshipDocument,
  AriaRelationshipNode,
} from '../src/aria-relationship-targets.js';

const node = (line: number, extra: Omit<AriaRelationshipNode, 'location'>) => ({
  location: { path: 'src/form.tsx', line },
  ...extra,
});
const doc = (
  nodes: readonly AriaRelationshipNode[],
  complete = true,
  dynamicContent = false,
): AriaRelationshipDocument => ({
  id: 'document',
  complete,
  dynamicContent,
  nodes,
});
const identity = (stableId: string, line: number, treeScope = 'root'): StableAriaNodeIdentity => ({
  stableId,
  document: 'document',
  treeScope,
  location: { path: 'src/form.tsx', line },
});
const compare = (
  beforeNodes: readonly AriaRelationshipNode[],
  afterNodes: readonly AriaRelationshipNode[],
  beforeIdentities: readonly StableAriaNodeIdentity[],
  afterIdentities: readonly StableAriaNodeIdentity[],
  beforeComplete = true,
  afterComplete = true,
  beforeDynamicContent = false,
  afterDynamicContent = false,
) =>
  compareAriaReferenceTargetReuse({
    before: { documents: [doc(beforeNodes, beforeComplete, beforeDynamicContent)] },
    after: { documents: [doc(afterNodes, afterComplete, afterDynamicContent)] },
    stableNodeIdentities: { before: beforeIdentities, after: afterIdentities },
  });

describe('ARIA reference target reuse', () => {
  it('detects an unchanged token resolving to a different stable target', () => {
    const result = compare(
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(2, { treeScope: 'root', id: 'label' }),
      ],
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(3, { treeScope: 'root', id: 'label' }),
      ],
      [identity('ref', 1), identity('old-target', 2)],
      [identity('ref', 1), identity('new-target', 3)],
    );
    expect(result.results).toMatchObject([{ token: 'label', status: 'changed' }]);
    expect(result.observations[0]).toMatchObject({
      referencing: { before: { line: 1 }, after: { line: 1 } },
      target: { before: { line: 2 }, after: { line: 3 } },
    });
    expect(JSON.stringify(result)).not.toContain('textContent');
  });

  it('ignores pure token reordering and pairs a target moved to another source line', () => {
    const result = compare(
      [
        node(1, { treeScope: 'root', ariaDescribedby: 'one two' }),
        node(2, { treeScope: 'root', id: 'one' }),
        node(3, { treeScope: 'root', id: 'two' }),
      ],
      [
        node(1, { treeScope: 'root', ariaDescribedby: 'two one' }),
        node(20, { treeScope: 'root', id: 'one' }),
        node(3, { treeScope: 'root', id: 'two' }),
      ],
      [identity('ref', 1), identity('one-node', 2), identity('two-node', 3)],
      [identity('ref', 1), identity('one-node', 20), identity('two-node', 3)],
    );
    expect(result.results.map(({ status }) => status)).toEqual(['unchanged', 'unchanged']);
    expect(result.observations).toEqual([]);
  });

  it('keeps identical IDs isolated by tree scope', () => {
    const result = compare(
      [
        node(1, { treeScope: 'shadow', ariaLabelledby: 'same' }),
        node(2, { treeScope: 'shadow', id: 'same' }),
        node(3, { treeScope: 'document', id: 'same' }),
      ],
      [
        node(1, { treeScope: 'shadow', ariaLabelledby: 'same' }),
        node(2, { treeScope: 'shadow', id: 'same' }),
        node(30, { treeScope: 'document', id: 'same' }),
      ],
      [
        identity('ref', 1, 'shadow'),
        identity('shadow-target', 2, 'shadow'),
        identity('doc-target', 3, 'document'),
      ],
      [
        identity('ref', 1, 'shadow'),
        identity('shadow-target', 2, 'shadow'),
        identity('doc-target', 30, 'document'),
      ],
    );
    expect(result.results[0]).toMatchObject({ status: 'unchanged' });
    expect(result.observations).toEqual([]);
  });

  it.each(['tree scope', 'document'] as const)(
    'does not compare a retained reference moved to another %s',
    (move) => {
      const beforeScope = move === 'tree scope' ? 'shadow' : 'root';
      const afterScope = 'root';
      const beforeDocument = move === 'document' ? 'doc-a' : 'document';
      const afterDocument = move === 'document' ? 'doc-b' : 'document';
      for (const afterTargetId of ['old-target', 'new-target']) {
        const result = compareAriaReferenceTargetReuse({
          before: {
            documents: [
              {
                ...doc([
                  node(1, { treeScope: beforeScope, ariaLabelledby: 'label' }),
                  node(2, { treeScope: beforeScope, id: 'label' }),
                ]),
                id: beforeDocument,
              },
            ],
          },
          after: {
            documents: [
              {
                ...doc([
                  node(3, { treeScope: afterScope, ariaLabelledby: 'label' }),
                  node(4, { treeScope: afterScope, id: 'label' }),
                ]),
                id: afterDocument,
              },
            ],
          },
          stableNodeIdentities: {
            before: [
              { ...identity('ref', 1, beforeScope), document: beforeDocument },
              { ...identity('old-target', 2, beforeScope), document: beforeDocument },
            ],
            after: [
              { ...identity('ref', 3, afterScope), document: afterDocument },
              { ...identity(afterTargetId, 4, afterScope), document: afterDocument },
            ],
          },
        });
        expect(result.results).toEqual([]);
        expect(result.observations).toEqual([]);
      }
    },
  );

  it('marks partial identity mappings and incomplete revisions uncertain', () => {
    const partial = compare(
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(2, { treeScope: 'root', id: 'label' }),
      ],
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(3, { treeScope: 'root', id: 'label' }),
      ],
      [identity('ref', 1), identity('old-target', 2)],
      [identity('ref', 1)],
    );
    expect(partial.results[0]).toMatchObject({ status: 'uncertain' });
    const incomplete = compare(
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(2, { treeScope: 'root', id: 'label' }),
      ],
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(3, { treeScope: 'root', id: 'label' }),
      ],
      [identity('ref', 1), identity('old-target', 2)],
      [identity('ref', 1), identity('new-target', 3)],
      true,
      false,
    );
    expect(incomplete.results[0]).toMatchObject({ status: 'uncertain' });
    expect(partial.observations).toEqual([]);
    const missingSource = compare(
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(2, { treeScope: 'root', id: 'label' }),
      ],
      [
        node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
        node(3, { treeScope: 'root', id: 'label' }),
      ],
      [identity('ref', 1), identity('old-target', 2)],
      [identity('new-target', 3)],
    );
    expect(missingSource.results[0]).toMatchObject({ status: 'uncertain' });
  });

  it('marks moved retained references uncertain when either source identity is missing', () => {
    const beforeNodes = [
      node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
      node(2, { treeScope: 'root', id: 'label' }),
    ];
    const afterNodes = [
      node(5, { treeScope: 'root', ariaLabelledby: 'label' }),
      node(3, { treeScope: 'root', id: 'label' }),
    ];

    const missingAfterIdentity = compare(
      beforeNodes,
      afterNodes,
      [identity('ref', 1), identity('old-target', 2)],
      [identity('new-target', 3)],
    );
    expect(missingAfterIdentity.results).toMatchObject([
      {
        status: 'uncertain',
        referencing: { before: { line: 1 }, after: { line: 5 } },
      },
    ]);
    expect(missingAfterIdentity.observations).toEqual([]);

    const missingBeforeIdentity = compare(
      beforeNodes,
      afterNodes,
      [identity('old-target', 2)],
      [identity('ref', 5), identity('new-target', 3)],
    );
    expect(missingBeforeIdentity.results).toMatchObject([
      {
        status: 'uncertain',
        referencing: { before: { line: 1 }, after: { line: 5 } },
      },
    ]);
    expect(missingBeforeIdentity.observations).toEqual([]);
  });

  it.each(['attribute', 'token'] as const)(
    'reports unmatched references on the same node separately by %s',
    (kind) => {
      const before = node(1, {
        treeScope: 'root',
        ariaLabelledby: kind === 'token' ? 'a b' : 'a',
        ...(kind === 'attribute' ? { ariaDescribedby: 'b' } : {}),
      });
      const result = compare(
        [before],
        [node(1, { treeScope: 'root', ariaLabelledby: 'a' })],
        [identity('ref', 1)],
        [identity('ref', 1)],
        true,
        false,
      );
      expect(result.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            token: 'b',
            attribute: kind === 'token' ? 'aria-labelledby' : 'aria-describedby',
            status: 'uncertain',
            referencing: { before: { path: 'src/form.tsx', line: 1 } },
          }),
        ]),
      );
      expect(result.results).toHaveLength(2);
    },
  );

  it.each([false, true])(
    'reserves stable matches before unmapped fallbacks (reversed: %s)',
    (reversed) => {
      const matched = node(1, { treeScope: 'root', ariaLabelledby: 'label' });
      const unmapped = node(20, { treeScope: 'root', ariaLabelledby: 'label' });
      const result = compare(
        [
          node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
          node(10, { treeScope: 'root', ariaLabelledby: 'label' }),
        ],
        reversed ? [unmapped, matched] : [matched, unmapped],
        [identity('ref-1', 1), identity('ref-2', 10)],
        [identity('ref-1', 1)],
      );
      expect(result.results).toHaveLength(2);
      expect(result.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            referencing: {
              before: { path: 'src/form.tsx', line: 10 },
              after: { path: 'src/form.tsx', line: 20 },
            },
            status: 'uncertain',
          }),
          expect.objectContaining({
            referencing: {
              before: { path: 'src/form.tsx', line: 1 },
              after: { path: 'src/form.tsx', line: 1 },
            },
          }),
        ]),
      );
    },
  );

  it.each([
    { side: 'before', complete: false, dynamicContent: false },
    { side: 'before', complete: true, dynamicContent: true },
    { side: 'after', complete: false, dynamicContent: false },
    { side: 'after', complete: true, dynamicContent: true },
  ] as const)(
    'marks a reference present on only one side uncertain when the $side inventory is incomplete or dynamic',
    ({ side, complete, dynamicContent }) => {
      const beforeNodes =
        side === 'before'
          ? [node(2, { treeScope: 'root', id: 'label' })]
          : [
              node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
              node(2, { treeScope: 'root', id: 'label' }),
            ];
      const afterNodes =
        side === 'after'
          ? [node(3, { treeScope: 'root', id: 'label' })]
          : [
              node(1, { treeScope: 'root', ariaLabelledby: 'label' }),
              node(3, { treeScope: 'root', id: 'label' }),
            ];
      const result = compare(
        beforeNodes,
        afterNodes,
        side === 'before'
          ? [identity('old-target', 2)]
          : [identity('ref', 1), identity('old-target', 2)],
        side === 'after'
          ? [identity('new-target', 3)]
          : [identity('ref', 1), identity('new-target', 3)],
        side === 'before' ? complete : true,
        side === 'after' ? complete : true,
        side === 'before' && dynamicContent,
        side === 'after' && dynamicContent,
      );
      expect(result.results).toEqual([
        expect.objectContaining({
          token: 'label',
          status: 'uncertain',
          referencing:
            side === 'before'
              ? { after: { path: 'src/form.tsx', line: 1 } }
              : { before: { path: 'src/form.tsx', line: 1 } },
        }),
      ]);
      expect(result.observations).toEqual([]);
    },
  );
});
