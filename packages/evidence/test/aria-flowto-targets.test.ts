import { describe, expect, it } from 'vitest';
import { inspectAriaFlowtoTargets, type AriaFlowtoNode } from '../src/aria-flowto-targets.js';

const node = (path: string, line: number, extra: Omit<AriaFlowtoNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});
const document = (
  id: string,
  nodes: readonly AriaFlowtoNode[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA flowto target inspection', () => {
  it('retains token order for an explicit alternative reading order', () => {
    const result = inspectAriaFlowtoTargets({
      documents: [
        document('reading', [
          node('src/page.tsx', 1, { treeScope: 'root', ariaFlowto: 'step-c step-a step-b' }),
          ...['step-a', 'step-b', 'step-c'].map((id, index) =>
            node('src/page.tsx', index + 2, { treeScope: 'root', id }),
          ),
        ]),
      ],
    });
    expect(result.results.map(({ token, status }) => [token, status])).toEqual([
      ['step-c', 'resolved'],
      ['step-a', 'resolved'],
      ['step-b', 'resolved'],
    ]);
    expect(result.observations).toEqual([]);
  });

  it('reports multiple missing tokens and keeps incomplete or dynamic destinations unknown', () => {
    const result = inspectAriaFlowtoTargets({
      documents: [
        document('complete', [
          node('src/a.tsx', 8, { treeScope: 'root', ariaFlowto: 'absent known gone' }),
          node('src/a.tsx', 9, { treeScope: 'root', id: 'known' }),
        ]),
        document('partial', [node('src/b.tsx', 2, { treeScope: 'root', ariaFlowto: 'later' })], {
          complete: false,
        }),
        document('dynamic', [node('src/c.tsx', 3, { treeScope: 'root', ariaFlowto: 'inserted' })], {
          dynamicContent: true,
        }),
      ],
    });
    expect(result.results.map(({ token, status }) => [token, status])).toEqual([
      ['absent', 'missing'],
      ['known', 'resolved'],
      ['gone', 'missing'],
      ['inserted', 'unknown'],
      ['later', 'unknown'],
    ]);
    expect(result.observations).toEqual([
      { rule: 'aria/flowto-target', location: { path: 'src/a.tsx', line: 8 } },
      { rule: 'aria/flowto-target', location: { path: 'src/a.tsx', line: 8 } },
    ]);
  });

  it('normalizes ASCII whitespace, scopes IDs, and leaves unrelated valid relationships intact', () => {
    const result = inspectAriaFlowtoTargets({
      documents: [
        document('scope', [
          node('src/z.tsx', 4, { treeScope: 'shadow', ariaFlowto: 'first\t second\nthird' }),
          node('src/z.tsx', 5, { treeScope: 'shadow', id: 'first' }),
          node('src/z.tsx', 6, { treeScope: 'shadow', id: 'second' }),
          node('src/z.tsx', 7, { treeScope: 'other', id: 'third' }),
          node('src/z.tsx', 8, { treeScope: 'shadow', ariaFlowto: 'external' }),
          node('src/z.tsx', 9, { treeScope: 'other', id: 'external' }),
          node('src/z.tsx', 10, { treeScope: 'other', ariaFlowto: 'third' }),
        ]),
      ],
    });
    expect(result.results.map(({ token, status }) => [token, status])).toEqual([
      ['first', 'resolved'],
      ['second', 'resolved'],
      ['third', 'missing'],
      ['external', 'missing'],
      ['third', 'resolved'],
    ]);
    expect(result.observations).toHaveLength(2);
  });

  it('distinguishes duplicate IDs within a scope and repeated names across scopes', () => {
    const result = inspectAriaFlowtoTargets({
      documents: [
        document('duplicates', [
          node('src/a.tsx', 1, { treeScope: 'one', ariaFlowto: 'same' }),
          node('src/a.tsx', 2, { treeScope: 'one', id: 'same' }),
          node('src/a.tsx', 3, { treeScope: 'one', id: 'same' }),
          node('src/a.tsx', 4, { treeScope: 'two', id: 'same' }),
          node('src/a.tsx', 5, { treeScope: 'two', ariaFlowto: 'same' }),
        ]),
      ],
    });
    expect(result.results.map(({ status }) => status)).toEqual(['duplicate', 'resolved']);
    expect(result.observations).toEqual([
      { rule: 'aria/flowto-target', location: { path: 'src/a.tsx', line: 1 } },
    ]);
  });

  it('sorts diagnostics deterministically when normalized nodes are reordered', () => {
    const nodes = [
      node('src/z.tsx', 9, { treeScope: 'root', ariaFlowto: 'z-missing' }),
      node('src/a.tsx', 2, { treeScope: 'root', ariaFlowto: 'a-missing b-missing' }),
    ];
    const inspect = (ordered: readonly AriaFlowtoNode[]) =>
      inspectAriaFlowtoTargets({
        documents: [document('order', ordered)],
      });
    expect(inspect(nodes)).toEqual(inspect([...nodes].reverse()));
    expect(inspect(nodes).results.map(({ token }) => token)).toEqual([
      'a-missing',
      'b-missing',
      'z-missing',
    ]);
  });

  it('rejects malformed normalized data and oversized tokens', () => {
    for (const bad of [
      document('bad', [node('src/a.tsx', 1, { treeScope: 'root', ariaFlowto: 'x\u0001y' })]),
      document('bad', [node('../escape', 1, { treeScope: 'root', ariaFlowto: 'x' })]),
      document('bad', [node('src/a.tsx', 0, { treeScope: 'root', ariaFlowto: 'x' })]),
      document('bad', [
        node('src/a.tsx', 1, { treeScope: 'root', ariaFlowto: `${'x'.repeat(513)}` }),
      ]),
    ]) {
      expect(() => inspectAriaFlowtoTargets({ documents: [bad] })).toThrow(
        'invalid normalized input',
      );
    }
  });
});
