import { describe, expect, it } from 'vitest';
import {
  compareAriaDescribedbyRegressions,
  type AriaDescribedbyNode,
  type AriaDescribedbySnapshot,
} from '../src/aria-describedby-regressions.js';

const node = (pair: string, line: number, extra: Partial<AriaDescribedbyNode> = {}) => ({
  pair,
  kind: 'other' as const,
  location: { path: 'src/form.tsx', line },
  treeScope: 'root',
  ...extra,
});
const snapshot = (
  nodes: readonly AriaDescribedbyNode[],
  complete = true,
): AriaDescribedbySnapshot => ({
  complete,
  dynamicContent: false,
  nodes,
});
const compare = (before: AriaDescribedbySnapshot, after: AriaDescribedbySnapshot) =>
  compareAriaDescribedbyRegressions({
    before,
    after,
    changedFiles: [{ path: 'src/form.tsx', lines: [{ start: 1, end: 100 }] }],
  });

describe('aria-describedby regressions', () => {
  it('reports a lost unique description and replacement by another resolved node', () => {
    const before = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: 'help extra' }),
      node('help-node', 20, { kind: 'description', id: 'help' }),
      node('extra-node', 21, { kind: 'description', id: 'extra' }),
    ]);
    const after = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: 'other' }),
      node('help-node', 20, { kind: 'description', id: 'help' }),
      node('extra-node', 21, { kind: 'description', id: 'extra' }),
      node('other-node', 22, { kind: 'description', id: 'other' }),
    ]);
    expect(compare(before, after).diagnostics.map((d) => [d.lostDescription, d.reason])).toEqual([
      ['extra-node', 'association_replaced'],
      ['help-node', 'association_replaced'],
    ]);
  });

  it('preserves equivalent ID renames, reordered tokens, and multiple retained descriptions', () => {
    const before = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: 'old-a old-b' }),
      node('a', 20, { kind: 'description', id: 'old-a' }),
      node('b', 21, { kind: 'description', id: 'old-b' }),
    ]);
    const after = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: 'new-b new-a' }),
      node('a', 20, { kind: 'description', id: 'new-a' }),
      node('b', 21, { kind: 'description', id: 'new-b' }),
    ]);
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('isolates scopes and ignores empty, ambiguous, and incomplete evidence', () => {
    const before = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: 'x' }),
      node('x1', 20, { kind: 'description', id: 'x' }),
    ]);
    expect(
      compare(
        before,
        snapshot([
          node('control', 10, { kind: 'control', ariaDescribedby: '' }),
          node('x1', 20, { kind: 'description', id: 'x' }),
        ]),
      ).diagnostics,
    ).toHaveLength(1);
    expect(
      compare(
        before,
        snapshot([
          node('control', 10, { kind: 'control', ariaDescribedby: 'x' }),
          node('x1', 20, { kind: 'description', id: 'x', treeScope: 'other' }),
        ]),
      ).diagnostics,
    ).toEqual([]);
    const scoped = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: 'x' }),
      node('x-root', 20, { kind: 'description', id: 'x' }),
      node('x-other-scope', 21, { kind: 'description', id: 'x', treeScope: 'other' }),
    ]);
    expect(compare(scoped, scoped).diagnostics).toEqual([]);
    expect(
      compare(
        before,
        snapshot([
          node('control', 10, { kind: 'control', ariaDescribedby: 'x' }),
          node('x1', 20, { kind: 'description', id: 'x' }),
          node('x2', 22, { kind: 'description', id: 'x' }),
        ]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        before,
        snapshot(
          [
            node('control', 10, { kind: 'control', ariaDescribedby: '' }),
            node('x1', 20, { kind: 'description', id: 'x' }),
          ],
          false,
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('filters unchanged lines and rejects malformed or overbound inputs deterministically', () => {
    const base = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: 'help' }),
      node('help', 20, { kind: 'description', id: 'help' }),
    ]);
    const head = snapshot([
      node('control', 10, { kind: 'control', ariaDescribedby: '' }),
      node('help', 20, { kind: 'description', id: 'help' }),
    ]);
    expect(
      compareAriaDescribedbyRegressions({ before: base, after: head, changedFiles: [] })
        .diagnostics,
    ).toEqual([]);
    expect(() =>
      compareAriaDescribedbyRegressions({
        before: base,
        after: snapshot([node('control', 1, { kind: 'control', ariaDescribedby: '\u0001' })]),
        changedFiles: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareAriaDescribedbyRegressions({
        before: snapshot([
          node('same', 1, { kind: 'control' }),
          node('same', 2, { kind: 'description' }),
        ]),
        after: head,
        changedFiles: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
