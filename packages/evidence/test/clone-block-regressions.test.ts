import { describe, expect, it } from 'vitest';
import { compareCloneBlockRegressions } from '../src/clone-block-regressions.js';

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

describe('clone block regressions', () => {
  it('finds a newly introduced pair when endpoints are swapped and reports current coordinates', () => {
    const result = compareCloneBlockRegressions({
      base: snapshot(pair(block('a', 'src/a.ts', 1, 4), block('c', 'src/c.ts', 8, 12))),
      head: snapshot(pair(block('b', 'src/b.ts', 80, 84), block('a', 'src/a.ts', 20, 23))),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 21, end: 22 }] }],
    });
    expect(result).toEqual({
      complete: true,
      evidenceCeiling: 'static_tool',
      regressions: [
        {
          first: { id: 'a', path: 'src/a.ts', start: 20, end: 23, overlapsChangedLines: true },
          second: { id: 'b', path: 'src/b.ts', start: 80, end: 84, overlapsChangedLines: false },
        },
      ],
    });
  });

  it('ignores line movement for existing pairs and preserves distinct third-copy and repeated matches', () => {
    const a = block('a', 'a.ts', 1, 2);
    const b = block('b', 'b.ts', 3, 4);
    const result = compareCloneBlockRegressions({
      base: snapshot(pair(a, b)),
      head: snapshot(
        pair(block('b', 'b.ts', 30, 31), block('a', 'a.ts', 10, 11)),
        pair(block('a', 'a.ts', 10, 11), block('c', 'c.ts', 50, 51)),
        pair(block('c', 'c.ts', 50, 51), block('a', 'a.ts', 10, 11)),
        pair(block('b', 'b.ts', 30, 31), block('c', 'c.ts', 50, 51)),
      ),
      changedFiles: [{ path: 'c.ts', lines: [{ start: 50, end: 51 }] }],
    });
    expect(result.regressions).toEqual([
      {
        first: { id: 'a', path: 'a.ts', start: 10, end: 11, overlapsChangedLines: false },
        second: { id: 'c', path: 'c.ts', start: 50, end: 51, overlapsChangedLines: true },
      },
      {
        first: { id: 'b', path: 'b.ts', start: 30, end: 31, overlapsChangedLines: false },
        second: { id: 'c', path: 'c.ts', start: 50, end: 51, overlapsChangedLines: true },
      },
    ]);
  });

  it('does not compare incomplete snapshots', () => {
    expect(
      compareCloneBlockRegressions({
        base: snapshot(),
        head: { complete: false, pairs: [] },
        changedFiles: [],
      }),
    ).toEqual({
      complete: false,
      reason: 'incomplete_snapshot',
      evidenceCeiling: 'static_tool',
      regressions: [],
    });
  });

  it('withholds comparison when a stable block identity has conflicting coordinates', () => {
    expect(
      compareCloneBlockRegressions({
        base: snapshot(pair(block('a', 'a.ts', 1, 2), block('b', 'b.ts', 3, 4))),
        head: snapshot(
          pair(block('a', 'a.ts', 10, 11), block('b', 'b.ts', 30, 31)),
          pair(block('a', 'other.ts', 90, 91), block('c', 'c.ts', 40, 41)),
        ),
        changedFiles: [{ path: 'a.ts', lines: [{ start: 10, end: 11 }] }],
      }),
    ).toEqual({
      complete: false,
      reason: 'ambiguous_block_identity',
      evidenceCeiling: 'static_tool',
      regressions: [],
    });
  });
});
