import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import type { CloneBlock, ClonePair } from '../src/clone-block-evidence.js';
import { compareCloneChangePropagationGaps } from '../src/clone-change-propagation-gaps.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const provenance: TrustedToolProvenance = {
  toolName: 'jscpd',
  toolVersion: '4.0.5',
  tier: 0,
};

const block = (path: string, start: number, end: number): CloneBlock => ({ path, start, end });
const pair = (first: CloneBlock, second: CloneBlock): ClonePair => ({ first, second });
const file = (path: string, ...ranges: [number, number][]): ChangedFile => ({
  path,
  lines: ranges.map(([start, end]) => ({ start, end })),
});

describe('clone change propagation gaps', () => {
  it('reports disjoint edits of equal size in both copies with source locations', () => {
    const result = compareCloneChangePropagationGaps(
      [pair(block('a.ts', 10, 19), block('b.ts', 30, 39))],
      [file('a.ts', [11, 12]), file('b.ts', [34, 35])],
      provenance,
      'executed',
    );

    expect(result).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      candidates: [
        {
          code: 'clone-change-propagation-gap-candidate',
          first: block('a.ts', 10, 19),
          second: block('b.ts', 30, 39),
          gaps: [
            {
              changedSide: 'first',
              offset: { start: 1, end: 2 },
              first: block('a.ts', 11, 12),
              second: block('b.ts', 31, 32),
            },
            {
              changedSide: 'second',
              offset: { start: 4, end: 5 },
              first: block('a.ts', 14, 15),
              second: block('b.ts', 34, 35),
            },
          ],
        },
      ],
      inconclusive: [],
    });
  });

  it('reports only unmatched portions for shared offsets with partial overlap and coalesces contiguous offsets', () => {
    const result = compareCloneChangePropagationGaps(
      [pair(block('a.ts', 100, 109), block('b.ts', 200, 209))],
      [file('a.ts', [101, 102], [103, 104]), file('b.ts', [203, 206])],
      provenance,
      'executed',
    );

    expect(result.candidates).toEqual([
      {
        code: 'clone-change-propagation-gap-candidate',
        first: block('a.ts', 100, 109),
        second: block('b.ts', 200, 209),
        gaps: [
          {
            changedSide: 'first',
            offset: { start: 1, end: 2 },
            first: block('a.ts', 101, 102),
            second: block('b.ts', 201, 202),
          },
          {
            changedSide: 'second',
            offset: { start: 5, end: 6 },
            first: block('a.ts', 105, 106),
            second: block('b.ts', 205, 206),
          },
        ],
      },
    ]);
  });

  it('canonicalizes and deduplicates reversed pair order', () => {
    const a = block('a.ts', 10, 14);
    const b = block('b.ts', 20, 24);
    const changed = [file('a.ts', [10, 11]), file('b.ts', [21, 22])];

    const forward = compareCloneChangePropagationGaps(
      [pair(a, b)],
      changed,
      provenance,
      'executed',
    );
    const reversed = compareCloneChangePropagationGaps(
      [pair(b, a)],
      changed,
      provenance,
      'executed',
    );
    const both = compareCloneChangePropagationGaps(
      [pair(a, b), pair(b, a)],
      changed,
      provenance,
      'executed',
    );

    expect(reversed).toEqual(forward);
    expect(both).toEqual(forward);
    expect(both.candidates).toHaveLength(1);
    expect(both.candidates[0]!.gaps).toEqual([
      {
        changedSide: 'first',
        offset: { start: 0, end: 0 },
        first: block('a.ts', 10, 10),
        second: block('b.ts', 20, 20),
      },
      {
        changedSide: 'second',
        offset: { start: 2, end: 2 },
        first: block('a.ts', 12, 12),
        second: block('b.ts', 22, 22),
      },
    ]);
  });

  it('supports non-overlapping same-file pairs and marks overlapping or identical same-file pairs inconclusive', () => {
    const nonOverlapping = pair(block('same.ts', 10, 14), block('same.ts', 20, 24));
    const overlapping = pair(block('same.ts', 30, 35), block('same.ts', 35, 40));
    const identical = pair(block('same.ts', 50, 54), block('same.ts', 50, 54));

    const result = compareCloneChangePropagationGaps(
      [nonOverlapping, overlapping, identical],
      [file('same.ts', [10, 10], [22, 22], [31, 31], [36, 36], [51, 51])],
      provenance,
      'executed',
    );

    expect(result.candidates).toEqual([
      {
        code: 'clone-change-propagation-gap-candidate',
        first: nonOverlapping.first,
        second: nonOverlapping.second,
        gaps: [
          {
            changedSide: 'first',
            offset: { start: 0, end: 0 },
            first: block('same.ts', 10, 10),
            second: block('same.ts', 20, 20),
          },
          {
            changedSide: 'second',
            offset: { start: 2, end: 2 },
            first: block('same.ts', 12, 12),
            second: block('same.ts', 22, 22),
          },
        ],
      },
    ]);
    expect(result.inconclusive).toEqual([
      { first: overlapping.first, second: overlapping.second, reason: 'ambiguous_mapping' },
      { first: identical.first, second: identical.second, reason: 'ambiguous_mapping' },
    ]);
  });

  it('ignores changes just outside the blocks and pairs where only one side or identical offsets changed', () => {
    const result = compareCloneChangePropagationGaps(
      [
        pair(block('a.ts', 10, 14), block('b.ts', 20, 24)),
        pair(block('c.ts', 10, 14), block('d.ts', 20, 24)),
        pair(block('e.ts', 10, 14), block('f.ts', 20, 24)),
      ],
      [
        // Just outside both blocks (9, 15, 19, 25)
        file('a.ts', [9, 9], [15, 15]),
        file('b.ts', [19, 19], [25, 25]),
        // Only one side edited
        file('c.ts', [11, 12]),
        // Identical relative offsets edited on both sides
        file('e.ts', [11, 13]),
        file('f.ts', [21, 23]),
      ],
      provenance,
      'executed',
    );

    expect(result.candidates).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('treats unequal-length clone blocks as inconclusive', () => {
    const unequal = pair(block('a.ts', 10, 14), block('b.ts', 20, 25));
    const result = compareCloneChangePropagationGaps(
      [unequal],
      [file('a.ts', [10, 10]), file('b.ts', [21, 21])],
      provenance,
      'executed',
    );

    expect(result.candidates).toEqual([]);
    expect(result.inconclusive).toEqual([
      { first: unequal.first, second: unequal.second, reason: 'unequal_length' },
    ]);
  });

  it('handles large intervals arithmetically without expanding every line', () => {
    const result = compareCloneChangePropagationGaps(
      [pair(block('big-a.ts', 1, 1_000_000), block('big-b.ts', 1, 1_000_000))],
      [file('big-a.ts', [100_001, 150_000]), file('big-b.ts', [120_001, 160_000])],
      provenance,
      'executed',
    );

    expect(result.candidates).toEqual([
      {
        code: 'clone-change-propagation-gap-candidate',
        first: block('big-a.ts', 1, 1_000_000),
        second: block('big-b.ts', 1, 1_000_000),
        gaps: [
          {
            changedSide: 'first',
            offset: { start: 100_000, end: 119_999 },
            first: block('big-a.ts', 100_001, 120_000),
            second: block('big-b.ts', 100_001, 120_000),
          },
          {
            changedSide: 'second',
            offset: { start: 150_000, end: 159_999 },
            first: block('big-a.ts', 150_001, 160_000),
            second: block('big-b.ts', 150_001, 160_000),
          },
        ],
      },
    ]);
  });

  it('preserves model attribution and model_inferred evidence level for non-executed origins', () => {
    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      const result = compareCloneChangePropagationGaps(
        [pair(block('a.ts', 1, 5), block('b.ts', 1, 5))],
        [file('a.ts', [1, 1]), file('b.ts', [3, 3])],
        provenance,
        origin,
      );
      expect(result.source).toBe('model');
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.tool).toEqual({ name: 'jscpd', version: '4.0.5', tier: 0 });
    }
  });

  it('rejects invalid provenance, origin, paths, sparse arrays, and pair count limits', () => {
    const validPair = [pair(block('a.ts', 1, 5), block('b.ts', 1, 5))];
    const validFiles = [file('a.ts', [1, 1]), file('b.ts', [2, 2])];

    expect(() =>
      compareCloneChangePropagationGaps(
        validPair,
        validFiles,
        { toolName: 'eslint', toolVersion: '9.0.0', tier: 0 },
        'executed',
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      compareCloneChangePropagationGaps(
        validPair,
        validFiles,
        { toolName: 'jscpd', toolVersion: '4.0.5', tier: 1 },
        'executed',
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      compareCloneChangePropagationGaps(validPair, validFiles, provenance, 'unknown' as 'executed'),
    ).toThrow(NormalizationError);

    expect(() =>
      compareCloneChangePropagationGaps(
        [pair(block('../escape.ts', 1, 5), block('b.ts', 1, 5))],
        validFiles,
        provenance,
        'executed',
      ),
    ).toThrow(NormalizationError);

    const sparse = new Array<ClonePair>(1);
    expect(() =>
      compareCloneChangePropagationGaps(sparse, validFiles, provenance, 'executed'),
    ).toThrow(NormalizationError);

    const tooMany = Array.from({ length: 2001 }, (_, i) =>
      pair(block('a.ts', i + 1, i + 1), block('b.ts', i + 1, i + 1)),
    );
    expect(() =>
      compareCloneChangePropagationGaps(tooMany, validFiles, provenance, 'executed'),
    ).toThrow(expect.objectContaining({ name: 'NormalizationError', reason: 'size_limit' }));
  });
});
