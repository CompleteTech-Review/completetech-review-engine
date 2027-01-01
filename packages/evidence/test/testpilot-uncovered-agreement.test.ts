import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import {
  buildTestpilotUncoveredAgreement,
  type TestpilotUncoveredAgreement,
} from '../src/testpilot-uncovered-agreement.js';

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

function assertExactPartition(result: TestpilotUncoveredAgreement): void {
  const { summary } = result;
  let counted = 0;
  let unanimous = 0;
  let partial = 0;
  let gap = 0;
  let noReports = 0;

  for (const file of result.files) {
    for (const range of file.ranges) {
      const length = range.end - range.start + 1;
      counted += length;
      expect(range.evidenceLevel).toBe('model_inferred');
      if (range.agreement === 'unanimous_zero_hit') unanimous += length;
      else if (range.agreement === 'partial_zero_hit') partial += length;
      else if (range.agreement === 'instrumentation_gap') gap += length;
      else noReports += length;
    }
  }

  expect(result.evidenceLevel).toBe('model_inferred');
  expect(summary.evidenceLevel).toBe('model_inferred');
  expect(counted).toBe(summary.uncoveredLines);
  expect(unanimous).toBe(summary.unanimousZeroHitLines);
  expect(partial).toBe(summary.partialZeroHitLines);
  expect(gap).toBe(summary.instrumentationGapLines);
  expect(noReports).toBe(summary.noReportsLines);
  expect(unanimous + partial + gap + noReports).toBe(summary.uncoveredLines);
  expect(summary.coveredLines + summary.uncoveredLines).toBe(summary.changedLines);
}

describe('testpilot uncovered agreement', () => {
  it('partitions mixed LCOV and Cobertura reports by exact zero-hit, absent and uninstrumented attribution', () => {
    const changes = [
      { path: 'src/app.ts', lines: [{ start: 1, end: 8 }] },
      { path: 'src/partial.ts', lines: [{ start: 1, end: 4 }] },
      { path: 'src/missing.ts', lines: [{ start: 1, end: 2 }] },
    ];
    const lcov = report(
      'test-lcov',
      [
        'SF:src/app.ts',
        'DA:1,1', // covered
        'DA:2,0', // both zero
        'DA:3,0', // both zero
        'DA:4,0', // lcov zero, cobertura uninstrumented
        // 5: both uninstrumented
        'DA:6,1', // covered by lcov only
        // 7: lcov uninstrumented, cobertura zero
        'DA:8,0', // both zero
        'end_of_record',
        'SF:src/partial.ts',
        'DA:1,0', // lcov zero, cobertura absent
        'DA:2,1', // covered
        // 3-4: lcov uninstrumented, cobertura absent
        'end_of_record',
      ].join('\n'),
      'lcov',
    );
    const cobertura = report(
      'test-cobertura',
      [
        '<coverage><packages><package><classes>',
        '<class filename="src/app.ts"><lines>',
        '<line number="1" hits="0"/>',
        '<line number="2" hits="0"/>',
        '<line number="3" hits="0"/>',
        '<line number="6" hits="0"/>',
        '<line number="7" hits="0"/>',
        '<line number="8" hits="0"/>',
        '</lines></class>',
        '</classes></package></packages></coverage>',
      ].join(''),
      'cobertura-xml',
    );

    const forward = buildTestpilotUncoveredAgreement(binding, changes, [lcov, cobertura]);
    const reversed = buildTestpilotUncoveredAgreement(binding, changes, [cobertura, lcov]);
    expect(reversed).toEqual(forward);
    assertExactPartition(forward);

    expect(forward.binding).toEqual(binding);
    expect(forward.summary).toEqual({
      changedLines: 14,
      coveredLines: 3,
      uncoveredLines: 11,
      unanimousZeroHitLines: 3,
      partialZeroHitLines: 3,
      instrumentationGapLines: 5,
      noReportsLines: 0,
      changedFiles: 3,
      tests: 2,
      evidenceLevel: 'model_inferred',
    });

    expect(forward.files).toEqual([
      {
        path: 'src/app.ts',
        ranges: [
          {
            start: 2,
            end: 3,
            agreement: 'unanimous_zero_hit',
            zeroHitTestIds: ['test-cobertura', 'test-lcov'],
            absentFileTestIds: [],
            uninstrumentedTestIds: [],
            evidenceLevel: 'model_inferred',
          },
          {
            start: 4,
            end: 4,
            agreement: 'partial_zero_hit',
            zeroHitTestIds: ['test-lcov'],
            absentFileTestIds: [],
            uninstrumentedTestIds: ['test-cobertura'],
            evidenceLevel: 'model_inferred',
          },
          {
            start: 5,
            end: 5,
            agreement: 'instrumentation_gap',
            zeroHitTestIds: [],
            absentFileTestIds: [],
            uninstrumentedTestIds: ['test-cobertura', 'test-lcov'],
            evidenceLevel: 'model_inferred',
          },
          {
            start: 7,
            end: 7,
            agreement: 'partial_zero_hit',
            zeroHitTestIds: ['test-cobertura'],
            absentFileTestIds: [],
            uninstrumentedTestIds: ['test-lcov'],
            evidenceLevel: 'model_inferred',
          },
          {
            start: 8,
            end: 8,
            agreement: 'unanimous_zero_hit',
            zeroHitTestIds: ['test-cobertura', 'test-lcov'],
            absentFileTestIds: [],
            uninstrumentedTestIds: [],
            evidenceLevel: 'model_inferred',
          },
        ],
      },
      {
        path: 'src/missing.ts',
        ranges: [
          {
            start: 1,
            end: 2,
            agreement: 'instrumentation_gap',
            zeroHitTestIds: [],
            absentFileTestIds: ['test-cobertura', 'test-lcov'],
            uninstrumentedTestIds: [],
            evidenceLevel: 'model_inferred',
          },
        ],
      },
      {
        path: 'src/partial.ts',
        ranges: [
          {
            start: 1,
            end: 1,
            agreement: 'partial_zero_hit',
            zeroHitTestIds: ['test-lcov'],
            absentFileTestIds: ['test-cobertura'],
            uninstrumentedTestIds: [],
            evidenceLevel: 'model_inferred',
          },
          {
            start: 3,
            end: 4,
            agreement: 'instrumentation_gap',
            zeroHitTestIds: [],
            absentFileTestIds: ['test-cobertura'],
            uninstrumentedTestIds: ['test-lcov'],
            evidenceLevel: 'model_inferred',
          },
        ],
      },
    ]);
  });

  it('excludes covered lines and never coalesces across covered lines or changed-range gaps', () => {
    const changes = [
      {
        path: 'src/gaps.ts',
        lines: [
          { start: 1, end: 5 },
          { start: 8, end: 10 },
        ],
      },
    ];
    const testA = report(
      'test-a',
      'SF:src/gaps.ts\nDA:1,0\nDA:2,0\nDA:3,1\nDA:4,0\nDA:5,0\nDA:8,0\nDA:9,0\nDA:10,0\nend_of_record\n',
    );
    const testB = report(
      'test-b',
      'SF:src/gaps.ts\nDA:1,0\nDA:2,0\nDA:3,0\nDA:4,0\nDA:5,0\nDA:8,0\nDA:9,0\nDA:10,0\nend_of_record\n',
    );

    const result = buildTestpilotUncoveredAgreement(binding, changes, [testB, testA]);
    assertExactPartition(result);
    expect(result.summary.coveredLines).toBe(1);
    expect(result.files[0]?.ranges).toEqual([
      {
        start: 1,
        end: 2,
        agreement: 'unanimous_zero_hit',
        zeroHitTestIds: ['test-a', 'test-b'],
        absentFileTestIds: [],
        uninstrumentedTestIds: [],
        evidenceLevel: 'model_inferred',
      },
      {
        start: 4,
        end: 5,
        agreement: 'unanimous_zero_hit',
        zeroHitTestIds: ['test-a', 'test-b'],
        absentFileTestIds: [],
        uninstrumentedTestIds: [],
        evidenceLevel: 'model_inferred',
      },
      {
        start: 8,
        end: 10,
        agreement: 'unanimous_zero_hit',
        zeroHitTestIds: ['test-a', 'test-b'],
        absentFileTestIds: [],
        uninstrumentedTestIds: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles overlapping spans and classifies a fully covered file with empty uncovered ranges', () => {
    const changes = [{ path: 'src/full.ts', lines: [{ start: 1, end: 4 }] }];
    const first = report('test-1', 'SF:src/full.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n');
    const second = report('test-2', 'SF:src/full.ts\nDA:2,2\nDA:3,1\nDA:4,1\nend_of_record\n');

    const result = buildTestpilotUncoveredAgreement(binding, changes, [first, second]);
    assertExactPartition(result);
    expect(result.summary.coveredLines).toBe(4);
    expect(result.summary.uncoveredLines).toBe(0);
    expect(result.files).toEqual([{ path: 'src/full.ts', ranges: [] }]);
  });

  it('distinguishes no tests supplied from reports missing every changed file', () => {
    const changes = [
      { path: 'a.ts', lines: [{ start: 1, end: 3 }] },
      { path: 'b.ts', lines: [{ start: 10, end: 11 }] },
    ];

    const noTests = buildTestpilotUncoveredAgreement(binding, changes, []);
    assertExactPartition(noTests);
    expect(noTests.summary).toEqual({
      changedLines: 5,
      coveredLines: 0,
      uncoveredLines: 5,
      unanimousZeroHitLines: 0,
      partialZeroHitLines: 0,
      instrumentationGapLines: 0,
      noReportsLines: 5,
      changedFiles: 2,
      tests: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(noTests.files).toEqual([
      {
        path: 'a.ts',
        ranges: [
          {
            start: 1,
            end: 3,
            agreement: 'no_reports',
            zeroHitTestIds: [],
            absentFileTestIds: [],
            uninstrumentedTestIds: [],
            evidenceLevel: 'model_inferred',
          },
        ],
      },
      {
        path: 'b.ts',
        ranges: [
          {
            start: 10,
            end: 11,
            agreement: 'no_reports',
            zeroHitTestIds: [],
            absentFileTestIds: [],
            uninstrumentedTestIds: [],
            evidenceLevel: 'model_inferred',
          },
        ],
      },
    ]);

    const allAbsent = buildTestpilotUncoveredAgreement(binding, changes, [
      report('test-empty-1', 'SF:unrelated.ts\nDA:1,1\nend_of_record\n'),
      report(
        'test-empty-2',
        [
          '<coverage><packages><package><classes>',
          '<class filename="unrelated.ts"><lines><line number="1" hits="1"/></lines></class>',
          '</classes></package></packages></coverage>',
        ].join(''),
        'cobertura-xml',
      ),
    ]);
    assertExactPartition(allAbsent);
    expect(allAbsent.summary).toEqual({
      changedLines: 5,
      coveredLines: 0,
      uncoveredLines: 5,
      unanimousZeroHitLines: 0,
      partialZeroHitLines: 0,
      instrumentationGapLines: 5,
      noReportsLines: 0,
      changedFiles: 2,
      tests: 2,
      evidenceLevel: 'model_inferred',
    });
    expect(allAbsent.files[0]?.ranges).toEqual([
      {
        start: 1,
        end: 3,
        agreement: 'instrumentation_gap',
        zeroHitTestIds: [],
        absentFileTestIds: ['test-empty-1', 'test-empty-2'],
        uninstrumentedTestIds: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles empty changed files', () => {
    const result = buildTestpilotUncoveredAgreement(binding, [], []);
    assertExactPartition(result);
    expect(result).toEqual({
      binding,
      evidenceLevel: 'model_inferred',
      summary: {
        changedLines: 0,
        coveredLines: 0,
        uncoveredLines: 0,
        unanimousZeroHitLines: 0,
        partialZeroHitLines: 0,
        instrumentationGapLines: 0,
        noReportsLines: 0,
        changedFiles: 0,
        tests: 0,
        evidenceLevel: 'model_inferred',
      },
      files: [],
    });
  });

  it('partitions a large sparse changed range without per-line expansion', () => {
    const changes = [{ path: 'src/sparse.ts', lines: [{ start: 1, end: 200_000 }] }];
    const lcov = report(
      'test-lcov',
      'SF:src/sparse.ts\nDA:100,1\nDA:50000,0\nDA:150000,0\nend_of_record\n',
      'lcov',
    );
    const cobertura = report(
      'test-cobertura',
      [
        '<coverage><packages><package><classes>',
        '<class filename="src/sparse.ts"><lines>',
        '<line number="50000" hits="0"/>',
        '<line number="199999" hits="1"/>',
        '</lines></class>',
        '</classes></package></packages></coverage>',
      ].join(''),
      'cobertura-xml',
    );

    const result = buildTestpilotUncoveredAgreement(binding, changes, [lcov, cobertura]);
    assertExactPartition(result);
    expect(result.summary).toEqual({
      changedLines: 200_000,
      coveredLines: 2,
      uncoveredLines: 199_998,
      unanimousZeroHitLines: 1,
      partialZeroHitLines: 1,
      instrumentationGapLines: 199_996,
      noReportsLines: 0,
      changedFiles: 1,
      tests: 2,
      evidenceLevel: 'model_inferred',
    });
    expect(result.files[0]?.ranges).toHaveLength(7);
  });

  it('rejects mismatched head and repository bindings via the line mapper', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const staleHead: TestCoverageReport = {
      ...report('test-a', 'SF:a.ts\nDA:1,0\nend_of_record\n'),
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    const otherRepo: TestCoverageReport = {
      ...report('test-a', 'SF:a.ts\nDA:1,0\nend_of_record\n'),
      binding: { ...binding, repository: 'other/repo' },
    };

    expect(() => buildTestpilotUncoveredAgreement(binding, changes, [staleHead])).toThrow(
      TestpilotBindingMismatchError,
    );
    expect(() => buildTestpilotUncoveredAgreement(binding, changes, [otherRepo])).toThrow(
      TestpilotBindingMismatchError,
    );
  });

  it('enforces the association limit across emitted uncovered agreement ranges', () => {
    const odd = Array.from({ length: 50_000 }, (_, i) => `DA:${2 * i + 1},0`).join('\n');
    const input = report(
      'test-limit',
      `SF:a.ts\n${odd}\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n`,
    );
    const build = (end: number) =>
      buildTestpilotUncoveredAgreement(
        binding,
        [
          { path: 'a.ts', lines: [{ start: 1, end }] },
          { path: 'b.ts', lines: [{ start: 1, end: 1 }] },
          { path: 'missing.ts', lines: [{ start: 1, end: 1 }] },
        ],
        [input],
      );

    const within = build(99_999);
    assertExactPartition(within);
    expect(within.files[0]?.ranges).toHaveLength(99_999);
    expect(() => build(100_000)).toThrow('size_limit');
  });
});
