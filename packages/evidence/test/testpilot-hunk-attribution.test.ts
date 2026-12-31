import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';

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

describe('TestPilot per-hunk attribution', () => {
  it('preserves adjacent hunk boundaries even when the mapper merges their coverage interval', () => {
    const changes = [
      {
        path: 'src/a.ts',
        hunks: [
          { id: 'hunk-a', start: 1, end: 2 },
          { id: 'hunk-b', start: 3, end: 4 },
        ],
      },
    ];
    const result = buildTestpilotHunkAttribution(binding, changes, [
      report('test-one', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n'),
      report('test-two', 'SF:src/a.ts\nDA:2,1\nDA:3,1\nend_of_record\n'),
    ]);

    expect(result.summary).toEqual({ changedLines: 4, coveredLines: 4 });
    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        hunks: [
          {
            id: 'hunk-a',
            start: 1,
            end: 2,
            testIds: ['test-one', 'test-two'],
            coveredLines: 2,
            changedLines: 2,
          },
          {
            id: 'hunk-b',
            start: 3,
            end: 4,
            testIds: ['test-one', 'test-two'],
            coveredLines: 2,
            changedLines: 2,
          },
        ],
      },
    ]);
  });

  it('scopes same line numbers to their files, deduplicates overlapping test hits, and keeps empty hunks', () => {
    const changes = [
      {
        path: 'a.ts',
        hunks: [
          { id: 'a', start: 1, end: 3 },
          { id: 'no-hit', start: 8, end: 9 },
        ],
      },
      { path: 'b.ts', hunks: [{ id: 'b', start: 1, end: 3 }] },
    ];
    const result = buildTestpilotHunkAttribution(binding, changes, [
      report('test-a', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n'),
      report(
        'test-b',
        'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:b.ts\nDA:2,1\nDA:3,1\nend_of_record\n',
      ),
    ]);
    expect(result.files).toEqual([
      {
        path: 'a.ts',
        hunks: [
          {
            id: 'a',
            start: 1,
            end: 3,
            testIds: ['test-a', 'test-b'],
            coveredLines: 3,
            changedLines: 3,
          },
          { id: 'no-hit', start: 8, end: 9, testIds: [], coveredLines: 0, changedLines: 2 },
        ],
      },
      {
        path: 'b.ts',
        hunks: [
          {
            id: 'b',
            start: 1,
            end: 3,
            testIds: ['test-a', 'test-b'],
            coveredLines: 3,
            changedLines: 3,
          },
        ],
      },
    ]);
    expect(result.summary).toEqual({ changedLines: 8, coveredLines: 6 });
  });

  it('accepts zero reports and reconciles hunk totals with the line mapper', () => {
    const result = buildTestpilotHunkAttribution(
      binding,
      [{ path: 'a.ts', hunks: [{ id: 'h', start: 2, end: 4 }] }],
      [],
    );
    expect(result).toEqual({
      binding,
      summary: { changedLines: 3, coveredLines: 0 },
      files: [
        {
          path: 'a.ts',
          hunks: [{ id: 'h', start: 2, end: 4, testIds: [], coveredLines: 0, changedLines: 3 }],
        },
      ],
    });
  });

  it('rejects duplicate identities within a file and overlapping hunks', () => {
    expect(() =>
      buildTestpilotHunkAttribution(
        binding,
        [
          {
            path: 'a.ts',
            hunks: [
              { id: 'same', start: 1, end: 2 },
              { id: 'same', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow('invalid_changed_lines');
    expect(() =>
      buildTestpilotHunkAttribution(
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
  });

  it('rejects reports bound to another head through the mapper', () => {
    const stale: TestCoverageReport = {
      ...report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    expect(() =>
      buildTestpilotHunkAttribution(
        binding,
        [{ path: 'a.ts', hunks: [{ id: 'h', start: 1, end: 1 }] }],
        [stale],
      ),
    ).toThrow(TestpilotBindingMismatchError);
  });
});
