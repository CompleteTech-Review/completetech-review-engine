import { describe, expect, it } from 'vitest';
import { detectCloneFamilyIndirectExpansion } from '../src/clone-family-indirect-expansion.js';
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

describe('clone family indirect expansion', () => {
  it('measures indirect expansion across a chain joining three families', () => {
    const a = block('a', 'src/a.ts', 1, 5);
    const b = block('b', 'src/b.ts', 10, 14);
    const c = block('c', 'src/c.ts', 20, 24);
    const d = block('d', 'src/d.ts', 30, 34);
    const e = block('e', 'src/e.ts', 40, 44);
    const f = block('f', 'src/f.ts', 50, 54);

    const result = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, b), pair(c, d), pair(e, f)),
      head: snapshot(pair(a, b), pair(c, d), pair(e, f), pair(b, c), pair(d, e)),
      changedFiles: [{ path: 'src/b.ts', lines: [{ start: 12, end: 12 }] }],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [
        {
          code: 'clone-family-indirect-expansion',
          block: b,
          indirectPeerCount: 3,
          peers: [
            { peer: d, witnessPath: [b, c, d] },
            { peer: e, witnessPath: [b, c, d, e] },
            { peer: f, witnessPath: [b, c, d, e, f] },
          ],
        },
      ],
    });
  });

  it('counts a diamond peer once with a deterministic lexicographically smallest witness path', () => {
    const a = block('a', 'src/a.ts', 1, 4);
    const b = block('b', 'src/b.ts', 1, 4);
    const c = block('c', 'src/c.ts', 1, 4);
    const d = block('d', 'src/d.ts', 1, 4);

    const orderOne = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, b), pair(c, d)),
      head: snapshot(pair(a, c), pair(c, d), pair(b, d), pair(a, b)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 2, end: 2 }] }],
    });
    const orderTwo = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(d, c), pair(b, a)),
      head: snapshot(pair(d, b), pair(b, a), pair(c, a), pair(d, c)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 2, end: 2 }] }],
    });

    expect(orderTwo).toEqual(orderOne);
    expect(orderOne).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [
        {
          code: 'clone-family-indirect-expansion',
          block: a,
          indirectPeerCount: 1,
          peers: [{ peer: d, witnessPath: [a, b, d] }],
        },
      ],
    });
  });

  it('picks the lexicographically smallest shortest path between two parallel intermediate blocks', () => {
    const a = block('a', 'src/a.ts', 1, 4);
    const x = block('x', 'src/x.ts', 1, 4);
    const b = block('b', 'src/b.ts', 1, 4);
    const c = block('c', 'src/c.ts', 1, 4);
    const z = block('z', 'src/z.ts', 1, 4);

    const forward = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, x), pair(b, c)),
      head: snapshot(pair(a, x), pair(a, c), pair(a, b), pair(c, z), pair(b, z), pair(z, x)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
    });
    const reversed = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(x, a), pair(c, b)),
      head: snapshot(pair(x, z), pair(z, b), pair(z, c), pair(b, a), pair(c, a), pair(x, a)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
    });

    // Note: z is head-only, so it is excluded as a surviving peer; both a->b and a->c are direct (distance 1).
    expect(forward).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [],
    });
    expect(reversed).toEqual(forward);
  });

  it('uses lexicographically smallest shortest path when a diamond reaches a surviving peer', () => {
    const a = block('a', 'src/a.ts', 1, 4);
    const a0 = block('a0', 'src/a0.ts', 1, 4);
    const b = block('b', 'src/b.ts', 1, 4);
    const c = block('c', 'src/c.ts', 1, 4);
    const z = block('z', 'src/z.ts', 1, 4);

    const forward = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, a0), pair(b, c)),
      head: snapshot(pair(a, a0), pair(a, c), pair(c, z), pair(a, b), pair(b, z)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 2, end: 2 }] }],
    });

    // z is head-only, so add z to base as part of a third family with z2.
    const z2 = block('z2', 'src/z2.ts', 1, 4);
    const result = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, a0), pair(b, c), pair(z, z2)),
      head: snapshot(pair(a, a0), pair(a, c), pair(c, z), pair(a, b), pair(b, z), pair(z, z2)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 2, end: 2 }] }],
    });
    const reordered = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(z2, z), pair(c, b), pair(a0, a)),
      head: snapshot(pair(z2, z), pair(z, b), pair(b, a), pair(z, c), pair(c, a), pair(a0, a)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 2, end: 2 }] }],
    });

    expect(forward.complete).toBe(true);
    expect(reordered).toEqual(result);
    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [
        {
          code: 'clone-family-indirect-expansion',
          block: a,
          indirectPeerCount: 2,
          peers: [
            { peer: z, witnessPath: [a, b, z] },
            { peer: z2, witnessPath: [a, b, z, z2] },
          ],
        },
      ],
    });
  });

  it('handles simultaneous edge deletion and addition', () => {
    const a = block('a', 'src/a.ts', 1, 4);
    const b = block('b', 'src/b.ts', 1, 4);
    const c = block('c', 'src/c.ts', 1, 4);
    const d = block('d', 'src/d.ts', 1, 4);
    const e = block('e', 'src/e.ts', 1, 4);

    // Base: (a--b), (c--d--e). Head deletes d--e and adds b--c.
    const result = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, b), pair(c, d), pair(d, e)),
      head: snapshot(pair(a, b), pair(c, d), pair(b, c)),
      changedFiles: [{ path: 'src/b.ts', lines: [{ start: 2, end: 3 }] }],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [
        {
          code: 'clone-family-indirect-expansion',
          block: b,
          indirectPeerCount: 1,
          peers: [{ peer: d, witnessPath: [b, c, d] }],
        },
      ],
    });
  });

  it('reports no expansions when connectivity is unchanged', () => {
    const a = block('a', 'src/a.ts', 1, 4);
    const b = block('b', 'src/b.ts', 1, 4);
    const c = block('c', 'src/c.ts', 1, 4);

    const result = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, b), pair(b, c)),
      head: snapshot(pair(a, b), pair(b, c)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 4 }] }],
    });

    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [],
    });
  });

  it('returns ambiguous_block_identity when base or head has conflicting coordinates for one id', () => {
    const a = block('a', 'src/a.ts', 1, 2);
    const b = block('b', 'src/b.ts', 1, 2);
    const c = block('c', 'src/c.ts', 1, 2);
    const conflictingA = block('a', 'src/other.ts', 1, 2);

    const baseAmbiguous = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, b), pair(conflictingA, c)),
      head: snapshot(pair(a, b)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }],
    });
    const headAmbiguous = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(a, b)),
      head: snapshot(pair(a, b), pair(conflictingA, c)),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }],
    });

    expect(baseAmbiguous).toEqual({
      complete: false,
      reason: 'ambiguous_block_identity',
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [],
    });
    expect(headAmbiguous).toEqual(baseAmbiguous);
  });

  it('returns incomplete_snapshot when either snapshot is incomplete', () => {
    const baseIncomplete = detectCloneFamilyIndirectExpansion({
      base: { complete: false, pairs: [] },
      head: snapshot(),
      changedFiles: [],
    });
    const headIncomplete = detectCloneFamilyIndirectExpansion({
      base: snapshot(),
      head: { complete: false, pairs: [] },
      changedFiles: [],
    });

    expect(baseIncomplete).toEqual({
      complete: false,
      reason: 'incomplete_snapshot',
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [],
    });
    expect(headIncomplete).toEqual(baseIncomplete);
  });

  it('attributes expansions only to changed surviving blocks using head coordinates', () => {
    const baseA = block('a', 'src/a.ts', 1, 3);
    const baseB = block('b', 'src/b.ts', 5, 7);
    const baseC = block('c', 'src/c.ts', 9, 11);
    const baseD = block('d', 'src/d.ts', 13, 15);
    const movedB = block('b', 'src/moved-b.ts', 40, 42);
    const bridge = block('bridge', 'src/bridge.ts', 1, 5);

    const noOverlap = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(baseA, baseB), pair(baseC, baseD)),
      head: snapshot(
        pair(baseA, movedB),
        pair(movedB, bridge),
        pair(bridge, baseC),
        pair(baseC, baseD),
      ),
      changedFiles: [{ path: 'src/b.ts', lines: [{ start: 5, end: 7 }] }],
    });
    expect(noOverlap).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [],
    });

    const withOverlap = detectCloneFamilyIndirectExpansion({
      base: snapshot(pair(baseA, baseB), pair(baseC, baseD)),
      head: snapshot(
        pair(baseA, movedB),
        pair(movedB, bridge),
        pair(bridge, baseC),
        pair(baseC, baseD),
      ),
      changedFiles: [{ path: 'src/moved-b.ts', lines: [{ start: 41, end: 41 }] }],
    });
    expect(withOverlap).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [
        {
          code: 'clone-family-indirect-expansion',
          block: movedB,
          indirectPeerCount: 2,
          peers: [
            { peer: baseC, witnessPath: [movedB, bridge, baseC] },
            { peer: baseD, witnessPath: [movedB, bridge, baseC, baseD] },
          ],
        },
      ],
    });
  });

  it('enforces pair limits and rejects self-pairs and sparse arrays', () => {
    const tooManyPairs = Array.from({ length: 2001 }, (_, i) =>
      pair(block(`a-${i}`, 'src/a.ts', i + 1, i + 1), block(`b-${i}`, 'src/b.ts', i + 1, i + 1)),
    );
    expect(() =>
      detectCloneFamilyIndirectExpansion({
        base: { complete: true, pairs: tooManyPairs },
        head: snapshot(),
        changedFiles: [],
      }),
    ).toThrow(NormalizationError);

    const a = block('a', 'src/a.ts', 1, 2);
    expect(() =>
      detectCloneFamilyIndirectExpansion({
        base: snapshot(pair(a, a)),
        head: snapshot(),
        changedFiles: [],
      }),
    ).toThrow(NormalizationError);

    const sparse = new Array<ReturnType<typeof pair>>(1);
    expect(() =>
      detectCloneFamilyIndirectExpansion({
        base: { complete: true, pairs: sparse },
        head: snapshot(),
        changedFiles: [],
      }),
    ).toThrow(NormalizationError);
  });
});
