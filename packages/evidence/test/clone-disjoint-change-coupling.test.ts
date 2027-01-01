import { describe, expect, it } from 'vitest';
import { findDisjointChangeCoupling } from '../src/clone-disjoint-change-coupling.js';
import type { CloneBlock, ClonePair } from '../src/clone-block-evidence.js';
import { NormalizationError } from '../src/sarif.js';

const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };
const block = (path: string, start: number, end: number): CloneBlock => ({ path, start, end });
const pair = (first: CloneBlock, second: CloneBlock): ClonePair => ({ first, second });

describe('clone disjoint change coupling', () => {
  it('reports a review cue when both equal-length copies changed at disjoint relative offsets', () => {
    const result = findDisjointChangeCoupling({
      pairs: [pair(block('a.ts', 10, 19), block('b.ts', 50, 59))],
      changedFiles: [
        { path: 'a.ts', lines: [{ start: 11, end: 12 }] },
        { path: 'b.ts', lines: [{ start: 55, end: 57 }] },
      ],
      provenance,
      origin: 'executed',
    });

    expect(result).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      cues: [
        {
          cue: 'disjoint-change-coupling',
          first: {
            path: 'a.ts',
            start: 10,
            end: 19,
            changedRanges: [{ start: 11, end: 12 }],
            changedOffsets: [{ start: 1, end: 2 }],
          },
          second: {
            path: 'b.ts',
            start: 50,
            end: 59,
            changedRanges: [{ start: 55, end: 57 }],
            changedOffsets: [{ start: 5, end: 7 }],
          },
        },
      ],
      unassessed: [],
    });
  });

  it('treats adjacent relative offsets as disjoint', () => {
    const result = findDisjointChangeCoupling({
      pairs: [pair(block('a.ts', 100, 109), block('b.ts', 200, 209))],
      changedFiles: [
        { path: 'a.ts', lines: [{ start: 102, end: 103 }] }, // offsets 2..3
        { path: 'b.ts', lines: [{ start: 204, end: 205 }] }, // offsets 4..5
      ],
      provenance,
      origin: 'executed',
    });

    expect(result.cues).toHaveLength(1);
    expect(result.cues[0]).toMatchObject({
      first: { changedOffsets: [{ start: 2, end: 3 }] },
      second: { changedOffsets: [{ start: 4, end: 5 }] },
    });
    expect(result.unassessed).toEqual([]);
  });

  it('suppresses pairs with any partial overlap at a relative offset', () => {
    const result = findDisjointChangeCoupling({
      pairs: [pair(block('a.ts', 10, 19), block('b.ts', 20, 29))],
      changedFiles: [
        { path: 'a.ts', lines: [{ start: 12, end: 15 }] }, // offsets 2..5
        { path: 'b.ts', lines: [{ start: 25, end: 27 }] }, // offsets 5..7 (overlaps at 5)
      ],
      provenance,
      origin: 'executed',
    });

    expect(result.cues).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('ignores changes outside a block and pairs where only one side changed', () => {
    const result = findDisjointChangeCoupling({
      pairs: [
        pair(block('a.ts', 10, 15), block('b.ts', 20, 25)),
        pair(block('c.ts', 30, 35), block('d.ts', 40, 45)),
      ],
      changedFiles: [
        {
          path: 'a.ts',
          lines: [
            { start: 9, end: 9 },
            { start: 16, end: 16 },
          ],
        },
        { path: 'b.ts', lines: [{ start: 22, end: 22 }] },
        { path: 'c.ts', lines: [{ start: 31, end: 31 }] },
      ],
      provenance,
      origin: 'executed',
    });

    expect(result.cues).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('reports unequal-length spans as unassessed without attempting offset alignment', () => {
    const result = findDisjointChangeCoupling({
      pairs: [pair(block('a.ts', 1, 10), block('b.ts', 20, 35))],
      changedFiles: [
        { path: 'a.ts', lines: [{ start: 2, end: 2 }] },
        { path: 'b.ts', lines: [{ start: 30, end: 30 }] },
      ],
      provenance,
      origin: 'executed',
    });

    expect(result.cues).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        reason: 'unequal_span_length',
        first: block('a.ts', 1, 10),
        second: block('b.ts', 20, 35),
      },
    ]);
  });

  it('handles same-file pairs and intersects each block independently', () => {
    const result = findDisjointChangeCoupling({
      pairs: [pair(block('same.ts', 10, 19), block('same.ts', 40, 49))],
      changedFiles: [
        {
          path: 'same.ts',
          lines: [
            { start: 11, end: 11 }, // offset 1 in first
            { start: 48, end: 48 }, // offset 8 in second
          ],
        },
      ],
      provenance,
      origin: 'executed',
    });

    expect(result.cues).toHaveLength(1);
    expect(result.cues[0]).toMatchObject({
      first: {
        path: 'same.ts',
        start: 10,
        end: 19,
        changedRanges: [{ start: 11, end: 11 }],
        changedOffsets: [{ start: 1, end: 1 }],
      },
      second: {
        path: 'same.ts',
        start: 40,
        end: 49,
        changedRanges: [{ start: 48, end: 48 }],
        changedOffsets: [{ start: 8, end: 8 }],
      },
    });
  });

  it('handles long spans arithmetically without expanding line ranges', () => {
    const result = findDisjointChangeCoupling({
      pairs: [pair(block('a.ts', 1, 1_000_000), block('b.ts', 2_000_001, 3_000_000))],
      changedFiles: [
        { path: 'a.ts', lines: [{ start: 10, end: 10_000 }] },
        { path: 'b.ts', lines: [{ start: 2_500_001, end: 2_510_000 }] },
      ],
      provenance,
      origin: 'executed',
    });

    expect(result.cues).toHaveLength(1);
    expect(result.cues[0]).toMatchObject({
      first: {
        changedRanges: [{ start: 10, end: 10_000 }],
        changedOffsets: [{ start: 9, end: 9_999 }],
      },
      second: {
        changedRanges: [{ start: 2_500_001, end: 2_510_000 }],
        changedOffsets: [{ start: 500_000, end: 509_999 }],
      },
    });
  });

  it('deduplicates reversed duplicate pairs and produces deterministic output across reordered inputs', () => {
    const p1 = pair(block('b.ts', 20, 29), block('a.ts', 10, 19));
    const p1Rev = pair(block('a.ts', 10, 19), block('b.ts', 20, 29));
    const p2 = pair(block('d.ts', 1, 10), block('c.ts', 1, 15)); // unequal
    const changedFiles = [
      { path: 'b.ts', lines: [{ start: 26, end: 27 }] },
      { path: 'a.ts', lines: [{ start: 11, end: 12 }] },
    ];

    const forward = findDisjointChangeCoupling({
      pairs: [p1, p2, p1Rev],
      changedFiles,
      provenance,
      origin: 'executed',
    });
    const reversed = findDisjointChangeCoupling({
      pairs: [p2, p1Rev, p1],
      changedFiles: [...changedFiles].reverse(),
      provenance,
      origin: 'executed',
    });

    expect(forward).toEqual(reversed);
    expect(forward.cues).toHaveLength(1);
    expect(forward.cues[0]?.first.path).toBe('a.ts');
    expect(forward.cues[0]?.second.path).toBe('b.ts');
    expect(forward.unassessed).toHaveLength(1);
    expect(forward.unassessed[0]?.first.path).toBe('c.ts');
  });

  it('downgrades evidence level for non-executed origin', () => {
    const result = findDisjointChangeCoupling({
      pairs: [pair(block('a.ts', 10, 15), block('b.ts', 20, 25))],
      changedFiles: [
        { path: 'a.ts', lines: [{ start: 10, end: 10 }] },
        { path: 'b.ts', lines: [{ start: 25, end: 25 }] },
      ],
      provenance,
      origin: 'model_inferred',
    });

    expect(result.source).toBe('model');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.cues).toHaveLength(1);
  });

  it('rejects invalid provenance, invalid origin, and malformed or incomplete inputs', () => {
    const valid = {
      pairs: [pair(block('a.ts', 1, 5), block('b.ts', 1, 5))],
      changedFiles: [],
      provenance,
      origin: 'executed' as const,
    };

    expect(() =>
      findDisjointChangeCoupling({
        ...valid,
        provenance: { toolName: 'eslint', toolVersion: '9.0.0', tier: 0 },
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      findDisjointChangeCoupling({
        ...valid,
        origin: 'unknown' as 'executed',
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      findDisjointChangeCoupling({
        ...valid,
        pairs: [pair(block('../escape.ts', 1, 5), block('b.ts', 1, 5))],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      findDisjointChangeCoupling({
        ...valid,
        pairs: [pair(block('a.ts', 5, 1), block('b.ts', 1, 5))],
      }),
    ).toThrow(NormalizationError);

    const sparse = new Array<ClonePair>(1);
    expect(() =>
      findDisjointChangeCoupling({
        ...valid,
        pairs: sparse,
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      findDisjointChangeCoupling({
        ...valid,
        changedFiles: undefined as unknown as [],
      }),
    ).toThrow(NormalizationError);
  });

  it('enforces the pair count bound', () => {
    const tooMany = Array.from({ length: 2001 }, (_, i) =>
      pair(block('a.ts', i + 1, i + 1), block('b.ts', i + 1, i + 1)),
    );
    expect(() =>
      findDisjointChangeCoupling({
        pairs: tooMany,
        changedFiles: [],
        provenance,
        origin: 'executed',
      }),
    ).toThrow(NormalizationError);
  });
});
