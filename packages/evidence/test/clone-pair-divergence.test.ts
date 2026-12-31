import { describe, expect, it } from 'vitest';
import { compareClonePairDivergence } from '../src/clone-pair-divergence.js';
import type { CloneBlock, ClonePair } from '../src/clone-block-evidence.js';

const block = (path: string, start: number, end: number): CloneBlock => ({ path, start, end });
const pair = (first: CloneBlock, second: CloneBlock): ClonePair => ({ first, second });
const mapping = (base: CloneBlock, head: CloneBlock) => ({ base, head });
const changes = (...lines: { path: string; start: number; end: number }[]) => ({
  complete: true,
  files: [
    ...new Map(
      lines.map(({ path }) => [
        path,
        {
          path,
          lines: lines
            .filter((line) => line.path === path)
            .map(({ start, end }) => ({ start, end })),
        },
      ]),
    ).values(),
  ],
});

describe('clone pair divergence', () => {
  it('reports a changed occurrence and its intact mapped counterpart after both blocks move', () => {
    expect(
      compareClonePairDivergence({
        basePairs: [pair(block('a.ts', 10, 14), block('b.ts', 20, 24))],
        mappings: [
          mapping(block('a.ts', 10, 14), block('a.ts', 110, 114)),
          mapping(block('b.ts', 20, 24), block('b.ts', 220, 224)),
        ],
        changedLines: changes({ path: 'a.ts', start: 112, end: 112 }),
      }),
    ).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      divergences: [
        {
          baseFirst: block('a.ts', 10, 14),
          baseSecond: block('b.ts', 20, 24),
          headFirst: { ...block('a.ts', 110, 114), edited: true },
          headSecond: { ...block('b.ts', 220, 224), edited: false },
        },
      ],
    });
  });

  it('ignores changes outside both mapped spans and pairs edited at both occurrences', () => {
    const basePair = pair(block('same.ts', 1, 3), block('same.ts', 10, 12));
    const mappings = [
      mapping(block('same.ts', 1, 3), block('same.ts', 101, 103)),
      mapping(block('same.ts', 10, 12), block('same.ts', 110, 112)),
    ];
    expect(
      compareClonePairDivergence({
        basePairs: [basePair],
        mappings,
        changedLines: changes({ path: 'same.ts', start: 150, end: 151 }),
      }).divergences,
    ).toEqual([]);
    expect(
      compareClonePairDivergence({
        basePairs: [basePair],
        mappings,
        changedLines: changes(
          { path: 'same.ts', start: 102, end: 102 },
          { path: 'same.ts', start: 110, end: 110 },
        ),
      }).divergences,
    ).toEqual([]);
  });

  it('deduplicates reversed duplicate pairs and preserves distinct same-file occurrences', () => {
    const a = block('same.ts', 1, 2);
    const b = block('same.ts', 5, 6);
    const c = block('same.ts', 9, 10);
    const result = compareClonePairDivergence({
      basePairs: [pair(a, b), pair(b, a), pair(a, c)],
      mappings: [
        mapping(a, block('same.ts', 101, 102)),
        mapping(b, block('same.ts', 105, 106)),
        mapping(c, block('same.ts', 109, 110)),
      ],
      changedLines: changes({ path: 'same.ts', start: 101, end: 101 }),
    });
    expect(result.divergences).toHaveLength(2);
    expect(result.divergences.map((item) => [item.baseFirst, item.baseSecond])).toEqual([
      [a, b],
      [a, c],
    ]);
  });

  it('returns incomplete for missing mappings and incomplete changed-line observations', () => {
    const a = block('a.ts', 1, 2);
    const b = block('b.ts', 3, 4);
    const input = {
      basePairs: [pair(a, b)],
      mappings: [mapping(a, block('a.ts', 11, 12))],
      changedLines: changes({ path: 'a.ts', start: 11, end: 11 }),
    };
    expect(compareClonePairDivergence(input)).toMatchObject({
      complete: false,
      reason: 'incomplete_mappings',
      divergences: [],
    });
    expect(
      compareClonePairDivergence({
        ...input,
        mappings: [...input.mappings, mapping(b, block('b.ts', 13, 14))],
        changedLines: { complete: false, files: [] },
      }),
    ).toMatchObject({ complete: false, reason: 'incomplete_changed_lines', divergences: [] });
  });

  it('rejects overlapping head occurrence ranges as ambiguous', () => {
    const a = block('a.ts', 1, 5);
    const b = block('a.ts', 10, 14);
    expect(
      compareClonePairDivergence({
        basePairs: [pair(a, b)],
        mappings: [mapping(a, block('a.ts', 30, 34)), mapping(b, block('a.ts', 34, 40))],
        changedLines: changes({ path: 'a.ts', start: 31, end: 31 }),
      }),
    ).toMatchObject({ complete: false, reason: 'ambiguous_mapping', divergences: [] });
  });
});
