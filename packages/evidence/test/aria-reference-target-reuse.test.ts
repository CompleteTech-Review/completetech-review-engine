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
): AriaRelationshipDocument => ({
  id: 'document',
  complete,
  dynamicContent: false,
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
) =>
  compareAriaReferenceTargetReuse({
    before: { documents: [doc(beforeNodes, beforeComplete)] },
    after: { documents: [doc(afterNodes, afterComplete)] },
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
});
