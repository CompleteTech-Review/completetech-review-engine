import { describe, expect, it } from 'vitest';
import { summarizeCloneReportPairSymmetry } from '../src/clone-report-pair-symmetry.js';
import type { ClonePair } from '../src/clone-block-evidence.js';

const provenance = { toolName: 'jscpd', toolVersion: '1.0', tier: 0 as const };
const block = (path: string, start: number, end: number) => ({ path, start, end });
const pair = (a: string, as: number, ae: number, b: string, bs: number, be: number): ClonePair => ({
  first: block(a, as, ae),
  second: block(b, bs, be),
});

describe('clone report pair symmetry', () => {
  it('normalizes reverse rows and duplicate shards, retaining overlapping pairs separately', () => {
    const changed = [
      {
        path: 'a.ts',
        lines: [
          { start: 2, end: 5 },
          { start: 8, end: 11 },
        ],
      },
      { path: 'b.ts', lines: [{ start: 20, end: 25 }] },
      { path: 'same.ts', lines: [{ start: 1, end: 20 }] },
    ];
    const observations = [
      pair('b.ts', 20, 25, 'a.ts', 1, 6),
      pair('a.ts', 1, 6, 'b.ts', 20, 25),
      pair('a.ts', 3, 9, 'b.ts', 22, 29),
      pair('same.ts', 2, 5, 'same.ts', 8, 10),
      pair('outside.ts', 1, 2, 'other.ts', 3, 4),
    ];

    const result = summarizeCloneReportPairSymmetry(observations, changed, provenance, 'executed');
    expect(result).toMatchObject({
      status: 'complete',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      uniquePairCount: 3,
      rawMultiplicity: 4,
      pairs: [
        {
          first: { path: 'a.ts', start: 1, end: 6 },
          second: { path: 'b.ts', start: 20, end: 25 },
          rawMultiplicity: 2,
        },
        {
          first: { path: 'a.ts', start: 3, end: 9 },
          second: { path: 'b.ts', start: 22, end: 29 },
          rawMultiplicity: 1,
        },
        {
          first: { path: 'same.ts', start: 2, end: 5 },
          second: { path: 'same.ts', start: 8, end: 10 },
          rawMultiplicity: 1,
        },
      ],
      files: [
        { path: 'a.ts', uniquePairCount: 2, rawMultiplicity: 3, changedLines: 6 },
        { path: 'b.ts', uniquePairCount: 2, rawMultiplicity: 3, changedLines: 6 },
        { path: 'same.ts', uniquePairCount: 1, rawMultiplicity: 1, changedLines: 7 },
      ],
      totalChangedLines: 19,
    });
    expect(JSON.stringify(result)).not.toContain('fragment');
  });

  it('matches distinct changed-line counts against a direct line-set oracle', () => {
    const changed = [
      {
        path: 'a.ts',
        lines: [
          { start: 1, end: 3 },
          { start: 7, end: 9 },
        ],
      },
      { path: 'b.ts', lines: [{ start: 4, end: 8 }] },
    ];
    const observations = [
      pair('a.ts', 2, 7, 'b.ts', 5, 6),
      pair('b.ts', 5, 6, 'a.ts', 2, 7),
      pair('a.ts', 3, 8, 'b.ts', 6, 9),
    ];
    const result = summarizeCloneReportPairSymmetry(observations, changed, provenance, 'executed');
    const oracle = new Map<string, Set<number>>();
    for (const file of changed) oracle.set(file.path, new Set());
    for (const item of result.pairs) {
      for (const side of [item.first, item.second]) {
        const lines = oracle.get(side.path);
        if (!lines) continue;
        for (const range of changed.find((file) => file.path === side.path)!.lines) {
          for (
            let line = Math.max(range.start, side.start);
            line <= Math.min(range.end, side.end);
            line++
          )
            lines.add(line);
        }
      }
    }
    expect(result.files.map(({ path, changedLines }) => [path, changedLines])).toEqual(
      [...oracle].sort(([a], [b]) => a.localeCompare(b)).map(([path, lines]) => [path, lines.size]),
    );
  });

  it('keeps equal ranges under different repository-relative paths distinct', () => {
    const result = summarizeCloneReportPairSymmetry(
      [pair('left/a.ts', 1, 2, 'shared.ts', 3, 4), pair('right/a.ts', 1, 2, 'shared.ts', 3, 4)],
      [
        { path: 'left/a.ts', lines: [{ start: 1, end: 1 }] },
        { path: 'right/a.ts', lines: [{ start: 1, end: 1 }] },
      ],
      provenance,
      'executed',
    );
    expect(result.uniquePairCount).toBe(2);
    expect(result.files.map((file) => file.path)).toEqual(['left/a.ts', 'right/a.ts']);
  });

  it('rejects malformed ranges and oversized observation lists', () => {
    expect(() =>
      summarizeCloneReportPairSymmetry(
        [pair('a.ts', 0, 2, 'b.ts', 3, 4)],
        [],
        provenance,
        'executed',
      ),
    ).toThrow('invalid_input');
    expect(() =>
      summarizeCloneReportPairSymmetry(new Array(2001), [], provenance, 'executed'),
    ).toThrow('size_limit');
  });
});
