import { describe, expect, it } from 'vitest';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

function report(testId: string, content: string): TestCoverageReport {
  return {
    binding,
    testId,
    attribution: 'per-test',
    format: 'lcov',
    provenance,
    bytes: Buffer.from(content),
  };
}

describe('TestPilot coverage depth', () => {
  it('summarizes file and test depth while retaining zero-hit and uninstrumented spans', () => {
    const result = buildTestpilotLineMap(
      binding,
      [
        { path: 'a.ts', lines: [{ start: 1, end: 6 }] },
        { path: 'b.ts', lines: [{ start: 1, end: 2 }] },
      ],
      [
        report('alpha', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n'),
        report('beta', 'SF:a.ts\nDA:2,3\nDA:4,1\nend_of_record\n'),
        report('zero', 'SF:a.ts\nDA:1,0\nend_of_record\n'),
      ],
    );
    expect(
      result.files[0]?.covered.map(({ start, end, testIds }) => ({ start, end, testIds })),
    ).toEqual([
      { start: 1, end: 1, testIds: ['alpha'] },
      { start: 2, end: 2, testIds: ['alpha', 'beta'] },
      { start: 4, end: 4, testIds: ['beta'] },
    ]);
    expect(
      result.files[0]?.covered.map(({ testCount, exclusiveTestId }) => ({
        testCount,
        exclusiveTestId,
      })),
    ).toEqual([
      { testCount: 1, exclusiveTestId: 'alpha' },
      { testCount: 2, exclusiveTestId: null },
      { testCount: 1, exclusiveTestId: 'beta' },
    ]);
    expect(result.files[0]?.summary).toEqual({
      changedLines: 6,
      coveredLines: 3,
      exclusiveLines: 2,
      sharedLines: 1,
      uncoveredLines: 2,
      notInstrumentedLines: 12,
    });
    expect(result.files[0]?.reports.map(({ summary }) => summary)).toEqual([
      {
        coveredLines: 2,
        exclusiveLines: 1,
        sharedLines: 1,
        uncoveredLines: 1,
        notInstrumentedLines: 3,
      },
      {
        coveredLines: 2,
        exclusiveLines: 1,
        sharedLines: 1,
        uncoveredLines: 0,
        notInstrumentedLines: 4,
      },
      {
        coveredLines: 0,
        exclusiveLines: 0,
        sharedLines: 0,
        uncoveredLines: 1,
        notInstrumentedLines: 5,
      },
    ]);
    expect(
      result.files[0]?.reports.map(({ uncovered, notInstrumented }) => ({
        uncovered,
        notInstrumented,
      })),
    ).toEqual([
      { uncovered: [{ start: 3, end: 3 }], notInstrumented: [{ start: 4, end: 6 }] },
      {
        uncovered: [],
        notInstrumented: [
          { start: 1, end: 1 },
          { start: 3, end: 3 },
          { start: 5, end: 6 },
        ],
      },
      { uncovered: [{ start: 1, end: 1 }], notInstrumented: [{ start: 2, end: 6 }] },
    ]);
    expect(result.files[1]?.summary).toEqual({
      changedLines: 2,
      coveredLines: 0,
      exclusiveLines: 0,
      sharedLines: 0,
      uncoveredLines: 0,
      notInstrumentedLines: 0,
    });
    expect(result.files[1]?.reports.every((item) => !item.reported)).toBe(true);
  });

  it('matches a simple per-line oracle across deterministic generated small cases', () => {
    for (let seed = 1; seed <= 24; seed++) {
      const changedFiles = [
        {
          path: 'src/a.ts',
          lines: [
            { start: 1, end: 4 },
            { start: 7, end: 9 },
          ],
        },
        { path: 'src/b.ts', lines: [{ start: 2, end: 5 }] },
      ];
      const reports = Array.from({ length: 4 }, (_, testIndex) => {
        const content: string[] = [];
        for (const file of changedFiles) {
          const absent =
            file.path === 'src/b.ts' && (seed + testIndex + file.path.length) % 7 === 0;
          if (absent) continue;
          content.push(`SF:${file.path}`);
          for (const { start, end } of file.lines)
            for (let line = start; line <= end; line++) {
              const value = (seed * 17 + testIndex * 11 + line * 5 + file.path.length) % 4;
              if (value !== 0) content.push(`DA:${line},${value === 1 ? 0 : 1}`);
            }
          content.push('end_of_record');
        }
        return report(`test-${testIndex}`, content.join('\n'));
      });
      const actual = buildTestpilotLineMap(binding, changedFiles, reports);
      for (const file of actual.files) {
        const expectedByLine = new Map<number, string[]>();
        for (const { start, end } of changedFiles.find((item) => item.path === file.path)!.lines)
          for (let line = start; line <= end; line++) {
            const covering = reports
              .filter((item) => {
                const source = Buffer.from(item.bytes).toString().split('\n');
                let currentFile = '';
                for (const record of source) {
                  if (record.startsWith('SF:')) currentFile = record.slice(3);
                  else if (currentFile === file.path && record === `DA:${line},1`) return true;
                }
                return false;
              })
              .map((item) => item.testId)
              .sort();
            if (covering.length) expectedByLine.set(line, covering);
          }
        const actualByLine = new Map<number, readonly string[]>();
        for (const range of file.covered)
          for (let line = range.start; line <= range.end; line++)
            actualByLine.set(line, range.testIds);
        expect([...actualByLine]).toEqual([...expectedByLine]);
        for (const range of file.covered) {
          expect(range.testCount).toBe(range.testIds.length);
          expect(range.exclusiveTestId).toBe(range.testIds.length === 1 ? range.testIds[0] : null);
        }
      }
    }
  });

  it('keeps sparse large ranges compressed and validates head provenance', () => {
    const large = buildTestpilotLineMap(
      binding,
      [{ path: 'large.ts', lines: [{ start: 10, end: 100_009 }] }],
      [report('wide', 'SF:large.ts\nDA:10,1\nDA:100009,1\nend_of_record\n')],
    );
    expect(large.summary).toEqual({ changedLines: 100_000, coveredLines: 2 });
    expect(
      large.files[0]?.covered.map(({ start, end, testIds }) => ({ start, end, testIds })),
    ).toEqual([
      { start: 10, end: 10, testIds: ['wide'] },
      { start: 100_009, end: 100_009, testIds: ['wide'] },
    ]);
    expect(() =>
      buildTestpilotLineMap(
        binding,
        [],
        [{ ...report('wrong-head', ''), binding: { ...binding, head: 'b'.repeat(40) } }],
      ),
    ).toThrow(TestpilotBindingMismatchError);
  });
});
