import { describe, expect, it } from 'vitest';
import { detectCloneFamilyJoins } from '../src/clone-family-joining.js';
import { NormalizationError } from '../src/sarif.js';

const block = (id: string, path: string, start: number, end: number) => ({
  id,
  path,
  start,
  end,
});
const pair = (first: ReturnType<typeof block>, second: ReturnType<typeof block>) => ({
  first,
  second,
});
const snapshot = (...pairs: ReturnType<typeof pair>[]) => ({ complete: true, pairs });

describe('clone family joining', () => {
  it('detects a changed bridge joining two distinct nontrivial base components with stable witnesses', () => {
    const a = block('a', 'src/a.ts', 1, 5);
    const b = block('b', 'src/b.ts', 10, 14);
    const c = block('c', 'src/c.ts', 20, 24);
    const d = block('d', 'src/d.ts', 30, 34);

    const result = detectCloneFamilyJoins({
      base: snapshot(pair(a, b), pair(d, c)),
      head: snapshot(pair(a, b), pair(c, d), pair(b, c)),
      changedFiles: [{ path: 'src/b.ts', lines: [{ start: 12, end: 12 }] }],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      joins: [
        {
          first: { id: 'b', path: 'src/b.ts', start: 10, end: 14, overlapsChangedLines: true },
          second: { id: 'c', path: 'src/c.ts', start: 20, end: 24, overlapsChangedLines: false },
          firstFamily: {
            rootId: 'a',
            blockCount: 2,
            pairCount: 1,
            representative: a,
            witnessPair: { first: a, second: b },
          },
          secondFamily: {
            rootId: 'c',
            blockCount: 2,
            pairCount: 1,
            representative: c,
            witnessPair: { first: c, second: d },
          },
        },
      ],
    });
  });

  it('ignores an internal shortcut within a single base component even when long or cross-file', () => {
    const a = block('a', 'pkg-a/one.ts', 1, 200);
    const b = block('b', 'pkg-b/two.ts', 1, 200);
    const c = block('c', 'pkg-c/three.ts', 1, 200);

    const result = detectCloneFamilyJoins({
      base: snapshot(pair(a, b), pair(b, c)),
      head: snapshot(pair(a, b), pair(b, c), pair(a, c)),
      changedFiles: [{ path: 'pkg-c/three.ts', lines: [{ start: 50, end: 60 }] }],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      joins: [],
    });
  });

  it('canonicalizes a reversed bridge pair identically', () => {
    const a = block('a', 'src/a.ts', 1, 4);
    const b = block('b', 'src/b.ts', 1, 4);
    const c = block('c', 'src/c.ts', 1, 4);
    const d = block('d', 'src/d.ts', 1, 4);

    const forward = detectCloneFamilyJoins({
      base: snapshot(pair(b, a), pair(d, c)),
      head: snapshot(pair(a, b), pair(c, d), pair(b, c)),
      changedFiles: [{ path: 'src/c.ts', lines: [{ start: 2, end: 2 }] }],
    });
    const reversed = detectCloneFamilyJoins({
      base: snapshot(pair(a, b), pair(c, d)),
      head: snapshot(pair(c, d), pair(a, b), pair(c, b)),
      changedFiles: [{ path: 'src/c.ts', lines: [{ start: 2, end: 2 }] }],
    });

    expect(reversed).toEqual(forward);
  });

  it('tracks moved blocks by stable identity, reporting head coordinates and base witnesses', () => {
    const baseA = block('a', 'src/a.ts', 1, 3);
    const baseB = block('b', 'src/b.ts', 5, 7);
    const baseC = block('c', 'src/c.ts', 9, 11);
    const baseD = block('d', 'src/d.ts', 13, 15);

    const movedB = block('b', 'src/moved-b.ts', 40, 42);
    const movedC = block('c', 'src/c.ts', 90, 92);

    const result = detectCloneFamilyJoins({
      base: snapshot(pair(baseA, baseB), pair(baseC, baseD)),
      head: snapshot(pair(baseA, movedB), pair(movedC, baseD), pair(movedB, movedC)),
      changedFiles: [{ path: 'src/moved-b.ts', lines: [{ start: 41, end: 41 }] }],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      joins: [
        {
          first: {
            id: 'b',
            path: 'src/moved-b.ts',
            start: 40,
            end: 42,
            overlapsChangedLines: true,
          },
          second: { id: 'c', path: 'src/c.ts', start: 90, end: 92, overlapsChangedLines: false },
          firstFamily: {
            rootId: 'a',
            blockCount: 2,
            pairCount: 1,
            representative: baseA,
            witnessPair: { first: baseA, second: baseB },
          },
          secondFamily: {
            rootId: 'c',
            blockCount: 2,
            pairCount: 1,
            representative: baseC,
            witnessPair: { first: baseC, second: baseD },
          },
        },
      ],
    });
  });

  it('ignores new pairs with an untracked endpoint', () => {
    const a = block('a', 'src/a.ts', 1, 4);
    const b = block('b', 'src/b.ts', 1, 4);
    const fresh = block('fresh', 'src/fresh.ts', 1, 4);
    const other = block('other', 'src/other.ts', 1, 4);

    const result = detectCloneFamilyJoins({
      base: snapshot(pair(a, b)),
      head: snapshot(pair(a, b), pair(b, fresh), pair(fresh, other)),
      changedFiles: [
        { path: 'src/fresh.ts', lines: [{ start: 1, end: 4 }] },
        { path: 'src/other.ts', lines: [{ start: 1, end: 4 }] },
      ],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      joins: [],
    });
  });

  it('ignores a bridge between base components without changed-line overlap', () => {
    const a = block('a', 'src/a.ts', 1, 2);
    const b = block('b', 'src/b.ts', 1, 2);
    const c = block('c', 'src/c.ts', 1, 2);
    const d = block('d', 'src/d.ts', 1, 2);

    const result = detectCloneFamilyJoins({
      base: snapshot(pair(a, b), pair(c, d)),
      head: snapshot(pair(a, b), pair(c, d), pair(b, c)),
      changedFiles: [{ path: 'src/unrelated.ts', lines: [{ start: 1, end: 1 }] }],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      joins: [],
    });
  });

  it('returns incomplete_snapshot when base or head inventory is incomplete', () => {
    const baseIncomplete = detectCloneFamilyJoins({
      base: { complete: false, pairs: [] },
      head: snapshot(),
      changedFiles: [],
    });
    const headIncomplete = detectCloneFamilyJoins({
      base: snapshot(),
      head: { complete: false, pairs: [] },
      changedFiles: [],
    });

    expect(baseIncomplete).toEqual({
      complete: false,
      reason: 'incomplete_snapshot',
      evidenceCeiling: 'static_tool',
      joins: [],
    });
    expect(headIncomplete).toEqual(baseIncomplete);
  });

  it('rejects inconsistent identities within a snapshot and self-pairs', () => {
    const a = block('a', 'src/a.ts', 1, 2);
    const b = block('b', 'src/b.ts', 1, 2);
    const conflictingA = block('a', 'src/other.ts', 1, 2);
    const c = block('c', 'src/c.ts', 1, 2);

    expect(
      detectCloneFamilyJoins({
        base: snapshot(pair(a, b), pair(conflictingA, c)),
        head: snapshot(pair(a, b)),
        changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }],
      }),
    ).toEqual({
      complete: false,
      reason: 'ambiguous_block_identity',
      evidenceCeiling: 'static_tool',
      joins: [],
    });

    expect(() =>
      detectCloneFamilyJoins({
        base: snapshot(pair(a, a)),
        head: snapshot(),
        changedFiles: [],
      }),
    ).toThrow(NormalizationError);
  });

  it('deduplicates repeated base pairs when counting family size and pairs', () => {
    const a = block('a', 'src/a.ts', 1, 2);
    const b = block('b', 'src/b.ts', 1, 2);
    const c = block('c', 'src/c.ts', 1, 2);
    const d = block('d', 'src/d.ts', 1, 2);
    const e = block('e', 'src/e.ts', 1, 2);

    const result = detectCloneFamilyJoins({
      base: snapshot(pair(b, c), pair(a, b), pair(b, a), pair(d, e)),
      head: snapshot(pair(a, b), pair(b, c), pair(d, e), pair(c, d)),
      changedFiles: [{ path: 'src/c.ts', lines: [{ start: 1, end: 1 }] }],
    });

    expect(result.complete).toBe(true);
    if (result.complete) {
      expect(result.joins).toHaveLength(1);
      expect(result.joins[0]!.firstFamily).toEqual({
        rootId: 'a',
        blockCount: 3,
        pairCount: 2,
        representative: a,
        witnessPair: { first: a, second: b },
      });
      expect(result.joins[0]!.secondFamily).toEqual({
        rootId: 'd',
        blockCount: 2,
        pairCount: 1,
        representative: d,
        witnessPair: { first: d, second: e },
      });
    }
  });

  it('enforces the pair count bound on graph construction', () => {
    const pairs = Array.from({ length: 2001 }, (_, i) =>
      pair(block(`a-${i}`, 'src/a.ts', i + 1, i + 1), block(`b-${i}`, 'src/b.ts', i + 1, i + 1)),
    );
    expect(() =>
      detectCloneFamilyJoins({
        base: { complete: true, pairs },
        head: snapshot(),
        changedFiles: [],
      }),
    ).toThrow(NormalizationError);
  });
});
