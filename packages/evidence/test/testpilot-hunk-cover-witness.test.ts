import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';
import { buildTestpilotHunkCoverWitness } from '../src/testpilot-hunk-cover-witness.js';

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
const file = (path: string, hunks: { id: string; start: number; end: number }[]) => ({
  path,
  hunks,
});

describe('TestPilot hunk cover witnesses', () => {
  it('greedily selects complementary tests, keeps the uncovered gap, and reconciles attribution totals', () => {
    const changes = [file('a.ts', [{ id: 'h', start: 1, end: 6 }])];
    const reports = [
      report('a-left', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      report('b-right', 'SF:a.ts\nDA:5,1\nDA:6,1\nend_of_record\n'),
      report('c-single', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
    ];
    const result = buildTestpilotHunkCoverWitness(binding, changes, reports);
    expect(result.files[0]?.hunks[0]).toEqual({
      id: 'h',
      start: 1,
      end: 6,
      selectedTestIds: ['a-left', 'b-right'],
      uncovered: [{ start: 3, end: 4 }],
      coveredLines: 4,
      changedLines: 6,
      fullyCovered: false,
    });
    expect(result.summary).toEqual(
      buildTestpilotHunkAttribution(binding, changes, reports).summary,
    );
  });

  it('uses stable ID tie breaks when candidates add the same number of lines', () => {
    const result = buildTestpilotHunkCoverWitness(
      binding,
      [file('a.ts', [{ id: 'h', start: 1, end: 4 }])],
      [
        report('z-test', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
        report('a-test', 'SF:a.ts\nDA:3,1\nDA:4,1\nend_of_record\n'),
      ],
    );
    expect(result.files[0]?.hunks[0]?.selectedTestIds).toEqual(['a-test', 'z-test']);
    expect(result.files[0]?.hunks[0]?.fullyCovered).toBe(true);
    expect(result.files[0]?.hunks[0]?.uncovered).toEqual([]);
  });

  it('does not select a redundant test after another test fully covers the hunk', () => {
    const result = buildTestpilotHunkCoverWitness(
      binding,
      [file('a.ts', [{ id: 'h', start: 1, end: 2 }])],
      [
        report('a-test', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
        report('z-superset', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      ],
    );
    expect(result.files[0]?.hunks[0]?.selectedTestIds).toEqual(['a-test']);
  });

  it('breaks equal-gain ties by ID and preserves adjacent hunks and repeated IDs across files', () => {
    const result = buildTestpilotHunkCoverWitness(
      binding,
      [
        file('a.ts', [
          { id: 'repeat', start: 1, end: 2 },
          { id: 'next', start: 3, end: 4 },
        ]),
        file('b.ts', [{ id: 'repeat', start: 1, end: 2 }]),
      ],
      [
        report(
          'test-b',
          'SF:a.ts\nDA:1,1\nDA:3,1\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n',
        ),
        report(
          'test-a',
          'SF:a.ts\nDA:2,1\nDA:4,1\nend_of_record\nSF:b.ts\nDA:2,1\nend_of_record\n',
        ),
      ],
    );
    expect(result.files.map(({ path, hunks }) => [path, hunks.map((hunk) => hunk.id)])).toEqual([
      ['a.ts', ['repeat', 'next']],
      ['b.ts', ['repeat']],
    ]);
    expect(result.files[0]?.hunks.map((hunk) => hunk.selectedTestIds)).toEqual([
      ['test-a', 'test-b'],
      ['test-a', 'test-b'],
    ]);
  });

  it('reports a wholly uncovered hunk when no test covers it', () => {
    const result = buildTestpilotHunkCoverWitness(
      binding,
      [file('a.ts', [{ id: 'h', start: 7, end: 9 }])],
      [],
    );
    expect(result.files[0]?.hunks[0]).toEqual({
      id: 'h',
      start: 7,
      end: 9,
      selectedTestIds: [],
      uncovered: [{ start: 7, end: 9 }],
      coveredLines: 0,
      changedLines: 3,
      fullyCovered: false,
    });
  });

  it('rejects a report bound to a different head', () => {
    const stale = {
      ...report('test', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    expect(() =>
      buildTestpilotHunkCoverWitness(
        binding,
        [file('a.ts', [{ id: 'h', start: 1, end: 1 }])],
        [stale],
      ),
    ).toThrow(TestpilotBindingMismatchError);
  });
});
