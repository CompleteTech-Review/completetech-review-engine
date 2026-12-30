import { describe, expect, it } from 'vitest';
import { analyzeDocAnchorCollisions } from '../src/doc-anchor-collisions.js';

describe('documentation anchor collisions', () => {
  it('reports repeated exact IDs with sorted contributing locations', () => {
    expect(
      analyzeDocAnchorCollisions({
        files: [
          {
            path: 'docs/a.md',
            anchors: [
              { id: 'same', line: 18 },
              { id: 'same', line: 3 },
              { id: 'same', line: 11 },
            ],
          },
        ],
      }),
    ).toEqual({
      files: [
        {
          path: 'docs/a.md',
          status: 'collisions',
          collisions: [{ id: 'same', locations: [{ line: 3 }, { line: 11 }, { line: 18 }] }],
        },
      ],
    });
  });

  it('keeps renderer suffixes and IDs in separate files independent', () => {
    expect(
      analyzeDocAnchorCollisions({
        files: [
          {
            path: 'docs/a.md',
            anchors: [
              { id: 'title', line: 1 },
              { id: 'title-1', line: 4 },
            ],
          },
          { path: 'docs/b.md', anchors: [{ id: 'title', line: 8 }] },
        ],
      }).files,
    ).toEqual([
      { path: 'docs/a.md', status: 'clean', collisions: [] },
      { path: 'docs/b.md', status: 'clean', collisions: [] },
    ]);
  });

  it('deduplicates identical observations and compares IDs case-sensitively', () => {
    expect(
      analyzeDocAnchorCollisions({
        files: [
          {
            path: 'docs/a.md',
            anchors: [
              { id: 'Title', line: 2 },
              { id: 'Title', line: 2 },
              { id: 'title', line: 2 },
            ],
          },
        ],
      }).files,
    ).toEqual([{ path: 'docs/a.md', status: 'clean', collisions: [] }]);
  });

  it('distinguishes unavailable inventories from known clean inventories', () => {
    expect(
      analyzeDocAnchorCollisions({
        files: [{ path: 'docs/unknown.md' }, { path: 'docs/empty.md', anchors: [] }],
      }).files,
    ).toEqual([
      { path: 'docs/empty.md', status: 'clean', collisions: [] },
      { path: 'docs/unknown.md', status: 'unavailable' },
    ]);
  });

  it('rejects oversized inventories and invalid locations', () => {
    expect(() =>
      analyzeDocAnchorCollisions({
        files: [{ path: 'docs/a.md', anchors: Array(1001).fill({ id: 'x', line: 1 }) }],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      analyzeDocAnchorCollisions({
        files: [{ path: 'd'.repeat(513), anchors: [] }],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      analyzeDocAnchorCollisions({
        files: [{ path: 'docs/a.md', anchors: [{ id: 'x', line: 0 }] }],
      }),
    ).toThrow('invalid normalized input');
  });
});
