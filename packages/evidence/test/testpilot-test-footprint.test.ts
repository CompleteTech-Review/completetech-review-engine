import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { buildTestpilotTestFootprint } from '../src/testpilot-test-footprint.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const report = (
  testId: string,
  content: string,
  format: TestCoverageReport['format'] = 'lcov',
): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format,
  provenance,
  bytes: Buffer.from(content),
});

describe('per-test changed-code footprint', () => {
  it('merges overlapping adjacent spans per test and stays invariant to report order', () => {
    const changes = [
      { path: 'a.ts', lines: [{ start: 1, end: 4 }] },
      { path: 'b.ts', lines: [{ start: 1, end: 1 }] },
      { path: 'missing.ts', lines: [{ start: 1, end: 1 }] },
    ];
    const first = report('test-a', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n');
    const second = report(
      'test-b',
      'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n',
    );

    const forward = buildTestpilotTestFootprint(binding, changes, [first, second]);
    const reversed = buildTestpilotTestFootprint(binding, changes, [second, first]);
    expect(reversed).toEqual(forward);

    expect(forward.binding).toEqual(binding);
    expect(forward.summary).toEqual({
      changedLines: 6,
      coveredLines: 4,
      changedFiles: 3,
      tests: 2,
    });
    expect(forward.tests).toEqual([
      {
        testId: 'test-a',
        coveredLines: 2,
        files: [
          {
            path: 'a.ts',
            reported: true,
            covered: [{ start: 1, end: 2 }],
            uncovered: [{ start: 3, end: 3 }],
            notInstrumented: [{ start: 4, end: 4 }],
          },
          {
            path: 'b.ts',
            reported: false,
            covered: [],
            uncovered: [],
            notInstrumented: [],
          },
          {
            path: 'missing.ts',
            reported: false,
            covered: [],
            uncovered: [],
            notInstrumented: [],
          },
        ],
      },
      {
        testId: 'test-b',
        coveredLines: 3,
        files: [
          {
            path: 'a.ts',
            reported: true,
            covered: [{ start: 2, end: 3 }],
            uncovered: [],
            notInstrumented: [
              { start: 1, end: 1 },
              { start: 4, end: 4 },
            ],
          },
          {
            path: 'b.ts',
            reported: true,
            covered: [{ start: 1, end: 1 }],
            uncovered: [],
            notInstrumented: [],
          },
          {
            path: 'missing.ts',
            reported: false,
            covered: [],
            uncovered: [],
            notInstrumented: [],
          },
        ],
      },
    ]);
  });

  it('never merges ranges across two files sharing the same line numbers', () => {
    const changes = [
      { path: 'alpha.ts', lines: [{ start: 1, end: 3 }] },
      { path: 'beta.ts', lines: [{ start: 1, end: 3 }] },
    ];
    const onlyAlpha = report('test-a', 'SF:alpha.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const both = report(
      'test-b',
      'SF:alpha.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:beta.ts\nDA:1,1\nDA:3,1\nend_of_record\n',
    );

    const result = buildTestpilotTestFootprint(binding, changes, [both, onlyAlpha]);
    expect(result.summary).toEqual({
      changedLines: 6,
      coveredLines: 5,
      changedFiles: 2,
      tests: 2,
    });
    expect(result.tests[0]).toEqual({
      testId: 'test-a',
      coveredLines: 2,
      files: [
        {
          path: 'alpha.ts',
          reported: true,
          covered: [{ start: 1, end: 2 }],
          uncovered: [],
          notInstrumented: [{ start: 3, end: 3 }],
        },
        {
          path: 'beta.ts',
          reported: false,
          covered: [],
          uncovered: [],
          notInstrumented: [],
        },
      ],
    });
    expect(result.tests[1]).toEqual({
      testId: 'test-b',
      coveredLines: 4,
      files: [
        {
          path: 'alpha.ts',
          reported: true,
          covered: [{ start: 2, end: 3 }],
          uncovered: [],
          notInstrumented: [{ start: 1, end: 1 }],
        },
        {
          path: 'beta.ts',
          reported: true,
          covered: [
            { start: 1, end: 1 },
            { start: 3, end: 3 },
          ],
          uncovered: [],
          notInstrumented: [{ start: 2, end: 2 }],
        },
      ],
    });
  });

  it('produces identical footprints for sparse LCOV and equivalent Cobertura', () => {
    const changes = [{ path: 'src/calc.ts', lines: [{ start: 1, end: 6 }] }];
    const lcov = report(
      'test-calc',
      'SF:src/calc.ts\nDA:1,1\nDA:2,1\nDA:4,0\nDA:6,2\nend_of_record\n',
      'lcov',
    );
    const cobertura = report(
      'test-calc',
      [
        '<coverage><packages><package><classes>',
        '<class filename="src/calc.ts"><lines>',
        '<line number="1" hits="1"/>',
        '<line number="2" hits="1"/>',
        '<line number="4" hits="0"/>',
        '<line number="6" hits="2"/>',
        '</lines></class>',
        '</classes></package></packages></coverage>',
      ].join(''),
      'cobertura-xml',
    );

    const fromLcov = buildTestpilotTestFootprint(binding, changes, [lcov]);
    const fromCobertura = buildTestpilotTestFootprint(binding, changes, [cobertura]);
    expect(fromCobertura).toEqual(fromLcov);
    expect(fromLcov.tests[0]?.files[0]).toEqual({
      path: 'src/calc.ts',
      reported: true,
      covered: [
        { start: 1, end: 2 },
        { start: 6, end: 6 },
      ],
      uncovered: [{ start: 4, end: 4 }],
      notInstrumented: [
        { start: 3, end: 3 },
        { start: 5, end: 5 },
      ],
    });
  });

  it('retains tests with no attributed hits and distinguishes uncovered, uninstrumented and absent paths', () => {
    const changes = [
      { path: 'covered.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'uncovered.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'missing.ts', lines: [{ start: 1, end: 1 }] },
    ];
    const hitter = report('test-hit', 'SF:covered.ts\nDA:1,1\nDA:2,0\nend_of_record\n');
    const zeroHit = report('test-zero', 'SF:uncovered.ts\nDA:1,0\nend_of_record\n');

    const result = buildTestpilotTestFootprint(binding, changes, [zeroHit, hitter]);
    expect(result.tests[1]).toEqual({
      testId: 'test-zero',
      coveredLines: 0,
      files: [
        {
          path: 'covered.ts',
          reported: false,
          covered: [],
          uncovered: [],
          notInstrumented: [],
        },
        {
          path: 'missing.ts',
          reported: false,
          covered: [],
          uncovered: [],
          notInstrumented: [],
        },
        {
          path: 'uncovered.ts',
          reported: true,
          covered: [],
          uncovered: [{ start: 1, end: 1 }],
          notInstrumented: [{ start: 2, end: 2 }],
        },
      ],
    });
  });

  it('handles empty reports and empty changed files without inventing coverage', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 2 }] }];
    expect(buildTestpilotTestFootprint(binding, changes, [])).toEqual({
      binding,
      summary: { changedLines: 2, coveredLines: 0, changedFiles: 1, tests: 0 },
      tests: [],
    });
    expect(buildTestpilotTestFootprint(binding, [], [])).toEqual({
      binding,
      summary: { changedLines: 0, coveredLines: 0, changedFiles: 0, tests: 0 },
      tests: [],
    });
  });

  it('rejects stale head bindings and repository mismatches via the line mapper', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const staleHead: TestCoverageReport = {
      ...report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    const otherRepo: TestCoverageReport = {
      ...report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
      binding: { ...binding, repository: 'other/repo' },
    };

    expect(() => buildTestpilotTestFootprint(binding, changes, [staleHead])).toThrow(
      TestpilotBindingMismatchError,
    );
    expect(() => buildTestpilotTestFootprint(binding, changes, [otherRepo])).toThrow(
      TestpilotBindingMismatchError,
    );
  });

  it('enforces the association limit across emitted footprint ranges', () => {
    const odd = Array.from({ length: 50_000 }, (_, i) => `DA:${2 * i + 1},0`).join('\n');
    const input = report(
      'test-limit',
      `SF:a.ts\n${odd}\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n`,
    );
    const build = (end: number) =>
      buildTestpilotTestFootprint(
        binding,
        [
          { path: 'a.ts', lines: [{ start: 1, end }] },
          { path: 'b.ts', lines: [{ start: 1, end: 1 }] },
          { path: 'missing.ts', lines: [{ start: 1, end: 1 }] },
        ],
        [input],
      );

    const within = build(99_999);
    expect(within.tests[0]?.files[0]?.uncovered).toHaveLength(50_000);
    expect(within.tests[0]?.files[0]?.notInstrumented).toHaveLength(49_999);
    expect(within.tests[0]?.files[1]?.covered).toEqual([{ start: 1, end: 1 }]);
    expect(() => build(100_000)).toThrow('size_limit');
  });
});
