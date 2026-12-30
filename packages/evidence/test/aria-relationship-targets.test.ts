import { describe, expect, it } from 'vitest';
import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipNode,
} from '../src/aria-relationship-targets.js';

const node = (path: string, line: number, extra: Omit<AriaRelationshipNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});
const document = (
  id: string,
  nodes: readonly AriaRelationshipNode[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA relationship target inspection', () => {
  it('resolves multiple tokens within a document and tree scope, preserving located observations', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document('one', [
          node('src/form.tsx', 10, {
            treeScope: 'main',
            ariaLabelledby: 'title hint',
            ariaDescribedby: 'help',
          }),
          node('src/form.tsx', 2, { treeScope: 'main', id: 'title' }),
          node('src/form.tsx', 4, { treeScope: 'main', id: 'hint' }),
          node('src/form.tsx', 6, { treeScope: 'main', id: 'help' }),
        ]),
      ],
    });
    expect(result.observations).toEqual([]);
    expect(result.results).toHaveLength(3);
    expect(result.results.map(({ status }) => status)).toEqual([
      'resolved',
      'resolved',
      'resolved',
    ]);
  });

  it('splits ID references on ASCII whitespace while rejecting other control characters', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document('whitespace', [
          node('src/form.tsx', 10, {
            treeScope: 'main',
            ariaLabelledby: 'title\nhint\thelp\fform\rname',
          }),
          ...['title', 'hint', 'help', 'form', 'name'].map((id, index) =>
            node('src/form.tsx', index + 1, { treeScope: 'main', id }),
          ),
        ]),
      ],
    });
    expect(result.results.map(({ token, status }) => [token, status])).toEqual([
      ['title', 'resolved'],
      ['hint', 'resolved'],
      ['help', 'resolved'],
      ['form', 'resolved'],
      ['name', 'resolved'],
    ]);
    for (const value of ['title\u0001hint', 'title\u007fhint']) {
      expect(() =>
        inspectAriaRelationshipTargets({
          documents: [
            document('invalid', [
              node('src/form.tsx', 1, { treeScope: 'main', ariaLabelledby: value }),
            ]),
          ],
        }),
      ).toThrow('invalid normalized input');
    }
  });

  it('preserves non-ASCII whitespace at the edges of ID reference tokens', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document('non-ascii-whitespace', [
          node('src/form.tsx', 1, {
            treeScope: 'main',
            ariaLabelledby: '\u00a0title title\u00a0',
          }),
          node('src/form.tsx', 2, { treeScope: 'main', id: '\u00a0title' }),
          node('src/form.tsx', 3, { treeScope: 'main', id: 'title\u00a0' }),
          node('src/form.tsx', 4, { treeScope: 'main', id: 'title' }),
        ]),
      ],
    });
    expect(result.results.map(({ token, status }) => [token, status])).toEqual([
      ['\u00a0title', 'resolved'],
      ['title\u00a0', 'resolved'],
    ]);
  });

  it('reports missing targets only from complete, non-dynamic inventories', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document('complete', [
          node('src/a.tsx', 7, { treeScope: 'root', ariaLabelledby: 'absent' }),
        ]),
      ],
    });
    expect(result.results[0]).toMatchObject({ status: 'missing', token: 'absent' });
    expect(result.observations).toEqual([
      { rule: 'aria/labelledby-target', location: { path: 'src/a.tsx', line: 7 } },
    ]);
  });

  it('distinguishes duplicate IDs and isolates equal IDs across documents and tree scopes', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document('one', [
          node('src/a.tsx', 1, { treeScope: 'root', ariaDescribedby: 'shared' }),
          node('src/a.tsx', 2, { treeScope: 'root', id: 'shared' }),
          node('src/a.tsx', 3, { treeScope: 'root', id: 'shared' }),
          node('src/a.tsx', 4, { treeScope: 'isolated', id: 'other' }),
        ]),
        document('two', [
          node('src/b.tsx', 8, { treeScope: 'root', id: 'shared' }),
          node('src/b.tsx', 9, { treeScope: 'root', ariaLabelledby: 'shared' }),
        ]),
      ],
    });
    expect(result.results.map(({ status }) => status)).toEqual(['duplicate', 'resolved']);
    expect(result.observations).toEqual([
      { rule: 'aria/describedby-target', location: { path: 'src/a.tsx', line: 1 } },
    ]);
  });

  it('marks no-match results unknown for incomplete inventories or dynamic content', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document(
          'partial',
          [node('src/a.tsx', 1, { treeScope: 'root', ariaLabelledby: 'later' })],
          {
            complete: false,
          },
        ),
        document(
          'dynamic',
          [node('src/b.tsx', 2, { treeScope: 'root', ariaDescribedby: 'later' })],
          {
            dynamicContent: true,
          },
        ),
      ],
    });
    expect(result.results.map(({ status }) => status)).toEqual(['unknown', 'unknown']);
    expect(result.observations).toEqual([]);
  });

  it('handles case differences as distinct IDs and rejects ambiguous input', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document('case', [
          node('src/c.tsx', 1, { treeScope: 'root', ariaLabelledby: 'Title' }),
          node('src/c.tsx', 2, { treeScope: 'root', id: 'title' }),
        ]),
      ],
    });
    expect(result.results[0]).toMatchObject({ status: 'missing', token: 'Title' });
    expect(() =>
      inspectAriaRelationshipTargets({ documents: [document('x', []), document('x', [])] }),
    ).toThrow('invalid normalized input');
  });

  it('does not resolve an ID from another tree scope', () => {
    const result = inspectAriaRelationshipTargets({
      documents: [
        document('scope', [
          node('src/scope.tsx', 1, { treeScope: 'shadow', ariaLabelledby: 'outside' }),
          node('src/scope.tsx', 2, { treeScope: 'document', id: 'outside' }),
        ]),
      ],
    });
    expect(result.results[0]).toMatchObject({ status: 'missing', token: 'outside' });
  });
});
