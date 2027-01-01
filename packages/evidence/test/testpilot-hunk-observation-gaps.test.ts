import { describe, expect, it } from 'vitest';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';
import { buildTestpilotHunkObservationGaps } from '../src/testpilot-hunk-observation-gaps.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { NormalizationError } from '../src/sarif.js';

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

describe('TestPilot per-hunk observation gaps', () => {
  it('classifies covered lines, explicit misses, absent instrumentation, and omitted files for disjoint reports', () => {
    const changes = [
      {
        path: 'src/a.ts',
        hunks: [
          { id: 'hunk-1', start: 1, end: 4 },
          { id: 'hunk-2', start: 5, end: 6 },
        ],
      },
      {
        path: 'src/b.ts',
        hunks: [{ id: 'hunk-1', start: 1, end: 2 }],
      },
    ];
    const reports = [
      report(
        'test-a',
        'SF:src/a.ts\nDA:1,1\nDA:2,0\nDA:5,0\nDA:6,0\nend_of_record\nSF:src/b.ts\nDA:1,2\nDA:2,0\nend_of_record\n',
      ),
      report('test-b', 'SF:src/a.ts\nDA:3,1\nDA:4,0\nend_of_record\n'),
    ];

    const gaps = buildTestpilotHunkObservationGaps(binding, changes, reports);
    const attribution = buildTestpilotHunkAttribution(binding, changes, reports);

    expect(gaps.binding).toEqual(binding);
    expect(gaps.summary).toEqual({
      changedLines: attribution.summary.changedLines,
      coveredLines: attribution.summary.coveredLines,
      changedFiles: 2,
      hunks: 3,
      tests: 2,
    });

    expect(gaps.files).toEqual([
      {
        path: 'src/a.ts',
        hunks: [
          {
            id: 'hunk-1',
            start: 1,
            end: 4,
            testIds: ['test-a', 'test-b'],
            coveredLines: 2,
            changedLines: 4,
            tests: [
              {
                testId: 'test-a',
                reported: true,
                covered: [{ start: 1, end: 1 }],
                uncovered: [{ start: 2, end: 2 }],
                notInstrumented: [{ start: 3, end: 4 }],
                coveredLines: 1,
                uncoveredLines: 1,
                notInstrumentedLines: 2,
              },
              {
                testId: 'test-b',
                reported: true,
                covered: [{ start: 3, end: 3 }],
                uncovered: [{ start: 4, end: 4 }],
                notInstrumented: [{ start: 1, end: 2 }],
                coveredLines: 1,
                uncoveredLines: 1,
                notInstrumentedLines: 2,
              },
            ],
          },
          {
            id: 'hunk-2',
            start: 5,
            end: 6,
            testIds: [],
            coveredLines: 0,
            changedLines: 2,
            tests: [
              {
                testId: 'test-a',
                reported: true,
                covered: [],
                uncovered: [{ start: 5, end: 6 }],
                notInstrumented: [],
                coveredLines: 0,
                uncoveredLines: 2,
                notInstrumentedLines: 0,
              },
              {
                testId: 'test-b',
                reported: true,
                covered: [],
                uncovered: [],
                notInstrumented: [{ start: 5, end: 6 }],
                coveredLines: 0,
                uncoveredLines: 0,
                notInstrumentedLines: 2,
              },
            ],
          },
        ],
      },
      {
        path: 'src/b.ts',
        hunks: [
          {
            id: 'hunk-1',
            start: 1,
            end: 2,
            testIds: ['test-a'],
            coveredLines: 1,
            changedLines: 2,
            tests: [
              {
                testId: 'test-a',
                reported: true,
                covered: [{ start: 1, end: 1 }],
                uncovered: [{ start: 2, end: 2 }],
                notInstrumented: [],
                coveredLines: 1,
                uncoveredLines: 1,
                notInstrumentedLines: 0,
              },
              {
                testId: 'test-b',
                reported: false,
                covered: [],
                uncovered: [],
                notInstrumented: [],
                coveredLines: 0,
                uncoveredLines: 0,
                notInstrumentedLines: 0,
              },
            ],
          },
        ],
      },
    ]);
  });

  it('distinguishes an omitted file from a reported file with zero hits', () => {
    const changes = [{ path: 'src/target.ts', hunks: [{ id: 'h1', start: 10, end: 12 }] }];
    const reports = [
      report('test-omitted', 'SF:src/other.ts\nDA:1,1\nend_of_record\n'),
      report('test-zero', 'SF:src/target.ts\nDA:10,0\nDA:11,0\nDA:12,0\nend_of_record\n'),
    ];

    const gaps = buildTestpilotHunkObservationGaps(binding, changes, reports);

    expect(gaps.files[0]?.hunks[0]?.tests).toEqual([
      {
        testId: 'test-omitted',
        reported: false,
        covered: [],
        uncovered: [],
        notInstrumented: [],
        coveredLines: 0,
        uncoveredLines: 0,
        notInstrumentedLines: 0,
      },
      {
        testId: 'test-zero',
        reported: true,
        covered: [],
        uncovered: [{ start: 10, end: 12 }],
        notInstrumented: [],
        coveredLines: 0,
        uncoveredLines: 3,
        notInstrumentedLines: 0,
      },
    ]);
  });

  it('merges adjacent covered spans within a hunk, preserves adjacent hunk boundaries, and matches union totals', () => {
    const changes = [
      {
        path: 'src/a.ts',
        hunks: [
          { id: 'hunk-a', start: 1, end: 3 },
          { id: 'hunk-b', start: 4, end: 6 },
        ],
      },
    ];
    const reports = [
      report(
        'test-one',
        'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,1\nDA:6,1\nend_of_record\n',
      ),
      report('test-two', 'SF:src/a.ts\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,0\nDA:6,0\nend_of_record\n'),
    ];

    const gaps = buildTestpilotHunkObservationGaps(binding, changes, reports);
    const attribution = buildTestpilotHunkAttribution(binding, changes, reports);

    expect(gaps.summary.changedLines).toBe(attribution.summary.changedLines);
    expect(gaps.summary.coveredLines).toBe(attribution.summary.coveredLines);
    expect(
      gaps.files[0]?.hunks.map(({ id, start, end, testIds, coveredLines, changedLines }) => ({
        id,
        start,
        end,
        testIds,
        coveredLines,
        changedLines,
      })),
    ).toEqual(attribution.files[0]?.hunks);

    // test-one covered 1..3 continuously even though test-two joins at line 2.
    expect(gaps.files[0]?.hunks[0]?.tests[0]).toEqual({
      testId: 'test-one',
      reported: true,
      covered: [{ start: 1, end: 3 }],
      uncovered: [],
      notInstrumented: [],
      coveredLines: 3,
      uncoveredLines: 0,
      notInstrumentedLines: 0,
    });
    expect(gaps.files[0]?.hunks[1]?.tests[0]).toEqual({
      testId: 'test-one',
      reported: true,
      covered: [{ start: 4, end: 6 }],
      uncovered: [],
      notInstrumented: [],
      coveredLines: 3,
      uncoveredLines: 0,
      notInstrumentedLines: 0,
    });
    expect(gaps.files[0]?.hunks[1]?.tests[1]).toEqual({
      testId: 'test-two',
      reported: true,
      covered: [{ start: 4, end: 4 }],
      uncovered: [{ start: 5, end: 6 }],
      notInstrumented: [],
      coveredLines: 1,
      uncoveredLines: 2,
      notInstrumentedLines: 0,
    });
  });

  it('handles empty reports without synthesizing zero-hit misses', () => {
    const changes = [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 2, end: 4 }] }];
    const gaps = buildTestpilotHunkObservationGaps(binding, changes, []);

    expect(gaps).toEqual({
      binding,
      summary: { changedLines: 3, coveredLines: 0, changedFiles: 1, hunks: 1, tests: 0 },
      files: [
        {
          path: 'src/a.ts',
          hunks: [
            {
              id: 'h1',
              start: 2,
              end: 4,
              testIds: [],
              coveredLines: 0,
              changedLines: 3,
              tests: [],
            },
          ],
        },
      ],
    });
  });

  it('rejects duplicate hunk IDs within a file, overlapping hunks, and mismatched heads', () => {
    expect(() =>
      buildTestpilotHunkObservationGaps(
        binding,
        [
          {
            path: 'a.ts',
            hunks: [
              { id: 'dup', start: 1, end: 2 },
              { id: 'dup', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      buildTestpilotHunkObservationGaps(
        binding,
        [
          {
            path: 'a.ts',
            hunks: [
              { id: 'first', start: 1, end: 3 },
              { id: 'second', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow('invalid_changed_lines');

    const stale: TestCoverageReport = {
      ...report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    expect(() =>
      buildTestpilotHunkObservationGaps(
        binding,
        [{ path: 'a.ts', hunks: [{ id: 'h', start: 1, end: 1 }] }],
        [stale],
      ),
    ).toThrow(TestpilotBindingMismatchError);
  });

  it('reuses work limits for oversized spans', () => {
    expect(() =>
      buildTestpilotHunkObservationGaps(
        binding,
        [{ path: 'a.ts', hunks: [{ id: 'big', start: 1, end: 200_000 }] }],
        Array.from({ length: 6 }, (_, index) =>
          report(`test-${index}`, 'SF:a.ts\nDA:1,1\nend_of_record\n'),
        ),
      ),
    ).toThrow('size_limit');
  });
});
