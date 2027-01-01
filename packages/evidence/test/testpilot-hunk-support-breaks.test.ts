import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { buildTestpilotHunkSupportBreaks } from '../src/testpilot-hunk-support-breaks.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const report = (testId: string, content: string): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});

describe('TestPilot hunk support breaks', () => {
  it('records a handoff when adjacent covered ranges inside one hunk share no test', () => {
    const result = buildTestpilotHunkSupportBreaks(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'hunk-1', start: 1, end: 4 }] }],
      [
        report('test-b', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\n'),
        report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      ],
    );

    expect(result).toEqual({
      binding,
      summary: { changedLines: 4, coveredLines: 4, breakCount: 1 },
      breaks: [
        {
          path: 'src/a.ts',
          hunkId: 'hunk-1',
          leftEndLine: 2,
          rightStartLine: 3,
          leftTestIds: ['test-a'],
          rightTestIds: ['test-b'],
        },
      ],
    });
  });

  it('ignores adjacent covered ranges that share at least one common test', () => {
    const result = buildTestpilotHunkSupportBreaks(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'hunk-1', start: 1, end: 4 }] }],
      [
        report('shared', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n'),
        report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
        report('test-b', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\n'),
      ],
    );

    expect(result.summary).toEqual({ changedLines: 4, coveredLines: 4, breakCount: 0 });
    expect(result.breaks).toEqual([]);
  });

  it('does not bridge an uninstrumented line or an explicit uncovered line', () => {
    const uninstrumented = buildTestpilotHunkSupportBreaks(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'hunk-1', start: 1, end: 5 }] }],
      [
        report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
        report('test-b', 'SF:src/a.ts\nDA:4,1\nDA:5,1\nend_of_record\n'),
      ],
    );
    expect(uninstrumented.summary).toEqual({ changedLines: 5, coveredLines: 4, breakCount: 0 });
    expect(uninstrumented.breaks).toEqual([]);

    const uncovered = buildTestpilotHunkSupportBreaks(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'hunk-1', start: 1, end: 5 }] }],
      [
        report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n'),
        report('test-b', 'SF:src/a.ts\nDA:3,0\nDA:4,1\nDA:5,1\nend_of_record\n'),
      ],
    );
    expect(uncovered.summary).toEqual({ changedLines: 5, coveredLines: 4, breakCount: 0 });
    expect(uncovered.breaks).toEqual([]);
  });

  it('records consecutive handoffs inside a single hunk in line order', () => {
    const result = buildTestpilotHunkSupportBreaks(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'hunk-1', start: 1, end: 6 }] }],
      [
        report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
        report('test-b', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\n'),
        report('test-c', 'SF:src/a.ts\nDA:5,1\nDA:6,1\nend_of_record\n'),
      ],
    );

    expect(result.summary).toEqual({ changedLines: 6, coveredLines: 6, breakCount: 2 });
    expect(result.breaks).toEqual([
      {
        path: 'src/a.ts',
        hunkId: 'hunk-1',
        leftEndLine: 2,
        rightStartLine: 3,
        leftTestIds: ['test-a'],
        rightTestIds: ['test-b'],
      },
      {
        path: 'src/a.ts',
        hunkId: 'hunk-1',
        leftEndLine: 4,
        rightStartLine: 5,
        leftTestIds: ['test-b'],
        rightTestIds: ['test-c'],
      },
    ]);
  });

  it('produces identical ordered output when reports, files, and hunks are reordered', () => {
    const rA = report('z-left', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const rB = report('a-left', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const rC = report('m-right', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\n');
    const rD = report('b-right', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\n');

    const first = buildTestpilotHunkSupportBreaks(
      binding,
      [
        {
          path: 'src/a.ts',
          hunks: [
            { id: 'hunk-1', start: 1, end: 4 },
            { id: 'hunk-2', start: 10, end: 11 },
          ],
        },
        { path: 'src/b.ts', hunks: [{ id: 'hunk-1', start: 1, end: 2 }] },
      ],
      [rA, rB, rC, rD],
    );

    const second = buildTestpilotHunkSupportBreaks(
      binding,
      [
        { path: 'src/b.ts', hunks: [{ id: 'hunk-1', start: 1, end: 2 }] },
        {
          path: 'src/a.ts',
          hunks: [
            { id: 'hunk-2', start: 10, end: 11 },
            { id: 'hunk-1', start: 1, end: 4 },
          ],
        },
      ],
      [rD, rC, rB, rA],
    );

    expect(first).toEqual(second);
    expect(first.breaks).toEqual([
      {
        path: 'src/a.ts',
        hunkId: 'hunk-1',
        leftEndLine: 2,
        rightStartLine: 3,
        leftTestIds: ['a-left', 'z-left'],
        rightTestIds: ['b-right', 'm-right'],
      },
    ]);
  });

  it('never bridges separate hunks or separate files', () => {
    const result = buildTestpilotHunkSupportBreaks(
      binding,
      [
        {
          path: 'src/a.ts',
          hunks: [
            { id: 'hunk-a', start: 1, end: 2 },
            { id: 'hunk-b', start: 3, end: 4 },
          ],
        },
        {
          path: 'src/b.ts',
          hunks: [{ id: 'hunk-a', start: 5, end: 6 }],
        },
      ],
      [
        report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
        report(
          'test-b',
          'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\nSF:src/b.ts\nDA:5,1\nDA:6,1\nend_of_record\n',
        ),
      ],
    );

    expect(result.summary).toEqual({ changedLines: 6, coveredLines: 6, breakCount: 0 });
    expect(result.breaks).toEqual([]);
  });

  it('rejects reports bound to a mismatched head', () => {
    const stale: TestCoverageReport = {
      ...report('test-a', 'SF:src/a.ts\nDA:1,1\nend_of_record\n'),
      binding: { ...binding, head: 'b'.repeat(40) },
    };

    expect(() =>
      buildTestpilotHunkSupportBreaks(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'hunk-1', start: 1, end: 2 }] }],
        [stale],
      ),
    ).toThrow(TestpilotBindingMismatchError);
  });

  it('validates hunk inventory shape and rejects sparse arrays, duplicate IDs, and overlaps', () => {
    const sparseFiles = new Array<{
      path: string;
      hunks: { id: string; start: number; end: number }[];
    }>(1);
    const sparseHunks = new Array<{ id: string; start: number; end: number }>(1);

    expect(() => buildTestpilotHunkSupportBreaks(binding, sparseFiles, [])).toThrow(
      'invalid_changed_lines',
    );
    expect(() =>
      buildTestpilotHunkSupportBreaks(binding, [{ path: 'src/a.ts', hunks: sparseHunks }], []),
    ).toThrow('invalid_changed_lines');
    expect(() =>
      buildTestpilotHunkSupportBreaks(
        binding,
        [
          {
            path: 'src/a.ts',
            hunks: [
              { id: 'dup', start: 1, end: 2 },
              { id: 'dup', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow('invalid_changed_lines');
    expect(() =>
      buildTestpilotHunkSupportBreaks(
        binding,
        [
          {
            path: 'src/a.ts',
            hunks: [
              { id: 'first', start: 1, end: 3 },
              { id: 'second', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow('invalid_changed_lines');
  });

  it('handles empty reports and enforces bounded work limits on large ranges', () => {
    const empty = buildTestpilotHunkSupportBreaks(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'hunk-1', start: 1, end: 4 }] }],
      [],
    );
    expect(empty).toEqual({
      binding,
      summary: { changedLines: 4, coveredLines: 0, breakCount: 0 },
      breaks: [],
    });

    expect(() =>
      buildTestpilotHunkSupportBreaks(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'huge', start: 1, end: 200_000 }] }],
        [
          report('test-a', 'SF:src/a.ts\nDA:1,1\nend_of_record\n'),
          report('test-b', 'SF:src/a.ts\nDA:2,1\nend_of_record\n'),
          report('test-c', 'SF:src/a.ts\nDA:3,1\nend_of_record\n'),
          report('test-d', 'SF:src/a.ts\nDA:4,1\nend_of_record\n'),
          report('test-e', 'SF:src/a.ts\nDA:5,1\nend_of_record\n'),
          report('test-f', 'SF:src/a.ts\nDA:6,1\nend_of_record\n'),
        ],
      ),
    ).toThrow('size_limit');
  });
});
