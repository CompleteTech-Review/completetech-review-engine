import { describe, expect, it } from 'vitest';
import {
  compareAriaLabelTargetTextLoss,
  type AriaLabelTargetTextObservation,
} from '../src/aria-label-target-text-loss.js';
import type {
  AriaRelationshipDocument,
  AriaRelationshipNode,
} from '../src/aria-relationship-targets.js';

const node = (path: string, line: number, extra: Omit<AriaRelationshipNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});
const document = (id: string, nodes: readonly AriaRelationshipNode[], extra = {}) => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});
const target = (
  id: string,
  line: number,
  textAlternative: AriaLabelTargetTextObservation['textAlternative'],
  scope = 'root',
  path = 'src/form.tsx',
) => ({
  document: 'page',
  treeScope: scope,
  id,
  location: { path, line },
  textAlternative,
});
const snapshot = (
  doc: AriaRelationshipDocument,
  targets: readonly AriaLabelTargetTextObservation[],
) => ({
  relationships: { documents: [doc] },
  targets,
});
const pair = (
  beforeNodes: readonly AriaRelationshipNode[],
  afterNodes: readonly AriaRelationshipNode[],
  beforeTargets: readonly AriaLabelTargetTextObservation[],
  afterTargets: readonly AriaLabelTargetTextObservation[],
  extraBefore = {},
  extraAfter = {},
) => ({
  before: snapshot(document('page', beforeNodes, extraBefore), beforeTargets),
  after: snapshot(document('page', afterNodes, extraAfter), afterTargets),
});

describe('ARIA labelledby target text loss', () => {
  it('reports when every contributor becomes confirmed empty, retaining target locations and static evidence', () => {
    const nodes = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'first second' }),
      node('src/form.tsx', 2, { treeScope: 'root', id: 'first' }),
      node('src/form.tsx', 3, { treeScope: 'root', id: 'second' }),
    ];
    const result = compareAriaLabelTargetTextLoss(
      pair(
        nodes,
        nodes,
        [target('first', 2, 'nonempty'), target('second', 3, 'nonempty')],
        [target('first', 2, 'empty'), target('second', 3, 'empty')],
      ),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      status: 'text_alternative_lost',
      referenceIds: ['first', 'second'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.findings[0]?.afterTargets).toEqual([
      { path: 'src/form.tsx', line: 2 },
      { path: 'src/form.tsx', line: 3 },
    ]);
  });

  it('keeps the owner when a contributor survives and ignores empty-to-empty snapshots', () => {
    const nodes = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'one two' }),
      node('src/form.tsx', 2, { treeScope: 'root', id: 'one' }),
      node('src/form.tsx', 3, { treeScope: 'root', id: 'two' }),
    ];
    expect(
      compareAriaLabelTargetTextLoss(
        pair(
          nodes,
          nodes,
          [target('one', 2, 'nonempty'), target('two', 3, 'nonempty')],
          [target('one', 2, 'empty'), target('two', 3, 'nonempty')],
        ),
      ).findings,
    ).toEqual([]);
    expect(
      compareAriaLabelTargetTextLoss(
        pair(
          nodes,
          nodes,
          [target('one', 2, 'empty'), target('two', 3, 'empty')],
          [target('one', 2, 'empty'), target('two', 3, 'empty')],
        ),
      ).findings,
    ).toEqual([]);
  });

  it('follows a uniquely identified target when it moves', () => {
    const before = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'title' }),
      node('src/old.tsx', 4, { treeScope: 'root', id: 'title' }),
    ];
    const after = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'title' }),
      node('src/new.tsx', 8, { treeScope: 'root', id: 'title' }),
    ];
    const result = compareAriaLabelTargetTextLoss(
      pair(
        before,
        after,
        [target('title', 4, 'nonempty', 'root', 'src/old.tsx')],
        [target('title', 8, 'empty', 'root', 'src/new.tsx')],
      ),
    );
    expect(result.findings[0]?.beforeTargets).toEqual([{ path: 'src/old.tsx', line: 4 }]);
    expect(result.findings[0]?.afterTargets).toEqual([{ path: 'src/new.tsx', line: 8 }]);
  });

  it('accepts repeated references when the target resolves', () => {
    const nodes = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'title title' }),
      node('src/form.tsx', 2, { treeScope: 'root', id: 'title' }),
    ];
    const result = compareAriaLabelTargetTextLoss(
      pair(nodes, nodes, [target('title', 2, 'nonempty')], [target('title', 2, 'empty')]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.referenceIds).toEqual(['title']);
    expect(result.uncertainties).toEqual([]);
  });

  it('keeps same-location owners separate by their reference tokens', () => {
    const before = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'first' }),
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'second' }),
      node('src/form.tsx', 2, { treeScope: 'root', id: 'first' }),
      node('src/form.tsx', 3, { treeScope: 'root', id: 'second' }),
    ];
    const result = compareAriaLabelTargetTextLoss(
      pair(
        before,
        before,
        [target('first', 2, 'nonempty'), target('second', 3, 'nonempty')],
        [target('first', 2, 'empty'), target('second', 3, 'empty')],
      ),
    );
    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((finding) => finding.referenceIds)).toEqual([['first'], ['second']]);
    expect(result.uncertainties).toEqual([]);
  });

  it('keeps duplicate targets, cross-scope IDs, dynamic documents, missing references and unknown text inconclusive', () => {
    const duplicateNodes = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'title' }),
      node('src/a.tsx', 2, { treeScope: 'root', id: 'title' }),
      node('src/b.tsx', 3, { treeScope: 'root', id: 'title' }),
    ];
    const duplicate = compareAriaLabelTargetTextLoss(
      pair(
        duplicateNodes,
        duplicateNodes,
        [target('title', 2, 'nonempty', 'root', 'src/a.tsx')],
        [target('title', 2, 'empty', 'root', 'src/a.tsx')],
      ),
    );
    expect(duplicate.uncertainties[0]?.reason).toBe('reference_unresolved');

    const scopedNodes = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'title' }),
      node('src/a.tsx', 2, { treeScope: 'other', id: 'title' }),
    ];
    const scoped = compareAriaLabelTargetTextLoss(
      pair(
        scopedNodes,
        scopedNodes,
        [target('title', 2, 'nonempty', 'other', 'src/a.tsx')],
        [target('title', 2, 'empty', 'other', 'src/a.tsx')],
      ),
    );
    expect(scoped.uncertainties[0]?.reason).toBe('reference_unresolved');

    const validNodes = [
      node('src/form.tsx', 10, { treeScope: 'root', ariaLabelledby: 'title' }),
      node('src/form.tsx', 2, { treeScope: 'root', id: 'title' }),
    ];
    expect(
      compareAriaLabelTargetTextLoss(
        pair(
          validNodes,
          validNodes,
          [target('title', 2, 'nonempty')],
          [target('title', 2, 'empty')],
          {},
          { dynamicContent: true },
        ),
      ).uncertainties[0]?.reason,
    ).toBe('dynamic_document');
    expect(
      compareAriaLabelTargetTextLoss(pair([validNodes[0]!], [validNodes[0]!], [], []))
        .uncertainties[0]?.reason,
    ).toBe('reference_unresolved');
    expect(
      compareAriaLabelTargetTextLoss(
        pair(
          validNodes,
          validNodes,
          [target('title', 2, 'unknown')],
          [target('title', 2, 'empty')],
        ),
      ).uncertainties[0]?.reason,
    ).toBe('text_unavailable');
  });
});
