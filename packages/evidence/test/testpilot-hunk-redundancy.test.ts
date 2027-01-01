import { describe, expect, it } from 'vitest';
import { buildTestpilotHunkRedundancy } from '../src/testpilot-hunk-redundancy.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const report = (testId: string, content: string, head = binding.head): TestCoverageReport => ({
  binding: { ...binding, head },
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});
const changes = [{ path: 'src/a.ts', hunks: [{ id: 'hunk-a', start: 1, end: 6 }] }];

describe('TestPilot hunk redundancy projection', () => {
  it('distinguishes different redundancy with identical hunk totals and test sets', () => {
    const mostlySingle = buildTestpilotHunkRedundancy(binding, changes, [
      report('one', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,0\nDA:6,0\nend_of_record\n'),
      report('two', 'SF:src/a.ts\nDA:1,1\nDA:2,0\nDA:3,0\nDA:4,0\nDA:5,1\nDA:6,1\nend_of_record\n'),
    ]);
    const mostlyShared = buildTestpilotHunkRedundancy(binding, changes, [
      report('one', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,0\nDA:5,0\nDA:6,0\nend_of_record\n'),
      report('two', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nDA:4,1\nDA:5,1\nDA:6,1\nend_of_record\n'),
    ]);
    expect(mostlySingle.files[0]!.hunks[0]!.changedLines).toBe(
      mostlyShared.files[0]!.hunks[0]!.changedLines,
    );
    expect(
      mostlySingle.summary.zeroTestLines +
        mostlySingle.summary.exactlyOneTestLines +
        mostlySingle.summary.multipleTestLines,
    ).toBe(6);
    expect(mostlySingle.summary.exactlyOneTestLines + mostlySingle.summary.multipleTestLines).toBe(
      6,
    );
    expect(mostlyShared.summary.exactlyOneTestLines + mostlyShared.summary.multipleTestLines).toBe(
      6,
    );
    expect(mostlySingle.files[0]!.hunks[0]!.lineCounts).toEqual({
      zeroTests: 0,
      exactlyOneTest: 5,
      multipleTests: 1,
      unknown: 0,
    });
    expect(mostlyShared.files[0]!.hunks[0]!.lineCounts).toEqual({
      zeroTests: 0,
      exactlyOneTest: 4,
      multipleTests: 2,
      unknown: 0,
    });
    expect(mostlySingle.evidenceLevel).toBe('model_inferred');
    expect(mostlySingle.executionClaimed).toBe(false);
  });

  it('keeps adjacent hunk identities distinct, deduplicates repeated ranges, and preserves unknown instrumentation', () => {
    const result = buildTestpilotHunkRedundancy(
      binding,
      [
        {
          path: 'src/a.ts',
          hunks: [
            { id: 'left', start: 1, end: 2 },
            { id: 'right', start: 3, end: 4 },
          ],
        },
      ],
      [
        report('one', 'SF:src/a.ts\nDA:1,1\nDA:1,1\nDA:3,1\nend_of_record\n'),
        report('two', 'SF:src/a.ts\nDA:1,1\nDA:3,1\nend_of_record\n'),
      ],
    );
    expect(result.files[0]!.hunks.map((hunk) => hunk.id)).toEqual(['left', 'right']);
    expect(result.files[0]!.hunks[0]!.lineCounts).toEqual({
      zeroTests: 0,
      exactlyOneTest: 0,
      multipleTests: 1,
      unknown: 1,
    });
    expect(result.files[0]!.hunks[1]!.lineCounts).toEqual({
      zeroTests: 0,
      exactlyOneTest: 0,
      multipleTests: 1,
      unknown: 1,
    });
    expect(result.summary.changedLines).toBe(4);
  });

  it('uses interval ranges for sparse large coordinates without expanding lines', () => {
    const start = 8_000_000_000;
    const result = buildTestpilotHunkRedundancy(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'sparse', start, end: start + 39_999 }] }],
      [report('one', 'SF:src/other.ts\nDA:1,1\nend_of_record\n')],
    );
    expect(result.summary).toEqual({
      changedLines: 40_000,
      zeroTestLines: 0,
      exactlyOneTestLines: 0,
      multipleTestLines: 0,
      unknownLines: 40_000,
    });
    expect(result.files[0]!.hunks[0]!.unknownRanges).toEqual([
      { start, end: start + 39_999, notInstrumentedBy: [], absentReportTestIds: ['one'] },
    ]);
  });

  it('rejects mismatched report bindings through the existing line map validation', () => {
    expect(() =>
      buildTestpilotHunkRedundancy(binding, changes, [
        report('stale', 'SF:src/a.ts\nDA:1,1\nend_of_record\n', 'b'.repeat(40)),
      ]),
    ).toThrow(TestpilotBindingMismatchError);
  });
});
