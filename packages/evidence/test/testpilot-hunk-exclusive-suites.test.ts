import { describe, expect, it } from 'vitest';
import {
  buildTestpilotHunkExclusiveSuites,
  HUNK_EXCLUSIVE_SUITES_MAX_ASSOCIATIONS,
  type TestpilotTestSuiteAssignment,
} from '../src/testpilot-hunk-exclusive-suites.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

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

describe('TestPilot hunk exclusive suites', () => {
  it('treats overlapping lines covered by two tests in one suite as exclusive and counts overlaps once', () => {
    const result = buildTestpilotHunkExclusiveSuites(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 4 }] }],
      [
        report('unit-1', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nend_of_record\n'),
        report('unit-2', 'SF:src/a.ts\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n'),
      ],
      [
        { testId: 'unit-1', suiteId: 'suite-unit' },
        { testId: 'unit-2', suiteId: 'suite-unit' },
      ],
    );

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.executionClaimed).toBe(false);
    expect(result.summary).toEqual({
      changedLines: 4,
      coveredLines: 4,
      exclusiveLines: 4,
      sharedLines: 0,
      unobservedLines: 0,
    });
    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        hunks: [
          {
            id: 'h1',
            start: 1,
            end: 4,
            changedLines: 4,
            coveredLines: 4,
            exclusiveLines: 4,
            sharedLines: 0,
            unobservedLines: 0,
            exclusiveRanges: [{ start: 1, end: 4, suiteId: 'suite-unit' }],
            sharedRanges: [],
          },
        ],
      },
    ]);
  });

  it('splits exclusive ranges when a second suite shares only a middle interval', () => {
    const result = buildTestpilotHunkExclusiveSuites(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 6 }] }],
      [
        report(
          'unit-1',
          'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,1\nDA:6,1\nend_of_record\n',
        ),
        report('int-1', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\n'),
      ],
      [
        { testId: 'unit-1', suiteId: 'suite-unit' },
        { testId: 'int-1', suiteId: 'suite-integration' },
      ],
    );

    expect(result.summary).toEqual({
      changedLines: 6,
      coveredLines: 6,
      exclusiveLines: 4,
      sharedLines: 2,
      unobservedLines: 0,
    });
    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        hunks: [
          {
            id: 'h1',
            start: 1,
            end: 6,
            changedLines: 6,
            coveredLines: 6,
            exclusiveLines: 4,
            sharedLines: 2,
            unobservedLines: 0,
            exclusiveRanges: [
              { start: 1, end: 2, suiteId: 'suite-unit' },
              { start: 5, end: 6, suiteId: 'suite-unit' },
            ],
            sharedRanges: [{ start: 3, end: 4, suiteIds: ['suite-integration', 'suite-unit'] }],
          },
        ],
      },
    ]);
  });

  it('preserves adjacent hunk boundaries even when coverage spans across them', () => {
    const result = buildTestpilotHunkExclusiveSuites(
      binding,
      [
        {
          path: 'src/a.ts',
          hunks: [
            { id: 'hunk-a', start: 1, end: 2 },
            { id: 'hunk-b', start: 3, end: 4 },
          ],
        },
      ],
      [
        report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n'),
        report('test-b', 'SF:src/a.ts\nDA:2,1\nDA:3,1\nend_of_record\n'),
      ],
      [
        { testId: 'test-a', suiteId: 'suite-a' },
        { testId: 'test-b', suiteId: 'suite-b' },
      ],
    );

    expect(result.summary).toEqual({
      changedLines: 4,
      coveredLines: 4,
      exclusiveLines: 2,
      sharedLines: 2,
      unobservedLines: 0,
    });
    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        hunks: [
          {
            id: 'hunk-a',
            start: 1,
            end: 2,
            changedLines: 2,
            coveredLines: 2,
            exclusiveLines: 1,
            sharedLines: 1,
            unobservedLines: 0,
            exclusiveRanges: [{ start: 1, end: 1, suiteId: 'suite-a' }],
            sharedRanges: [{ start: 2, end: 2, suiteIds: ['suite-a', 'suite-b'] }],
          },
          {
            id: 'hunk-b',
            start: 3,
            end: 4,
            changedLines: 2,
            coveredLines: 2,
            exclusiveLines: 1,
            sharedLines: 1,
            unobservedLines: 0,
            exclusiveRanges: [{ start: 4, end: 4, suiteId: 'suite-a' }],
            sharedRanges: [{ start: 3, end: 3, suiteIds: ['suite-a', 'suite-b'] }],
          },
        ],
      },
    ]);
  });

  it('keeps repeated paths across suites scoped to each file and reports completely unobserved lines', () => {
    const result = buildTestpilotHunkExclusiveSuites(
      binding,
      [
        {
          path: 'src/b.ts',
          hunks: [
            { id: 'same-id', start: 1, end: 3 },
            { id: 'unobserved', start: 10, end: 12 },
          ],
        },
        { path: 'src/a.ts', hunks: [{ id: 'same-id', start: 1, end: 3 }] },
      ],
      [
        report(
          'test-a',
          'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\nSF:src/b.ts\nDA:1,1\nend_of_record\n',
        ),
        report(
          'test-b',
          'SF:src/a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:src/b.ts\nDA:3,1\nend_of_record\n',
        ),
      ],
      [
        { testId: 'test-a', suiteId: 'suite-a' },
        { testId: 'test-b', suiteId: 'suite-b' },
      ],
    );

    expect(result.summary).toEqual({
      changedLines: 9,
      coveredLines: 5,
      exclusiveLines: 4,
      sharedLines: 1,
      unobservedLines: 4,
    });
    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        hunks: [
          {
            id: 'same-id',
            start: 1,
            end: 3,
            changedLines: 3,
            coveredLines: 3,
            exclusiveLines: 2,
            sharedLines: 1,
            unobservedLines: 0,
            exclusiveRanges: [
              { start: 1, end: 1, suiteId: 'suite-a' },
              { start: 3, end: 3, suiteId: 'suite-b' },
            ],
            sharedRanges: [{ start: 2, end: 2, suiteIds: ['suite-a', 'suite-b'] }],
          },
        ],
      },
      {
        path: 'src/b.ts',
        hunks: [
          {
            id: 'same-id',
            start: 1,
            end: 3,
            changedLines: 3,
            coveredLines: 2,
            exclusiveLines: 2,
            sharedLines: 0,
            unobservedLines: 1,
            exclusiveRanges: [
              { start: 1, end: 1, suiteId: 'suite-a' },
              { start: 3, end: 3, suiteId: 'suite-b' },
            ],
            sharedRanges: [],
          },
          {
            id: 'unobserved',
            start: 10,
            end: 12,
            changedLines: 3,
            coveredLines: 0,
            exclusiveLines: 0,
            sharedLines: 0,
            unobservedLines: 3,
            exclusiveRanges: [],
            sharedRanges: [],
          },
        ],
      },
    ]);
  });

  it('reports all lines as unobserved when no coverage reports are supplied', () => {
    const result = buildTestpilotHunkExclusiveSuites(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 2, end: 4 }] }],
      [],
      [],
    );

    expect(result).toEqual({
      binding,
      evidenceLevel: 'model_inferred',
      executionClaimed: false,
      summary: {
        changedLines: 3,
        coveredLines: 0,
        exclusiveLines: 0,
        sharedLines: 0,
        unobservedLines: 3,
      },
      files: [
        {
          path: 'src/a.ts',
          hunks: [
            {
              id: 'h1',
              start: 2,
              end: 4,
              changedLines: 3,
              coveredLines: 0,
              exclusiveLines: 0,
              sharedLines: 0,
              unobservedLines: 3,
              exclusiveRanges: [],
              sharedRanges: [],
            },
          ],
        },
      ],
    });
  });

  it('rejects missing or conflicting test-to-suite assignments', () => {
    const files = [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 2 }] }];
    const reports = [
      report('test-a', 'SF:src/a.ts\nDA:1,1\nend_of_record\n'),
      report('test-b', 'SF:src/a.ts\nDA:2,1\nend_of_record\n'),
    ];

    // Missing assignment for test-b
    expect(() =>
      buildTestpilotHunkExclusiveSuites(binding, files, reports, [
        { testId: 'test-a', suiteId: 'suite-a' },
      ]),
    ).toThrow('invalid_input');

    // Conflicting assignment for test-a
    expect(() =>
      buildTestpilotHunkExclusiveSuites(binding, files, reports, [
        { testId: 'test-a', suiteId: 'suite-a' },
        { testId: 'test-a', suiteId: 'suite-b' },
        { testId: 'test-b', suiteId: 'suite-b' },
      ]),
    ).toThrow('invalid_input');

    // Duplicate assignment for test-a
    expect(() =>
      buildTestpilotHunkExclusiveSuites(binding, files, reports, [
        { testId: 'test-a', suiteId: 'suite-a' },
        { testId: 'test-a', suiteId: 'suite-a' },
        { testId: 'test-b', suiteId: 'suite-b' },
      ]),
    ).toThrow('invalid_input');

    // Sparse assignment array
    const sparse = new Array<TestpilotTestSuiteAssignment>(1);
    expect(() => buildTestpilotHunkExclusiveSuites(binding, files, [], sparse)).toThrow(
      'invalid_input',
    );
  });

  it('rejects mismatched heads and oversized associations', () => {
    const stale: TestCoverageReport = {
      ...report('test-a', 'SF:src/a.ts\nDA:1,1\nend_of_record\n'),
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    expect(() =>
      buildTestpilotHunkExclusiveSuites(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 1 }] }],
        [stale],
        [{ testId: 'test-a', suiteId: 'suite-a' }],
      ),
    ).toThrow(TestpilotBindingMismatchError);

    const oversized = new Array<TestpilotTestSuiteAssignment>(
      HUNK_EXCLUSIVE_SUITES_MAX_ASSOCIATIONS + 1,
    ).fill({ testId: 'test-a', suiteId: 'suite-a' });
    expect(() =>
      buildTestpilotHunkExclusiveSuites(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 1 }] }],
        [],
        oversized,
      ),
    ).toThrow('size_limit');
  });

  it('rejects duplicate hunk IDs within a file and overlapping hunks', () => {
    expect(() =>
      buildTestpilotHunkExclusiveSuites(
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
        [],
      ),
    ).toThrow('invalid_changed_lines');

    expect(() =>
      buildTestpilotHunkExclusiveSuites(
        binding,
        [
          {
            path: 'src/a.ts',
            hunks: [
              { id: 'h1', start: 1, end: 3 },
              { id: 'h2', start: 3, end: 4 },
            ],
          },
        ],
        [],
        [],
      ),
    ).toThrow('invalid_changed_lines');
  });

  it('reads changing getters on reports and assignments once before validation', () => {
    let testIdReads = 0;
    let suiteIdReads = 0;
    const assignment: TestpilotTestSuiteAssignment = {
      get testId() {
        testIdReads++;
        return testIdReads === 1 ? 'test-a' : 'tampered';
      },
      get suiteId() {
        suiteIdReads++;
        return suiteIdReads === 1 ? 'suite-a' : 'suite-other';
      },
    };
    const result = buildTestpilotHunkExclusiveSuites(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 2 }] }],
      [report('test-a', 'SF:src/a.ts\nDA:1,1\nend_of_record\n')],
      [assignment],
    );

    expect({ testIdReads, suiteIdReads }).toEqual({ testIdReads: 1, suiteIdReads: 1 });
    expect(result.files[0]?.hunks[0]?.exclusiveRanges).toEqual([
      { start: 1, end: 1, suiteId: 'suite-a' },
    ]);
  });
});
