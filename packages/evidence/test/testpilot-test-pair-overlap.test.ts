import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import {
  TEST_PAIR_OVERLAP_MAX_RANGES,
  TEST_PAIR_OVERLAP_MAX_REPORTS,
  TestpilotPairSelectionError,
  compareTestpilotTestPairOverlap,
  type TestPairOverlapInput,
  type TestPairOverlapProjection,
} from '../src/testpilot-test-pair-overlap.js';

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

function mirrorProjection(result: TestPairOverlapProjection): TestPairOverlapProjection {
  return {
    ...result,
    firstTestId: result.secondTestId,
    secondTestId: result.firstTestId,
    summary: {
      ...result.summary,
      firstHitSecondMissedLines: result.summary.secondHitFirstMissedLines,
      secondHitFirstMissedLines: result.summary.firstHitSecondMissedLines,
      firstHitSecondNotInstrumentedLines: result.summary.secondHitFirstNotInstrumentedLines,
      secondHitFirstNotInstrumentedLines: result.summary.firstHitSecondNotInstrumentedLines,
      firstHitSecondAbsentLines: result.summary.secondHitFirstAbsentLines,
      secondHitFirstAbsentLines: result.summary.firstHitSecondAbsentLines,
    },
    files: result.files.map((file) => ({
      ...file,
      firstReported: file.secondReported,
      secondReported: file.firstReported,
      firstHitSecondMissed: file.secondHitFirstMissed,
      secondHitFirstMissed: file.firstHitSecondMissed,
      firstHitSecondNotInstrumented: file.secondHitFirstNotInstrumented,
      secondHitFirstNotInstrumented: file.firstHitSecondNotInstrumented,
      firstHitSecondAbsent: file.secondHitFirstAbsent,
      secondHitFirstAbsent: file.firstHitSecondAbsent,
    })),
  };
}

describe('compareTestpilotTestPairOverlap', () => {
  it('partitions shared hits, explicit misses, uninstrumented regions and absent files', () => {
    const changes = [
      { path: 'a.ts', lines: [{ start: 1, end: 6 }] },
      { path: 'b.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'c.ts', lines: [{ start: 1, end: 2 }] },
    ];
    const first = report(
      'test-a',
      [
        // a.ts: 1 hit, 2 hit, 3 miss, 4 miss, 5 uninst, 6 hit
        'SF:a.ts',
        'DA:1,1',
        'DA:2,3',
        'DA:3,0',
        'DA:4,0',
        'DA:6,1',
        'end_of_record',
        // b.ts: 1 hit, 2 uninst
        'SF:b.ts',
        'DA:1,1',
        'end_of_record',
        // c.ts absent from test-a
      ].join('\n') + '\n',
    );
    const second = report(
      'test-b',
      [
        // a.ts: 1 hit, 2 miss, 3 hit, 4 miss, 5 miss, 6 uninst
        'SF:a.ts',
        'DA:1,2',
        'DA:2,0',
        'DA:3,1',
        'DA:4,0',
        'DA:5,0',
        'end_of_record',
        // b.ts absent from test-b
        // c.ts: 1 hit, 2 miss
        'SF:c.ts',
        'DA:1,1',
        'DA:2,0',
        'end_of_record',
      ].join('\n') + '\n',
    );

    const forward = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [first, second],
      firstTestId: 'test-a',
      secondTestId: 'test-b',
    });

    const swapped = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [second, first],
      firstTestId: 'test-b',
      secondTestId: 'test-a',
    });

    expect(forward.evidenceLevel).toBe('model_inferred');
    expect(forward.executionClaimed).toBe(false);
    expect(forward.omissionRecommended).toBe(false);
    expect(forward.binding).toEqual(binding);
    expect(forward.firstTestId).toBe('test-a');
    expect(forward.secondTestId).toBe('test-b');

    expect(forward.summary).toEqual({
      changedFiles: 3,
      changedLines: 10,
      sharedCoveredLines: 1,
      firstHitSecondMissedLines: 1,
      secondHitFirstMissedLines: 1,
      firstHitSecondNotInstrumentedLines: 1,
      secondHitFirstNotInstrumentedLines: 0,
      firstHitSecondAbsentLines: 1,
      secondHitFirstAbsentLines: 1,
      bothMissedLines: 1,
      noHitUninstrumentedLines: 1,
      noHitAbsentLines: 2,
    });

    expect(forward.files).toEqual([
      {
        path: 'a.ts',
        changedLineCount: 6,
        firstReported: true,
        secondReported: true,
        sharedCovered: [{ start: 1, end: 1 }],
        firstHitSecondMissed: [{ start: 2, end: 2 }],
        secondHitFirstMissed: [{ start: 3, end: 3 }],
        firstHitSecondNotInstrumented: [{ start: 6, end: 6 }],
        secondHitFirstNotInstrumented: [],
        firstHitSecondAbsent: [],
        secondHitFirstAbsent: [],
        bothMissed: [{ start: 4, end: 4 }],
        noHitUninstrumented: [{ start: 5, end: 5 }],
        noHitAbsent: [],
      },
      {
        path: 'b.ts',
        changedLineCount: 2,
        firstReported: true,
        secondReported: false,
        sharedCovered: [],
        firstHitSecondMissed: [],
        secondHitFirstMissed: [],
        firstHitSecondNotInstrumented: [],
        secondHitFirstNotInstrumented: [],
        firstHitSecondAbsent: [{ start: 1, end: 1 }],
        secondHitFirstAbsent: [],
        bothMissed: [],
        noHitUninstrumented: [],
        noHitAbsent: [{ start: 2, end: 2 }],
      },
      {
        path: 'c.ts',
        changedLineCount: 2,
        firstReported: false,
        secondReported: true,
        sharedCovered: [],
        firstHitSecondMissed: [],
        secondHitFirstMissed: [],
        firstHitSecondNotInstrumented: [],
        secondHitFirstNotInstrumented: [],
        firstHitSecondAbsent: [],
        secondHitFirstAbsent: [{ start: 1, end: 1 }],
        bothMissed: [],
        noHitUninstrumented: [],
        noHitAbsent: [{ start: 2, end: 2 }],
      },
    ]);

    expect(swapped).toEqual(mirrorProjection(forward));
  });

  it('never lets a missing file imply an explicit miss', () => {
    const changes = [{ path: 'only-one.ts', lines: [{ start: 1, end: 3 }] }];
    const hasFile = report('test-a', 'SF:only-one.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n');
    const missingFile = report('test-b', 'SF:other.ts\nDA:1,1\nend_of_record\n');

    const result = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [hasFile, missingFile],
      firstTestId: 'test-a',
      secondTestId: 'test-b',
    });

    expect(result.files[0]?.firstHitSecondMissed).toEqual([]);
    expect(result.files[0]?.secondHitFirstMissed).toEqual([]);
    expect(result.files[0]?.firstHitSecondAbsent).toEqual([{ start: 1, end: 2 }]);
    expect(result.files[0]?.noHitAbsent).toEqual([{ start: 3, end: 3 }]);
    expect(result.summary.firstHitSecondMissedLines).toBe(0);
    expect(result.summary.firstHitSecondAbsentLines).toBe(2);
    expect(result.summary.noHitAbsentLines).toBe(1);
  });

  it('keeps disjoint hunks separate and counts overlapping hits once', () => {
    const changes = [
      {
        path: 'src/app.ts',
        lines: [
          { start: 10, end: 12 },
          { start: 20, end: 22 },
          { start: 11, end: 13 },
        ],
      },
    ];
    // Duplicate DA entries for the same line must still count once.
    const first = report(
      'test-a',
      'SF:src/app.ts\nDA:10,1\nDA:11,2\nDA:11,5\nDA:20,1\nDA:22,1\nend_of_record\n',
    );
    const second = report(
      'test-b',
      'SF:src/app.ts\nDA:11,1\nDA:12,1\nDA:13,0\nDA:20,1\nDA:21,0\nDA:22,0\nend_of_record\n',
    );

    const result = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [first, second],
      firstTestId: 'test-a',
      secondTestId: 'test-b',
    });

    expect(result.files[0]?.sharedCovered).toEqual([
      { start: 11, end: 11 },
      { start: 20, end: 20 },
    ]);
    expect(result.summary.sharedCoveredLines).toBe(2);
    expect(result.files[0]?.firstHitSecondMissed).toEqual([{ start: 22, end: 22 }]);
    expect(result.files[0]?.secondHitFirstMissed).toEqual([]);
    expect(result.files[0]?.firstHitSecondNotInstrumented).toEqual([{ start: 10, end: 10 }]);
    expect(result.files[0]?.secondHitFirstNotInstrumented).toEqual([{ start: 12, end: 12 }]);
    expect(result.files[0]?.noHitUninstrumented).toEqual([
      { start: 13, end: 13 },
      { start: 21, end: 21 },
    ]);
    expect(result.summary.changedLines).toBe(7);
  });

  it('produces identical output for equivalent LCOV and Cobertura reports and reordered files/reports', () => {
    const changes = [
      { path: 'z.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'a.ts', lines: [{ start: 1, end: 3 }] },
    ];
    const lcovA = report(
      'test-1',
      'SF:a.ts\nDA:1,1\nDA:2,0\nend_of_record\nSF:z.ts\nDA:1,1\nend_of_record\n',
      'lcov',
    );
    const coberturaA = report(
      'test-1',
      [
        '<coverage><packages><package><classes>',
        '<class filename="a.ts"><lines><line number="1" hits="1"/><line number="2" hits="0"/></lines></class>',
        '<class filename="z.ts"><lines><line number="1" hits="1"/></lines></class>',
        '</classes></package></packages></coverage>',
      ].join(''),
      'cobertura-xml',
    );
    const lcovB = report('test-2', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n', 'lcov');
    const extra = report('test-3', 'SF:a.ts\nDA:1,1\nend_of_record\n', 'lcov');

    const base = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [lcovA, lcovB, extra],
      firstTestId: 'test-1',
      secondTestId: 'test-2',
    });

    const fromCobertura = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: [...changes].reverse(),
      reports: [extra, lcovB, coberturaA],
      firstTestId: 'test-1',
      secondTestId: 'test-2',
    });

    expect(fromCobertura).toEqual(base);
    expect(base.files.map((f) => f.path)).toEqual(['a.ts', 'z.ts']);
  });

  it('handles sparse huge line numbers without enumerating individual lines', () => {
    const start = 1_000_000;
    const end = 1_005_000;
    const changes = [{ path: 'huge.ts', lines: [{ start, end }] }];
    const first = report(
      'test-a',
      `<coverage><packages><package><classes><class filename="huge.ts"><lines><line number="${start}" hits="1"/><line number="${end}" hits="0"/></lines></class></classes></package></packages></coverage>`,
      'cobertura-xml',
    );
    const second = report(
      'test-b',
      `<coverage><packages><package><classes><class filename="huge.ts"><lines><line number="${start}" hits="1"/><line number="${end}" hits="1"/></lines></class></classes></package></packages></coverage>`,
      'cobertura-xml',
    );

    const result = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [first, second],
      firstTestId: 'test-a',
      secondTestId: 'test-b',
    });

    expect(result.files[0]?.sharedCovered).toEqual([{ start, end: start }]);
    expect(result.files[0]?.secondHitFirstMissed).toEqual([{ start: end, end }]);
    expect(result.files[0]?.noHitUninstrumented).toEqual([{ start: start + 1, end: end - 1 }]);
    expect(result.summary.changedLines).toBe(end - start + 1);
  });

  it('handles empty changed files cleanly when both selected tests exist', () => {
    const first = report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const second = report('test-b', 'SF:a.ts\nDA:1,0\nend_of_record\n');

    expect(
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: [],
        reports: [first, second],
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toEqual({
      binding,
      evidenceLevel: 'model_inferred',
      executionClaimed: false,
      omissionRecommended: false,
      firstTestId: 'test-a',
      secondTestId: 'test-b',
      summary: {
        changedFiles: 0,
        changedLines: 0,
        sharedCoveredLines: 0,
        firstHitSecondMissedLines: 0,
        secondHitFirstMissedLines: 0,
        firstHitSecondNotInstrumentedLines: 0,
        secondHitFirstNotInstrumentedLines: 0,
        firstHitSecondAbsentLines: 0,
        secondHitFirstAbsentLines: 0,
        bothMissedLines: 0,
        noHitUninstrumentedLines: 0,
        noHitAbsentLines: 0,
      },
      files: [],
    });
  });

  it('rejects identical or unknown test IDs', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const first = report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const second = report('test-b', 'SF:a.ts\nDA:1,0\nend_of_record\n');

    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: [first, second],
        firstTestId: 'test-a',
        secondTestId: 'test-a',
      }),
    ).toThrow(TestpilotPairSelectionError);

    try {
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: [first, second],
        firstTestId: 'test-a',
        secondTestId: 'test-a',
      });
    } catch (error) {
      expect(error).toBeInstanceOf(TestpilotPairSelectionError);
      expect((error as TestpilotPairSelectionError).detail).toBe('identical');
    }

    for (const [firstTestId, secondTestId] of [
      ['test-a', 'missing'],
      ['missing', 'test-b'],
      ['missing-1', 'missing-2'],
    ] as const) {
      try {
        compareTestpilotTestPairOverlap({
          binding,
          changedFiles: changes,
          reports: [first, second],
          firstTestId,
          secondTestId,
        });
        expect.unreachable('Expected TestpilotPairSelectionError');
      } catch (error) {
        expect(error).toBeInstanceOf(TestpilotPairSelectionError);
        expect((error as TestpilotPairSelectionError).detail).toBe('unknown');
      }
    }
  });

  it('rejects malformed inputs, sparse arrays, mismatched bindings and duplicate report IDs', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const first = report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const second = report('test-b', 'SF:a.ts\nDA:1,0\nend_of_record\n');

    expect(() => compareTestpilotTestPairOverlap(null as unknown as TestPairOverlapInput)).toThrow(
      'invalid_input',
    );
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding: { repository: 'invalid', head: 'a'.repeat(40) },
        changedFiles: changes,
        reports: [first, second],
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toThrow('invalid_input');
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: [first, second],
        firstTestId: ' bad id ',
        secondTestId: 'test-b',
      }),
    ).toThrow('invalid_input');
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: 'not-an-array' as unknown as readonly TestCoverageReport[],
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toThrow('invalid_input');

    const sparse: TestCoverageReport[] = [];
    sparse[0] = first;
    sparse[2] = second;
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: sparse,
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toThrow('invalid_input');

    const dup = report('test-a', 'SF:a.ts\nDA:1,0\nend_of_record\n');
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: [first, dup],
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toThrow('invalid_input');

    const staleHead: TestCoverageReport = {
      ...second,
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: [first, staleHead],
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toThrow(TestpilotBindingMismatchError);

    const otherRepo: TestCoverageReport = {
      ...second,
      binding: { ...binding, repository: 'other/repo' },
    };
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: [first, otherRepo],
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toThrow(TestpilotBindingMismatchError);

    const badFormat = report('test-b', 'not lcov at all', 'lcov');
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports: [first, badFormat],
        firstTestId: 'test-a',
        secondTestId: 'test-b',
      }),
    ).toThrow();
  });

  it('rejects exceeding the maximum report count and range limit', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const reports = Array.from({ length: TEST_PAIR_OVERLAP_MAX_REPORTS + 1 }, (_, i) =>
      report(`test-${i}`, 'SF:a.ts\nDA:1,1\nend_of_record\n'),
    );
    expect(() =>
      compareTestpilotTestPairOverlap({
        binding,
        changedFiles: changes,
        reports,
        firstTestId: 'test-0',
        secondTestId: 'test-1',
      }),
    ).toThrow('size_limit');

    expect(TEST_PAIR_OVERLAP_MAX_RANGES).toBe(100_000);
  });

  it('freezes returned objects and arrays to prevent mutation', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 2 }] }];
    const first = report('test-a', 'SF:a.ts\nDA:1,1\nDA:2,0\nend_of_record\n');
    const second = report('test-b', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');

    const result = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [first, second],
      firstTestId: 'test-a',
      secondTestId: 'test-b',
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.binding)).toBe(true);
    expect(Object.isFrozen(result.summary)).toBe(true);
    expect(Object.isFrozen(result.files)).toBe(true);
    expect(Object.isFrozen(result.files[0])).toBe(true);
    expect(Object.isFrozen(result.files[0]?.sharedCovered)).toBe(true);
    expect(Object.isFrozen(result.files[0]?.sharedCovered[0])).toBe(true);
  });

  it('reads report getters once during snapshotting', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    let reads = 0;
    const dynamicFirst = {
      binding,
      get testId() {
        reads++;
        return reads === 1 ? 'test-a' : 'tampered';
      },
      attribution: 'per-test' as const,
      format: 'lcov' as const,
      provenance,
      bytes: Buffer.from('SF:a.ts\nDA:1,1\nend_of_record\n'),
    };
    const second = report('test-b', 'SF:a.ts\nDA:1,0\nend_of_record\n');

    const result = compareTestpilotTestPairOverlap({
      binding,
      changedFiles: changes,
      reports: [dynamicFirst, second],
      firstTestId: 'test-a',
      secondTestId: 'test-b',
    });
    expect(reads).toBe(1);
    expect(result.summary.firstHitSecondMissedLines).toBe(1);
  });
});
