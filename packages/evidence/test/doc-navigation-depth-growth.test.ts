import { describe, expect, it } from 'vitest';
import { compareDocNavigationDepthGrowth } from '../src/doc-navigation-depth-growth.js';

const snapshot = (pages: Record<string, string>, entries: string[], links: [string, string][]) => ({
  pages: Object.entries(pages).map(([id, path]) => ({ id, path })),
  entries,
  links: links.map(([source, target]) => ({ source, target })),
});

describe('documentation navigation depth growth', () => {
  it('reports increased shortest paths per entry with deterministic tied witnesses', () => {
    const result = compareDocNavigationDepthGrowth({
      base: snapshot(
        { home: 'index.md', left: 'left.md', right: 'right.md', topic: 'topic.md' },
        ['home'],
        [
          ['home', 'right'],
          ['home', 'left'],
          ['left', 'topic'],
          ['right', 'topic'],
          ['topic', 'left'],
        ],
      ),
      head: snapshot(
        { home: 'index.md', left: 'renamed-left.md', right: 'right.md', topic: 'topic.md' },
        ['home'],
        [
          ['home', 'right'],
          ['right', 'left'],
          ['left', 'topic'],
          ['topic', 'left'],
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        entryId: 'home',
        pageId: 'left',
        beforeDepth: 1,
        afterDepth: 2,
        beforePath: ['home', 'left'],
        afterPath: ['home', 'right', 'left'],
      },
      {
        entryId: 'home',
        pageId: 'topic',
        beforeDepth: 2,
        afterDepth: 3,
        beforePath: ['home', 'left', 'topic'],
        afterPath: ['home', 'right', 'left', 'topic'],
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('checks entries independently and omits pages that become unreachable', () => {
    const result = compareDocNavigationDepthGrowth({
      base: snapshot(
        { a: 'a.md', b: 'b.md', topic: 'topic.md', island: 'island.md' },
        ['a', 'b'],
        [
          ['a', 'topic'],
          ['b', 'topic'],
          ['a', 'island'],
        ],
      ),
      head: snapshot(
        { a: 'a.md', b: 'b.md', topic: 'topic.md', island: 'island.md' },
        ['a', 'b'],
        [
          ['a', 'b'],
          ['b', 'topic'],
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        entryId: 'a',
        pageId: 'topic',
        beforeDepth: 1,
        afterDepth: 2,
        beforePath: ['a', 'topic'],
        afterPath: ['a', 'b', 'topic'],
      },
    ]);
  });

  it('is deterministic under reordered pages, entries, and links without mutating input', () => {
    const input = {
      base: snapshot(
        { a: 'a.md', b: 'b.md', c: 'c.md' },
        ['a'],
        [
          ['a', 'b'],
          ['a', 'c'],
        ],
      ),
      head: snapshot(
        { a: 'a.md', b: 'b.md', c: 'c.md' },
        ['a'],
        [
          ['a', 'b'],
          ['b', 'c'],
        ],
      ),
    };
    const before = structuredClone(input);
    const expected = compareDocNavigationDepthGrowth(input);
    const reordered = (value: typeof input.base) => ({
      pages: [...value.pages].reverse(),
      entries: [...value.entries].reverse(),
      links: [...value.links].reverse(),
    });

    expect(
      compareDocNavigationDepthGrowth({ base: reordered(input.base), head: reordered(input.head) }),
    ).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('rejects malformed, incomplete, ambiguous, and over-limit inputs', () => {
    const valid = snapshot({ a: 'a.md', b: 'b.md' }, ['a'], [['a', 'b']]);
    const invalid = [
      { ...valid, links: [{ source: 'a', target: 'missing' }] },
      { ...valid, links: [...valid.links, { source: 'a', target: 'b' }] },
      { ...valid, pages: [...valid.pages, { id: 'a', path: 'other.md' }] },
      { ...valid, entries: ['absent'] },
      { ...valid, links: [{ source: 'a', target: 'a/../b' }] },
      {
        ...valid,
        pages: [
          { id: 'a', path: 'a.md' },
          { id: 'b', path: 'a.md' },
        ],
      },
      { ...valid, entries: [] },
      { pages: new Array(1001), entries: ['a'], links: [] },
    ];
    for (const head of invalid)
      expect(() => compareDocNavigationDepthGrowth({ base: valid, head } as never)).toThrow(
        'invalid normalized input',
      );
  });
});
