import type { LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotHunkAttribution,
  type TestpilotHunkFile,
} from './testpilot-hunk-attribution.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

export const TESTPILOT_HUNK_REDUNDANCY_MAX_RANGES = 100_000;

export interface TestpilotRedundancyRange extends LineRange {
  readonly testIds: readonly string[];
}

export interface TestpilotUnknownRange extends LineRange {
  readonly notInstrumentedBy: readonly string[];
  readonly absentReportTestIds: readonly string[];
}

export interface TestpilotHunkRedundancyEntry {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly changedLines: number;
  readonly zeroTestRanges: readonly TestpilotRedundancyRange[];
  readonly singleTestRanges: readonly TestpilotRedundancyRange[];
  readonly multipleTestRanges: readonly TestpilotRedundancyRange[];
  readonly unknownRanges: readonly TestpilotUnknownRange[];
  readonly lineCounts: {
    readonly zeroTests: number;
    readonly exactlyOneTest: number;
    readonly multipleTests: number;
    readonly unknown: number;
  };
}

export interface TestpilotHunkRedundancyProjection {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly executionClaimed: false;
  readonly summary: {
    readonly changedLines: number;
    readonly zeroTestLines: number;
    readonly exactlyOneTestLines: number;
    readonly multipleTestLines: number;
    readonly unknownLines: number;
  };
  readonly files: readonly {
    readonly path: string;
    readonly hunks: readonly TestpilotHunkRedundancyEntry[];
  }[];
}

/** Projects supplied coverage observations into bounded per-hunk redundancy ranges. */
export function buildTestpilotHunkRedundancy(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
): TestpilotHunkRedundancyProjection {
  // Keep the established hunk validation and its reconciliation with the line map authoritative.
  const attribution = buildTestpilotHunkAttribution(binding, changedFiles, reports);
  const lineMap = buildTestpilotLineMap(
    binding,
    changedFiles.map((file) => ({
      path: file.path,
      lines: file.hunks.map(({ start, end }) => ({ start, end })),
    })),
    reports,
  );

  let emittedRanges = 0;
  const countRange = (): void => {
    if (++emittedRanges > TESTPILOT_HUNK_REDUNDANCY_MAX_RANGES)
      throw new NormalizationError('size_limit');
  };
  const totals = {
    changedLines: 0,
    zeroTestLines: 0,
    exactlyOneTestLines: 0,
    multipleTestLines: 0,
    unknownLines: 0,
  };
  const files = attribution.files.map((file, fileIndex) => {
    const mappedFile = lineMap.files[fileIndex];
    if (!mappedFile || mappedFile.path !== file.path) throw new NormalizationError('invalid_input');
    const hunks = file.hunks.map((hunk) => {
      const boundaries = new Set<number>([hunk.start, hunk.end + 1]);
      for (const range of mappedFile.covered) {
        if (range.end < hunk.start || range.start > hunk.end) continue;
        boundaries.add(Math.max(range.start, hunk.start));
        boundaries.add(Math.min(range.end, hunk.end) + 1);
      }
      for (const report of mappedFile.reports) {
        for (const range of [...report.uncovered, ...report.notInstrumented]) {
          if (range.end < hunk.start || range.start > hunk.end) continue;
          boundaries.add(Math.max(range.start, hunk.start));
          boundaries.add(Math.min(range.end, hunk.end) + 1);
        }
      }
      const points = [...boundaries].sort((a, b) => a - b);
      const zeroTestRanges: TestpilotRedundancyRange[] = [];
      const singleTestRanges: TestpilotRedundancyRange[] = [];
      const multipleTestRanges: TestpilotRedundancyRange[] = [];
      const unknownRanges: TestpilotUnknownRange[] = [];
      const local = { zeroTests: 0, exactlyOneTest: 0, multipleTests: 0, unknown: 0 };
      for (let i = 0; i + 1 < points.length; i++) {
        const start = points[i]!;
        const end = points[i + 1]! - 1;
        if (end < start) continue;
        const covered = mappedFile.covered.find(
          (range) => range.start <= start && range.end >= end,
        );
        const length = end - start + 1;
        if (covered?.testIds.length) {
          const target = covered.testIds.length === 1 ? singleTestRanges : multipleTestRanges;
          countRange();
          target.push({ start, end, testIds: covered.testIds });
          if (covered.testIds.length === 1) local.exactlyOneTest += length;
          else local.multipleTests += length;
        } else {
          const notInstrumentedBy: string[] = [];
          const absentReportTestIds: string[] = [];
          for (const report of mappedFile.reports) {
            if (!report.reported) absentReportTestIds.push(report.testId);
            else if (report.notInstrumented.some((r) => r.start <= start && r.end >= end))
              notInstrumentedBy.push(report.testId);
          }
          if (
            notInstrumentedBy.length ||
            absentReportTestIds.length ||
            mappedFile.reports.length === 0
          ) {
            countRange();
            unknownRanges.push({ start, end, notInstrumentedBy, absentReportTestIds });
            local.unknown += length;
          } else {
            countRange();
            zeroTestRanges.push({ start, end, testIds: [] });
            local.zeroTests += length;
          }
        }
      }
      const changedLines = hunk.end - hunk.start + 1;
      if (
        local.zeroTests + local.exactlyOneTest + local.multipleTests + local.unknown !==
        changedLines
      )
        throw new NormalizationError('invalid_changed_lines');
      totals.changedLines += changedLines;
      totals.zeroTestLines += local.zeroTests;
      totals.exactlyOneTestLines += local.exactlyOneTest;
      totals.multipleTestLines += local.multipleTests;
      totals.unknownLines += local.unknown;
      return {
        ...hunk,
        zeroTestRanges,
        singleTestRanges,
        multipleTestRanges,
        unknownRanges,
        lineCounts: local,
      };
    });
    return { path: file.path, hunks };
  });
  if (
    totals.changedLines !== attribution.summary.changedLines ||
    totals.exactlyOneTestLines + totals.multipleTestLines !== attribution.summary.coveredLines
  )
    throw new NormalizationError('invalid_changed_lines');
  return {
    binding: attribution.binding,
    evidenceLevel: 'model_inferred',
    executionClaimed: false,
    summary: totals,
    files,
  };
}
