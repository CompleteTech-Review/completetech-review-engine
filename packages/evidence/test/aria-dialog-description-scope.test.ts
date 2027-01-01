import { describe, expect, it } from 'vitest';
import {
  compareAriaDialogDescriptionScope,
  type AriaDialogDescriptionNode,
} from '../src/aria-dialog-description-scope.js';

const node = (
  line: number,
  extra: Omit<AriaDialogDescriptionNode, 'location'>,
): AriaDialogDescriptionNode => ({ location: { path: 'src/dialog.tsx', line }, ...extra });
const document = (nodes: readonly AriaDialogDescriptionNode[]) => ({
  id: 'page',
  complete: true,
  dynamicContent: false,
  nodes,
});
const dialog = (id = 'dialog', describedby = 'help') =>
  node(1, { treeScope: 'root', id, role: 'dialog', ariaModal: true, ariaDescribedby: describedby });
const pair = (
  before: readonly AriaDialogDescriptionNode[],
  after: readonly AriaDialogDescriptionNode[],
) => ({ before: { documents: [document(before)] }, after: { documents: [document(after)] } });

describe('ARIA dialog description scope', () => {
  it('reports a uniquely resolved description moved under explicitly inert background content', () => {
    const result = compareAriaDialogDescriptionScope(
      pair(
        [dialog(), node(2, { treeScope: 'root', id: 'help', parentId: 'dialog' })],
        [
          dialog(),
          node(3, { treeScope: 'root', id: 'background', inert: true }),
          node(4, { treeScope: 'root', id: 'help', parentId: 'background' }),
        ],
      ),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        dialogId: 'dialog',
        targetId: 'help',
        formerContainmentPath: ['dialog', 'help'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      }),
    ]);
  });

  it('retains an in-dialog description and ignores a similar sibling dialog in another scope', () => {
    const result = compareAriaDialogDescriptionScope({
      before: {
        documents: [
          {
            ...document([dialog(), node(2, { treeScope: 'root', id: 'help', parentId: 'dialog' })]),
            id: 'page',
          },
          {
            id: 'sibling',
            complete: true,
            dynamicContent: false,
            nodes: [
              node(3, {
                treeScope: 'other',
                id: 'dialog',
                role: 'dialog',
                ariaModal: true,
                ariaDescribedby: 'help',
              }),
              node(4, { treeScope: 'other', id: 'help', parentId: 'dialog' }),
            ],
          },
        ],
      },
      after: {
        documents: [
          {
            ...document([dialog(), node(2, { treeScope: 'root', id: 'help', parentId: 'dialog' })]),
            id: 'page',
          },
          {
            id: 'sibling',
            complete: true,
            dynamicContent: false,
            nodes: [
              node(3, {
                treeScope: 'other',
                id: 'dialog',
                role: 'dialog',
                ariaModal: true,
                ariaDescribedby: 'help',
              }),
              node(4, { treeScope: 'other', id: 'help', parentId: 'dialog' }),
            ],
          },
        ],
      },
    });
    expect(result.findings).toEqual([]);
  });

  it('reports only the moved internal target from mixed references and deduplicates repeated tokens', () => {
    const result = compareAriaDialogDescriptionScope(
      pair(
        [
          dialog('dialog', 'help outside help'),
          node(2, { treeScope: 'root', id: 'help', parentId: 'dialog' }),
          node(3, { treeScope: 'root', id: 'outside' }),
        ],
        [
          dialog('dialog', 'help outside help'),
          node(4, { treeScope: 'root', id: 'background', inert: true }),
          node(5, { treeScope: 'root', id: 'help', parentId: 'background' }),
          node(3, { treeScope: 'root', id: 'outside' }),
        ],
      ),
    );
    expect(result.findings.map(({ targetId }) => targetId)).toEqual(['help']);
  });

  it('keeps unresolved ancestry uncertain and does not report a target moved back inside', () => {
    const unresolved = compareAriaDialogDescriptionScope(
      pair(
        [dialog(), node(2, { treeScope: 'root', id: 'help', parentId: 'dialog' })],
        [
          dialog(),
          node(3, { treeScope: 'root', id: 'background', inert: true }),
          node(4, { treeScope: 'root', id: 'help', parentId: 'missing' }),
        ],
      ),
    );
    expect(unresolved.findings).toEqual([]);
    expect(unresolved.uncertainties[0]).toMatchObject({
      reason: 'ancestry_unresolved',
      dialogId: 'dialog',
      targetId: 'help',
    });

    const movedBack = compareAriaDialogDescriptionScope(
      pair(
        [
          dialog(),
          node(2, { treeScope: 'root', id: 'help', parentId: 'background' }),
          node(3, { treeScope: 'root', id: 'background', inert: true }),
        ],
        [dialog(), node(4, { treeScope: 'root', id: 'help', parentId: 'dialog' })],
      ),
    );
    expect(movedBack.findings).toEqual([]);
  });

  it('does not resolve duplicate target IDs as a definite move', () => {
    const result = compareAriaDialogDescriptionScope(
      pair(
        [
          dialog(),
          node(2, { treeScope: 'root', id: 'help', parentId: 'dialog' }),
          node(3, { treeScope: 'root', id: 'help', parentId: 'dialog' }),
        ],
        [
          dialog(),
          node(4, { treeScope: 'root', id: 'background', inert: true }),
          node(5, { treeScope: 'root', id: 'help', parentId: 'background' }),
        ],
      ),
    );
    expect(result.findings).toEqual([]);
    expect(result.uncertainties[0]?.reason).toBe('reference_unresolved');
  });
});
