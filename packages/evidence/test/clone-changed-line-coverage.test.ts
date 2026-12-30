import { describe, expect, it } from 'vitest';
import { correlateCloneBlocks } from '../src/clone-block-evidence.js';
import { summarizeCloneChangedLineCoverage } from '../src/clone-changed-line-coverage.js';

const provenance = { toolName: 'jscpd', toolVersion: '1.0', tier: 0 as const };
const block = (path: string, start: number, end: number) => ({ path, start, end });

describe('clone changed-line coverage', () => {
  it('unions nested, overlapping and reversed duplicate pairs without expanding ranges', () => {
    const changedFiles = [
      { path: 'a.ts', lines: [{ start: 1, end: 199_984 }] },
      { path: 'b.ts', lines: [{ start: 20, end: 35 }] },
    ];
    const pairs = correlateCloneBlocks(
      [
        { first: block('a.ts', 10, 40), second: block('b.ts', 20, 35) },
        { first: block('a.ts', 15, 25), second: block('b.ts', 28, 30) },
        { first: block('b.ts', 20, 35), second: block('a.ts', 10, 40) },
      ],
      changedFiles,
      provenance,
      'executed',
    );

    expect(summarizeCloneChangedLineCoverage(pairs, changedFiles)).toEqual({
      status: 'complete',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '1.0', tier: 0 },
      files: [
        { path: 'a.ts', changedLines: 31 },
        { path: 'b.ts', changedLines: 16 },
      ],
      totalChangedLines: 47,
    });
  });

  it('counts disjoint changed ranges in a block and excludes an unchanged pair partner', () => {
    const changedFiles = [
      {
        path: 'a.ts',
        lines: [
          { start: 11, end: 12 },
          { start: 18, end: 20 },
        ],
      },
    ];
    const pairs = correlateCloneBlocks(
      [{ first: block('a.ts', 10, 20), second: block('unchanged.ts', 30, 40) }],
      changedFiles,
      provenance,
      'executed',
    );
    expect(summarizeCloneChangedLineCoverage(pairs, changedFiles)).toMatchObject({
      status: 'complete',
      files: [{ path: 'a.ts', changedLines: 5 }],
      totalChangedLines: 5,
    });
  });

  it('unions both sides when one file participates on both sides', () => {
    const changedFiles = [{ path: 'same.ts', lines: [{ start: 1, end: 30 }] }];
    const pairs = correlateCloneBlocks(
      [{ first: block('same.ts', 1, 10), second: block('same.ts', 8, 20) }],
      changedFiles,
      provenance,
      'executed',
    );
    expect(summarizeCloneChangedLineCoverage(pairs, changedFiles)).toMatchObject({
      files: [{ path: 'same.ts', changedLines: 20 }],
      totalChangedLines: 20,
    });
  });

  it('returns measured zero for complete inputs and marks missing inputs incomplete', () => {
    const empty = correlateCloneBlocks([], [], provenance, 'executed');
    expect(summarizeCloneChangedLineCoverage(empty, [])).toMatchObject({
      status: 'complete',
      files: [],
      totalChangedLines: 0,
    });
    expect(summarizeCloneChangedLineCoverage(undefined, [])).toEqual({
      status: 'incomplete',
      source: null,
      evidenceLevel: null,
      tool: null,
      files: null,
      totalChangedLines: null,
    });
    expect(summarizeCloneChangedLineCoverage(empty, undefined).status).toBe('incomplete');
  });
});
