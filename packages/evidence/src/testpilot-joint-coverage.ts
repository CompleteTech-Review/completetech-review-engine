import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { type LineMapBinding } from './testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  type ExpectedTestShard,
  type MissingTestShard,
  type TestCoverageShard,
  type TestShardFileStatus,
  type TestShardStatus,
} from './testpilot-report-shards.js';

export interface JointCoverageTestRef {
  readonly testId: string;
  readonly executionId: string;
}

export interface JointCoverageCoveredRange extends LineRange {
  readonly tests: readonly JointCoverageTestRef[];
  readonly partialTests: readonly JointCoverageTestRef[];
}

export interface JointCoveragePartialRange extends LineRange {
  readonly tests: readonly JointCoverageTestRef[];
}

export interface JointCoverageNoHitRanges {
  readonly uncovered: readonly LineRange[];
  readonly notInstrumented: readonly LineRange[];
}

export interface JointCoverageFile {
  readonly path: string;
  readonly completeCovered: readonly JointCoverageCoveredRange[];
  readonly partialOnly: readonly JointCoveragePartialRange[];
  readonly noReportedHit: JointCoverageNoHitRanges;
  readonly tests: readonly TestShardFileStatus[];
}

export interface JointCoverageSummary {
  readonly changedLines: number;
  readonly completeCoveredLines: number;
  readonly partialOnlyLines: number;
  readonly uncoveredLines: number;
  readonly notInstrumentedLines: number;
  readonly expectedShards: number;
  readonly receivedShards: number;
  readonly missingShards: number;
}

export interface TestpilotJointCoverageReport {
  readonly binding: LineMapBinding;
  readonly complete: boolean;
  readonly summary: JointCoverageSummary;
  readonly tests: readonly TestShardStatus[];
  readonly missing: readonly MissingTestShard[];
  readonly files: readonly JointCoverageFile[];
}

function sameTestRefs(
  a: readonly JointCoverageTestRef[],
  b: readonly JointCoverageTestRef[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.testId !== b[i]!.testId || a[i]!.executionId !== b[i]!.executionId) return false;
  }
  return true;
}

function unionRanges(ranges: readonly LineRange[]): readonly LineRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: LineRange[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const last = merged[merged.length - 1]!;
    if (next.start <= last.end + 1) {
      merged[merged.length - 1] = {
        start: last.start,
        end: next.end > last.end ? next.end : last.end,
      };
    } else {
      merged.push(next);
    }
  }
  return merged;
}

function subtractRanges(
  source: readonly LineRange[],
  exclude: readonly LineRange[],
): readonly LineRange[] {
  if (source.length === 0 || exclude.length === 0) return source;
  const result: LineRange[] = [];
  let exIndex = 0;
  for (const range of source) {
    let cursor = range.start;
    while (exIndex < exclude.length && exclude[exIndex]!.end < cursor) exIndex++;
    while (exIndex < exclude.length && exclude[exIndex]!.start <= range.end) {
      const cut = exclude[exIndex]!;
      if (cut.start > cursor) result.push({ start: cursor, end: cut.start - 1 });
      if (cut.end >= range.end) {
        cursor = range.end + 1;
        break;
      }
      cursor = cut.end + 1;
      exIndex++;
    }
    if (cursor <= range.end) result.push({ start: cursor, end: range.end });
  }
  return result;
}

function countLines(ranges: readonly LineRange[]): number {
  let total = 0;
  for (const range of ranges) total += range.end - range.start + 1;
  return total;
}

function appendCompleteRange(
  target: JointCoverageCoveredRange[],
  next: JointCoverageCoveredRange,
): void {
  const last = target[target.length - 1];
  if (
    last &&
    next.start === last.end + 1 &&
    sameTestRefs(last.tests, next.tests) &&
    sameTestRefs(last.partialTests, next.partialTests)
  ) {
    target[target.length - 1] = {
      start: last.start,
      end: next.end,
      tests: last.tests,
      partialTests: last.partialTests,
    };
  } else {
    target.push(next);
  }
}

function appendPartialRange(
  target: JointCoveragePartialRange[],
  next: JointCoveragePartialRange,
): void {
  const last = target[target.length - 1];
  if (last && next.start === last.end + 1 && sameTestRefs(last.tests, next.tests)) {
    target[target.length - 1] = {
      start: last.start,
      end: next.end,
      tests: last.tests,
    };
  } else {
    target.push(next);
  }
}

/**
 * Classifies changed lines using `composeTestpilotReportShards` per-test completeness
 * metadata into lines backed by a complete test, lines covered only by partial tests,
 * and lines with no reported hit (preserving uncovered vs uninstrumented distinctions).
 * Absent shards are treated only as incomplete evidence, never as test failures.
 */
export function assessTestpilotJointCoverage(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): TestpilotJointCoverageReport {
  const changes = indexChangedLines(changedFiles);
  const stableChanges: ChangedFile[] = [...changes].map(([path, lines]) => ({ path, lines }));
  const composed = composeTestpilotReportShards(binding, stableChanges, expected, shards);

  const testById = new Map<string, TestShardStatus>();
  for (const status of composed.tests) testById.set(status.testId, status);

  let completeCoveredLines = 0;
  let partialOnlyLines = 0;
  let uncoveredLines = 0;
  let notInstrumentedLines = 0;

  const files: JointCoverageFile[] = composed.files.map((file) => {
    const changedRanges = changes.get(file.path) ?? [];
    const completeCovered: JointCoverageCoveredRange[] = [];
    const partialOnly: JointCoveragePartialRange[] = [];
    const allCovered: LineRange[] = [];

    for (const range of file.covered) {
      allCovered.push({ start: range.start, end: range.end });
      const completeTests: JointCoverageTestRef[] = [];
      const partialTests: JointCoverageTestRef[] = [];

      for (const testId of range.testIds) {
        const status = testById.get(testId)!;
        const ref: JointCoverageTestRef = {
          testId: status.testId,
          executionId: status.executionId,
        };
        if (status.complete) completeTests.push(ref);
        else partialTests.push(ref);
      }

      if (completeTests.length > 0) {
        appendCompleteRange(completeCovered, {
          start: range.start,
          end: range.end,
          tests: completeTests,
          partialTests,
        });
        completeCoveredLines += range.end - range.start + 1;
      } else {
        appendPartialRange(partialOnly, {
          start: range.start,
          end: range.end,
          tests: partialTests,
        });
        partialOnlyLines += range.end - range.start + 1;
      }
    }

    const uncoveredParts: LineRange[] = [];
    for (const testStatus of file.tests) {
      if (!testStatus.reported) continue;
      for (const range of testStatus.uncovered) uncoveredParts.push(range);
    }

    const coveredUnion = unionRanges(allCovered);
    const noHitRanges = subtractRanges(changedRanges, coveredUnion);
    const uncovered = subtractRanges(unionRanges(uncoveredParts), coveredUnion);
    const notInstrumented = subtractRanges(noHitRanges, uncovered);

    uncoveredLines += countLines(uncovered);
    notInstrumentedLines += countLines(notInstrumented);

    return {
      path: file.path,
      completeCovered,
      partialOnly,
      noReportedHit: { uncovered, notInstrumented },
      tests: file.tests,
    };
  });

  return {
    binding: composed.binding,
    complete: composed.complete,
    summary: {
      changedLines: composed.summary.changedLines,
      completeCoveredLines,
      partialOnlyLines,
      uncoveredLines,
      notInstrumentedLines,
      expectedShards: composed.summary.expectedShards,
      receivedShards: composed.summary.receivedShards,
      missingShards: composed.summary.missingShards,
    },
    tests: composed.tests,
    missing: composed.missing,
    files,
  };
}
